import { resolve, sep } from 'node:path';
import { dayKey, type AgentState, type RoleDef } from '@oma/shared';
import { checkPrefix, prefixTakenBy } from '../oma/prefix.ts';
import { isRoleAgent } from '../runtime/assign.ts';
import { worktreesRoot } from '../runtime/worktree.ts';
import { analyzeHook } from './hookScope.ts';
import type { Detector, DocFile, Finding, ScanPane, ScanWorld, SettingsFile } from './types.ts';

/**
 * 다른 하네스와의 충돌 감지기 (plan-2 §7 일곱 항목). 모두 순수 함수: ScanWorld만 보고 Finding을 돌려준다.
 * 메시지는 §8 형식 — what [무엇이] / with [무엇과] 충돌 → fix [이걸 빼거나 바꾸면] 해결.
 */

/** 외부 지시가 이만큼 계속되면 U4 */
export const EXTERNAL_PERSIST_MS = 15 * 60_000;
/** 외부 지시를 "지금 쓰는 중"으로 보는 시간 */
export const EXTERNAL_RECENT_MS = 30 * 60_000;
/** 메인 트리·브랜치 점유가 이만큼 계속되면 U3 */
export const OCCUPY_LONG_MS = 30 * 60_000;
/** 다른 곳 사용량 비율이 이 이상이고 레이트리밋이면 U5 */
export const COST_OTHERS_SHARE = 0.5;

const ours = (name: string | undefined, prefix: string) => !!name && (name === prefix || name.startsWith(`${prefix}-`));
const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const usd = (n: number) => `$${n.toFixed(2)}`;
const agentOf = (w: ScanWorld, p: ScanPane): AgentState | undefined => (p.agentId ? w.agents.find((a) => a.id === p.agentId) : undefined);
const roleOfPane = (w: ScanWorld, name: string): RoleDef | undefined => {
  const names = w.roles.map((r) => r.name);
  return w.roles.find((r) => isRoleAgent(name, w.prefix, r.name, names));
};
const ACCEPT = { id: 'accept', label: '위험 수용 (이 안내 닫기)' };

// ─── 1. 이름 공간 ───────────────────────────────────────

export const detectNamespace: Detector = (w) => {
  if (!w.panes) return [];
  const world = { root: w.root, panes: w.panes, others: w.others };
  const takenBy = prefixTakenBy(w.prefix, world);
  if (!takenBy) return [];
  const to = checkPrefix(w.prefix, world).suggestion;
  const key = `namespace:prefix:${w.prefix}`;
  if (!w.prefixPinned)
    return [
      {
        key,
        item: 'namespace',
        severity: 'auto-resolved',
        what: `접두사 \`${w.prefix}\``,
        with: takenBy,
        fix: [`접두사를 \`${to}\`(으)로 바꿨습니다 — 이 오피스 pane 이름도 \`${to}-<역할>\`로 띄워 주세요`],
        actions: [],
        effect: { kind: 'change-prefix', to },
      },
    ];
  return [
    {
      key,
      item: 'namespace',
      severity: 'unresolvable',
      code: 'U7',
      what: `직접 정한 접두사 \`${w.prefix}\` (\`${w.prefix}-*\` 이름)`,
      with: `이미 쓰는 곳: ${takenBy}`,
      fix: [`접두사를 바꾸면 해결됩니다 (추천: \`${to}\`)`, '또는 그쪽 pane·오피스의 이름을 바꾸면 해결됩니다'],
      actions: [{ id: 'change-prefix', label: `접두사를 ${to}(으)로 바꾸기` }],
    },
  ];
};

// ─── 훅 읽기 (2·5 공통) ─────────────────────────────────

export interface HookEntry {
  file: SettingsFile;
  event: string;
  matcher: string;
  command: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** settings.json의 hooks → 명령 목록 (우리 `.oma/hooks/` 훅은 뺀다) */
export function listHooks(files: readonly SettingsFile[]): HookEntry[] {
  const out: HookEntry[] = [];
  for (const file of files) {
    const hooks = isObj(file.json) ? file.json.hooks : undefined;
    if (!isObj(hooks)) continue;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) continue;
      for (const g of groups) {
        if (!isObj(g) || !Array.isArray(g.hooks)) continue;
        const matcher = typeof g.matcher === 'string' ? g.matcher : '';
        for (const h of g.hooks) {
          if (!isObj(h) || typeof h.command !== 'string' || !h.command.trim()) continue;
          if (/\.oma\/hooks\//.test(h.command)) continue;
          out.push({ file, event, matcher, command: h.command.trim() });
        }
      }
    }
  }
  return out;
}

/** 훅 matcher가 이 도구에 걸리나 (비었거나 `*`면 모두) */
export function matcherHits(matcher: string, tool: string): boolean {
  const m = matcher.trim();
  if (!m || m === '*') return true;
  try {
    return new RegExp(`^(?:${m})$`).test(tool);
  } catch {
    return m === tool;
  }
}

const hookText = (w: ScanWorld, h: HookEntry) => `${h.command}\n${w.scripts[h.command] ?? ''}`;
/** 막을 수 있는 훅인가 (exit 2, decision block, permissionDecision deny) */
export const canBlock = (text: string) => /\bexit\s+2\b|exit\(\s*2\s*\)|"decision"\s*:\s*"block"|permissionDecision"?\s*:\s*"?(deny|ask)/.test(text);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 우리 접두사를 예외로 두었나 (스크립트에 `<prefix>-`가 이름으로 나오면 — 경로 조각 `/oma-tools/`는 빼고 — 예외 처리가 있다고 본다) */
const exempts = (text: string, prefix: string) => new RegExp(`(?<![/\\w.-])${escapeRe(prefix)}-(?![\\w.-]*/)`).test(text);

/** 역할에 필요한 Claude 도구 */
export function neededTools(role: RoleDef): string[] {
  if (role.kind !== 'claude') return [];
  if (role.permissions.write) return ['Edit', 'Write', 'Bash'];
  if (role.permissions.git === 'write') return ['Bash'];
  return [];
}

// ─── 2. 훅 ─────────────────────────────────────────────

const GUARD_EVENTS = new Set(['PreToolUse', 'PermissionRequest']);

export const detectHooks: Detector = (w) => {
  const out: Finding[] = [];
  const hooks = listHooks(w.settings).filter((h) => GUARD_EVENTS.has(h.event));
  const passive = new Map<string, HookEntry[]>();
  const target = { root: w.root, home: w.home, slugs: w.slugs };
  const unreadable = new Set(w.unreadable ?? []);
  for (const h of hooks) {
    const text = hookText(w, h);
    const hit = w.roles.flatMap((r) => neededTools(r).filter((t) => matcherHits(h.matcher, t)).map((t) => ({ role: r.name, tool: t })));
    const tools = [...new Set(hit.map((x) => x.tool))];
    const roles = [...new Set(hit.map((x) => x.role))];
    const label = `${h.file.label}의 ${h.event}(${h.matcher || '*'}) 훅 \`${short(h.command)}\``;
    const needs = `역할 ${roles.map((r) => `\`${r}\``).join(', ')}에 필요한 도구 ${tools.join('·')}`;
    const keyTail = `${h.file.label}:${h.event}:${h.matcher}:${h.command}`;
    const ifBlocked = [`역할 작업이 이 훅에 막히면, 그 훅에 herdr 이름 \`${w.prefix}-*\` 예외를 넣거나 훅을 끄면 해결됩니다`, `(앱은 ${h.file.label}을(를) 수정하지 않습니다)`];
    if (hit.length && unreadable.has(h.command)) {
      out.push({
        key: `hooks:warn:${keyTail}`,
        item: 'hooks',
        severity: 'auto-resolved',
        level: 'warning',
        what: label,
        with: `${needs} (스크립트를 읽을 수 없어 막는지 알 수 없음)`,
        fix: ['막지 않는다고 보고 계속합니다', ...ifBlocked],
        actions: [],
      });
      continue;
    }
    if (!hit.length || !canBlock(text) || exempts(text, w.prefix)) {
      const k = `${h.file.label}\u0000${h.event}`;
      passive.set(k, [...(passive.get(k) ?? []), h]);
      continue;
    }
    // 스크립트를 읽었으면 스크립트로, 아니면 인라인 명령으로 범위를 본다
    const scope = analyzeHook(w.scripts[h.command] ?? h.command, target);
    if (scope.kind === 'elsewhere') {
      out.push({
        key: `hooks:scope:${keyTail}`,
        item: 'hooks',
        severity: 'auto-resolved',
        level: 'info',
        what: label,
        with: `이 저장소 \`${w.root}\``,
        fix: [
          '이 저장소에는 적용되지 않는 훅 — 함께 둬도 됩니다',
          `훅이 막는 범위: ${scope.scopes
            .slice(0, 4)
            .map((x) => `\`${x}\``)
            .join(', ')}`,
        ],
        actions: [],
      });
      continue;
    }
    if (scope.kind === 'unclear') {
      out.push({
        key: `hooks:warn:${keyTail}`,
        item: 'hooks',
        severity: 'auto-resolved',
        level: 'warning',
        what: label,
        with: `${needs} (조건에 따라 exit 2로 막을 수 있으나 범위를 읽어 낼 수 없음)`,
        fix: ['막지 않는다고 보고 계속합니다', ...ifBlocked],
        actions: [],
      });
      continue;
    }
    const why =
      scope.reason === 'unconditional' ? '조건 없이 exit 2로 막음' : scope.reason === 'default-deny' ? '목록에 없는 이름·경로는 막음' : `이 저장소가 막는 범위 \`${scope.match ?? ''}\`에 들어감`;
    out.push({
      key: `hooks:block:${keyTail}`,
      item: 'hooks',
      severity: 'unresolvable',
      code: 'U1',
      what: label,
      with: `${needs} (${why})`,
      fix: [
        `그 훅에 herdr 이름 \`${w.prefix}-*\` 예외를 넣으면 해결됩니다`,
        '또는 그 훅을 끄면 해결됩니다',
        '또는 해당 역할의 권한(write·git)을 줄이면 해결됩니다',
        `(앱은 ${h.file.label}을(를) 수정하지 않습니다)`,
      ],
      actions: [ACCEPT],
    });
  }
  // 같은 이벤트의 다른 훅 목록 (막지 않음 → 함께 동작)
  for (const list of passive.values()) {
    const h = list[0]!;
    out.push({
      key: `hooks:list:${h.file.label}:${h.event}:${list.map((x) => x.command).join('|')}`,
      item: 'hooks',
      severity: 'auto-resolved',
      what: `${h.file.label}의 ${h.event} 훅 ${list.length}개`,
      with: '이 오피스의 역할 경계 훅',
      fix: [`우리 훅은 \`${w.prefix}-*\` 이름일 때만 판단하고 나머지는 바로 통과시켜 서로 막지 않습니다`, ...list.map((x) => `\`${short(x.command, 80)}\` (${x.matcher || '*'})`)],
      actions: [],
    });
  }
  return out;
};

// ─── 3. 지시문 ─────────────────────────────────────────

const NEGATED = /\b(don'?t|do not|never|not|no)\b|않|금지|말 것|마세요|하지 ?마/i;

interface InstrRule {
  id: string;
  /** 줄이 이 규칙인가 */
  test: (line: string) => boolean;
  /** 이 역할과 모순이면 설명 */
  clash: (role: RoleDef, w: ScanWorld) => string | undefined;
  fix: (role: RoleDef, doc: DocFile) => string[];
  actions: (role: RoleDef) => { id: string; label: string }[];
}

const LANGS: [RegExp, string, string][] = [
  [/english|영어/i, 'en', '영어'],
  [/korean|한국어/i, 'ko', '한국어'],
  [/japanese|일본어/i, 'ja', '일본어'],
  [/chinese|중국어/i, 'zh', '중국어'],
];
const LANG_RULE = /\b(always|only)\s+(respond|reply|answer|write|speak|communicate)\s+in\s+(english|korean|japanese|chinese)\b|\b(respond|reply|answer)\s+(only\s+)?in\s+(english|korean|japanese|chinese)\b|(한국어|영어|일본어|중국어)로(만)?\s*(답|응답|대답|작성|대화|말)/i;
const langOf = (line: string) => LANGS.find(([re]) => re.test(line.match(LANG_RULE)?.[0] ?? ''));

const removeRule = (doc: DocFile) => `또는 ${doc.label}에서 이 규칙을 빼면 해결됩니다`;
const dropRole = (role: RoleDef) => `또는 역할 \`${role.name}\`을(를) 쓰지 않으면(.oma/roles/${role.name}.md 삭제) 해결됩니다`;

export const INSTRUCTION_RULES: InstrRule[] = [
  {
    id: 'commit-direct',
    test: (l) => /\bcommit\s+(directly|your (own )?changes|after each|each change|everything|as you go)\b|직접 커밋|바로 커밋|각자 커밋|커밋까지 (하|해)/i.test(l) && !NEGATED.test(l),
    clash: (r) => (r.permissions.write && r.permissions.git !== 'write' ? `git: ${r.permissions.git} — 커밋하지 않는 역할` : undefined),
    fix: (r, d) => [`역할 \`${r.name}\`에 git: write를 주면 해결됩니다`, removeRule(d), dropRole(r)],
    actions: (r) => [{ id: `grant-git:${r.name}`, label: `${r.name}에 git: write 주기` }],
  },
  {
    id: 'no-commit',
    test: (l) => /\b(don'?t|do not|never)\s+(git\s+)?commit\b|커밋(을|은)?\s*하지\s*(마|않)|커밋 금지/i.test(l),
    clash: (r) => (r.permissions.git === 'write' ? 'git: write — 커밋하는 역할' : undefined),
    fix: (r, d) => [`역할 \`${r.name}\`의 git 권한을 read로 줄이면 해결됩니다 (하네스가 남은 변경을 대신 커밋)`, removeRule(d), dropRole(r)],
    actions: (r) => [{ id: `revoke-git:${r.name}`, label: `${r.name}의 git 권한을 read로` }],
  },
  {
    id: 'push',
    test: (l) => /\b(always|then|and)\s+push\b|\bpush\s+(directly|right away|immediately|to (main|master|origin))\b|바로 push|push까지/i.test(l) && !NEGATED.test(l),
    clash: (r) => (r.permissions.git === 'write' ? 'push는 사람 승인 게이트를 거친다 (D17)' : undefined),
    fix: (r, d) => [removeRule(d).replace(/^또는 /, ''), `또는 push는 게이트 탭에서 승인하는 것으로 정하면(역할 \`${r.name}\` 본문에 적기) 해결됩니다`],
    actions: () => [ACCEPT],
  },
  {
    id: 'no-branch',
    test: (l) => /\b(work|commit)\s+(directly\s+)?on\s+(main|master)\b|\b(do not|don'?t|never)\s+(create|make|use)\s+(new\s+|feature\s+)?branch(es)?\b|\bno\s+(feature\s+)?branches\b|브랜치(를)?\s*(만들지|쓰지)\s*(마|않)|main에서 (바로|직접)/i.test(l),
    clash: (r, w) => (r.permissions.write && w.runtime?.worktrees ? 'Task마다 `oma/<id>` 브랜치·worktree에서 작업 (D12)' : undefined),
    fix: (r, d) => [removeRule(d).replace(/^또는 /, ''), `또는 역할 \`${r.name}\`을(를) 읽기 전용(write: false)으로 바꾸면 해결됩니다`],
    actions: (r) => [{ id: `revoke-write:${r.name}`, label: `${r.name}을 읽기 전용으로` }],
  },
  {
    id: 'no-edit',
    test: (l) => /^\s*(?:[-*]\s*)?(do not|don'?t|never)\s+(edit|modify|change|write to)\s+(any\s+)?(files|code|source)\b|코드를?\s*(수정|편집)하지\s*(마|않)|읽기 전용으로만/i.test(l),
    clash: (r) => (r.permissions.write ? 'write: true — 파일을 고치는 역할' : undefined),
    fix: (r, d) => [removeRule(d).replace(/^또는 /, ''), `또는 역할 \`${r.name}\`을(를) 읽기 전용(write: false)으로 바꾸면 해결됩니다`, dropRole(r)],
    actions: (r) => [{ id: `revoke-write:${r.name}`, label: `${r.name}을 읽기 전용으로` }],
  },
  {
    id: 'language',
    test: (l) => LANG_RULE.test(l) && !/\b(don'?t|do not|never)\b/i.test(l),
    clash: () => undefined, // 줄마다 언어가 달라서 detectInstructions에서 따로 본다
    fix: (r, d) => [`역할 \`${r.name}\`의 lang을 맞추면 해결됩니다`, removeRule(d)],
    actions: () => [ACCEPT],
  },
];

/** 펜스 코드 블록 밖의 줄 */
function proseLines(text: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (!fence && line.trim() && line.length <= 400) out.push(line);
  }
  return out;
}

export const detectInstructions: Detector = (w) => {
  const out: Finding[] = [];
  for (const doc of w.docs) {
    const roles = w.roles.filter((r) => r.kind === doc.kind);
    if (!roles.length) continue;
    const lines = proseLines(doc.text);
    for (const rule of INSTRUCTION_RULES) {
      const hits = lines.filter(rule.test);
      if (!hits.length) continue;
      for (const role of roles) {
        let why = rule.clash(role, w);
        let quoted = hits;
        if (rule.id === 'language') {
          quoted = hits.filter((l) => {
            const lang = langOf(l);
            return lang && lang[1] !== role.lang.split('-')[0];
          });
          const lang = quoted[0] && langOf(quoted[0]);
          why = lang ? `lang: ${role.lang} (지시문은 ${lang[2]})` : undefined;
        }
        if (!why || !quoted.length) continue;
        out.push({
          key: `instructions:${doc.label}:${rule.id}:${role.name}`,
          item: 'instructions',
          severity: 'unresolvable',
          code: 'U2',
          what: `${doc.label}: ${quoted
            .slice(0, 2)
            .map((l) => `"${short(l.trim())}"`)
            .join(' / ')}`,
          with: `역할 \`${role.name}\` (${why})`,
          fix: rule.fix(role, doc),
          actions: rule.actions(role),
        });
      }
    }
  }
  return out;
};

// ─── 4. 공유 자원 ──────────────────────────────────────

/** 이 저장소 메인 트리 안인가 (하네스 worktree `<root>.oma-wt/` 밖) */
const inMainTree = (cwd: string | undefined, root: string) => {
  if (!cwd) return false;
  const c = resolve(cwd);
  const r = resolve(root);
  return c === r || c.startsWith(r + sep);
};

export const detectShared: Detector = (w) => {
  const out: Finding[] = [];
  const wt = !!w.runtime?.worktrees;
  const occupied = (key: string, who: string, where: string, held: string) => {
    const reason = `${who}이(가) ${where}을(를) 쓰는 중 — worktree가 없어 쓰기 Task 보류`;
    out.push({
      key,
      item: 'shared',
      severity: 'auto-resolved',
      what: `${who} (${where})`,
      with: wt ? '이 오피스 하네스의 쓰기 Task' : `이 오피스 하네스의 ${held}`,
      fix: [wt ? '우리 쓰기는 자체 worktree(`<저장소>.oma-wt/`)에서 하므로 계속 진행합니다' : `${held}을(를) 보류했습니다 — 그쪽이 끝나면 자동으로 재개합니다`],
      actions: [],
      ...(wt ? {} : { effect: { kind: 'hold-writes' as const, reason } }),
    });
    const since = w.firstSeen[key];
    if (!wt && since !== undefined && w.now - since >= OCCUPY_LONG_MS)
      out.push({
        key: `${key}:long`,
        item: 'shared',
        severity: 'unresolvable',
        code: 'U3',
        what: `${who}이(가) ${where}을(를) ${Math.round((w.now - since) / 60_000)}분째 쓰는 중`,
        with: `이 오피스 하네스의 ${held} (보류 중)`,
        fix: ['그쪽 작업이 끝나면 해결됩니다', '또는 그쪽을 다른 worktree로 옮기면 해결됩니다', '또는 보류된 Task를 건너뛰면 해결됩니다'],
        actions: [{ id: 'skip-held', label: '보류된 Task 건너뛰기' }],
      });
  };
  // 다른 에이전트가 메인 트리에서 작업 중
  for (const p of w.panes ?? []) {
    if (ours(p.name, w.prefix) || (p.agent !== 'claude' && p.agent !== 'codex') || !inMainTree(p.cwd, w.root)) continue;
    const who = p.name ? `herdr \`${p.name}\`` : `이름 없는 ${p.agent} pane`;
    occupied(`shared:main-tree:${p.name ?? p.agentId ?? '?'}`, who, `이 저장소 메인 트리 ${p.cwd}`, '쓰기 Task');
  }
  // 하네스 브랜치(`oma/*`)를 다른 곳에서 체크아웃
  const mine = worktreesRoot(w.root) + sep;
  for (const t of w.worktrees ?? []) {
    if (!t.branch?.startsWith('oma/') || resolve(t.path).startsWith(mine)) continue;
    occupied(`shared:branch:${t.branch}:${t.path}`, `브랜치 \`${t.branch}\` 체크아웃`, t.path, '쓰기 Task');
  }
  if (w.reclaimedLock)
    out.push({
      key: `shared:lock-reclaimed:${w.reclaimedLock.at}`,
      item: 'shared',
      severity: 'auto-resolved',
      what: '`.oma/lock` (끝난 프로세스의 잠금)',
      with: '이 서버의 오피스 하네스',
      fix: ['죽은 pid의 잠금을 회수하고 이어서 맡았습니다'],
      actions: [],
    });
  return out;
};

// ─── 5. 트리거 ─────────────────────────────────────────

const DISPATCH_RE = /herdr\s+(agent\s+prompt|pane\s+send)|\bclaude\s+(-p|--print)\b|\bcodex\s+exec\b/;
/** 우리가 보낸 지시 (`Read and do .oma/tasks/…`) */
export const OUR_PROMPT_RE = /^Read and do \S*\.oma\/tasks\//;

export const detectTrigger: Detector = (w) => {
  const out: Finding[] = [];
  const dispatchers = listHooks(w.settings).filter((h) => !GUARD_EVENTS.has(h.event) && DISPATCH_RE.test(hookText(w, h)) && !exempts(hookText(w, h), w.prefix));
  for (const h of dispatchers)
    out.push({
      key: `trigger:hook:${h.file.label}:${h.event}:${h.command}`,
      item: 'trigger',
      severity: 'auto-resolved',
      what: `${h.file.label}의 ${h.event} 훅 \`${short(h.command)}\` (다음 일을 보냄)`,
      with: '이 오피스 하네스의 지시',
      fix: ['우리 지시는 훅이 아니라 서버 감시로만 보내서 겹쳐 반응하지 않습니다', '이 훅이 우리 pane에 지시를 보내면 그 pane을 "외부 사용 중"으로 두고 배정에서 뺍니다'],
      actions: [],
    });
  for (const name of w.excluded)
    out.push({
      key: `trigger:excluded:${name}`,
      item: 'trigger',
      severity: 'auto-resolved',
      what: `\`${name}\` pane`,
      with: '이 오피스 하네스 배정',
      fix: ['사용자가 하네스에서 뺐습니다 — 새 배정을 하지 않습니다'],
      actions: [{ id: `include-pane:${name}`, label: '다시 하네스에 넣기' }],
      effect: { kind: 'hold-agent', name, reason: '하네스에서 뺌' },
    });
  for (const p of w.panes ?? []) {
    if (!p.name || !ours(p.name, w.prefix) || w.excluded.includes(p.name)) continue;
    const role = roleOfPane(w, p.name);
    if (!role || role.orchestrator) continue; // 오케스트레이터는 사용자와 대화한다
    const last = agentOf(w, p)?.meta?.lastPrompt as { text?: unknown; ts?: unknown } | undefined;
    if (typeof last?.text !== 'string' || typeof last.ts !== 'number' || OUR_PROMPT_RE.test(last.text) || w.now - last.ts > EXTERNAL_RECENT_MS) continue;
    const key = `trigger:external:${p.name}`;
    out.push({
      key,
      item: 'trigger',
      severity: 'auto-resolved',
      what: `\`${p.name}\`에 하네스가 보내지 않은 지시 ("${short(last.text, 80)}")`,
      with: '이 오피스 하네스의 지시',
      fix: ['이 pane을 "외부 사용 중"으로 두고 새 배정에서 뺐습니다 (30분 동안 외부 지시가 없으면 다시 배정)'],
      actions: [],
      effect: { kind: 'hold-agent', name: p.name, reason: '외부 사용 중' },
    });
    const since = w.firstSeen[key];
    if (since !== undefined && w.now - since >= EXTERNAL_PERSIST_MS)
      out.push({
        key: `trigger:two-orchestrators:${p.name}`,
        item: 'trigger',
        severity: 'unresolvable',
        code: 'U4',
        what: `\`${p.name}\` pane에 다른 곳(사람·다른 오케스트레이터${dispatchers.length ? `, 예: 훅 \`${short(dispatchers[0]!.command, 60)}\`` : ''})이 계속 지시를 보냄`,
        with: '이 오피스 하네스의 지시',
        fix: ['다른 쪽 트리거(훅·스크립트)가 이 pane에 보내지 않게 하면 해결됩니다', '또는 이 pane을 하네스에서 빼면 해결됩니다'],
        actions: [{ id: `exclude-pane:${p.name}`, label: '이 pane을 하네스에서 빼기' }],
      });
  }
  return out;
};

// ─── 6. 권한·승인 모드 ─────────────────────────────────

const STRICT_MODES = new Set(['plan', 'default']);

export const detectPermission: Detector = (w) => {
  const out: Finding[] = [];
  for (const p of w.panes ?? []) {
    if (!p.name || !ours(p.name, w.prefix) || p.agent !== 'claude') continue;
    const role = roleOfPane(w, p.name);
    if (!role || role.kind !== 'claude' || (!role.permissions.write && role.permissions.git !== 'write')) continue;
    const mode = agentOf(w, p)?.meta?.permissionMode;
    if (typeof mode !== 'string' || !STRICT_MODES.has(mode)) continue;
    out.push({
      key: `permission:mode:${p.name}:${mode}`,
      item: 'permission',
      severity: 'unresolvable',
      what: `\`${p.name}\`가 ${mode === 'plan' ? 'plan(계획) 모드' : 'default(매번 승인) 모드'}`,
      with: `역할 \`${role.name}\`의 ${role.permissions.write ? '파일 수정·명령 실행' : 'git 명령'} (승인 대기로 멈춤) — 이 pane에는 배정을 보류했습니다`,
      fix: ['`--permission-mode auto`(또는 acceptEdits)로 다시 띄우면 해결됩니다', '또는 이 역할을 수동 승인으로 쓰려면 "위험 수용"을 누르세요 (배정 재개)'],
      actions: [ACCEPT],
      effect: { kind: 'hold-agent', name: p.name, reason: `${mode} 모드` },
    });
  }
  for (const role of w.roles) {
    if (role.kind !== 'codex') continue;
    const names = w.roles.map((r) => r.name);
    const panes = (w.panes ?? []).filter((p) => p.name && isRoleAgent(p.name, w.prefix, role.name, names));
    const sandboxes = [...new Set(panes.map((p) => agentOf(w, p)?.meta?.sandbox).filter((s): s is string => typeof s === 'string'))];
    const readOnly = sandboxes.length > 0 && sandboxes.every((s) => s === 'read-only');
    if (!role.permissions.write && readOnly) continue; // 읽기 역할을 read-only sandbox로 → 경계가 지켜진다
    const sb = sandboxes.length ? `sandbox ${sandboxes.join(', ')}` : 'sandbox 모름';
    out.push({
      key: `permission:codex:${role.name}`,
      item: 'permission',
      severity: 'unresolvable',
      code: 'U6',
      what: `Codex 역할 \`${role.name}\` (${sb})`,
      with: `역할 경계 훅 — Codex는 Claude 훅을 쓰지 않아 ${role.permissions.write ? `경로·git: ${role.permissions.git} 제한` : '읽기 전용'}을 강제할 수 없음`,
      fix: [
        role.permissions.write ? 'sandbox를 workspace-write로 두고 경로·git 제한은 사람이 확인하면 됩니다' : '`codex --sandbox read-only`로 띄우면 해결됩니다',
        '또는 이 역할을 claude로 바꾸면 해결됩니다',
        '또는 위험을 받아들이면(위험 수용) 이 안내를 닫습니다',
      ],
      actions: [{ id: `role-to-claude:${role.name}`, label: `${role.name}을 claude로 바꾸기` }, ACCEPT],
    });
  }
  return out;
};

// ─── 7. 비용·레이트리밋 ────────────────────────────────

const KIND_SOURCE = { claude: 'claude-code', codex: 'codex' } as const;
const KIND_NAME = { claude: 'Claude', codex: 'Codex' } as const;

export const detectCost: Detector = (w) => {
  const out: Finding[] = [];
  const day = dayKey(w.now);
  for (const l of w.limits) {
    const per = new Map<string, number>();
    let mine = 0;
    let total = 0;
    for (const a of w.agents) {
      if (a.source !== KIND_SOURCE[l.kind]) continue;
      const c = a.usage?.daily?.[day]?.costUsd ?? 0;
      if (!c) continue;
      total += c;
      if (a.office?.id === w.officeId) mine += c;
      else {
        const n = a.office?.name ?? '라운지';
        per.set(n, (per.get(n) ?? 0) + c);
      }
    }
    const others = total - mine;
    const until = new Date(l.until).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    if (total > 0 && others / total >= COST_OTHERS_SHARE) {
      const [top, topUsd] = [...per.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['다른 곳', others];
      const alt = l.kind === 'claude' ? 'codex' : 'claude';
      out.push({
        key: `cost:limit:${l.kind}`,
        item: 'cost',
        severity: 'unresolvable',
        code: 'U5',
        what: `오늘 ${KIND_NAME[l.kind]} 사용량의 ${Math.round((others / total) * 100)}%(${usd(others)} / ${usd(total)})를 다른 오피스·하네스가 씀 (최다: ${top} ${usd(topUsd)})`,
        with: `${KIND_NAME[l.kind]} 레이트리밋(${short(l.reason, 60)}) → 이 오피스 새 배정 중지 (이 오피스 ${usd(mine)})`,
        fix: [`${top}을(를) 잠시 멈추면 해결됩니다`, `또는 이 오피스 역할 kind를 ${alt}로 바꾸면 해결됩니다`, `또는 쿨다운이 끝나면(${until}) 자동으로 재개합니다`],
        actions: [],
      });
    } else
      out.push({
        key: `cost:limit:${l.kind}:${l.until}`,
        item: 'cost',
        severity: 'auto-resolved',
        what: `${KIND_NAME[l.kind]} 레이트리밋 (${short(l.reason, 60)})`,
        with: '이 오피스 새 배정',
        fix: [`새 배정을 멈췄습니다 (진행 중인 작업은 계속) — ${until}에 쿨다운이 끝나면 자동으로 재개합니다`],
        actions: [],
      });
  }
  return out;
};

export const DETECTORS: readonly Detector[] = [detectNamespace, detectHooks, detectInstructions, detectShared, detectTrigger, detectPermission, detectCost];

/** 모든 감지기 (하나가 던져도 나머지는 돈다) */
export function detectAll(w: ScanWorld, onError?: (e: unknown) => void): Finding[] {
  return DETECTORS.flatMap((d) => {
    try {
      return d(w);
    } catch (e) {
      onError?.(e);
      return [];
    }
  });
}
