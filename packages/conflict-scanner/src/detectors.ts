import { resolve, sep } from 'node:path';
import { dayKey, isMsg, joinDot, msg, textOf, type AgentState, type Msg, type MsgParam, type RoleDef } from '@oma/shared';
import { checkPrefix, isRoleAgent, prefixTakenBy } from '@oma/harness-core';
import { worktreesRoot } from '@oma/harness-runtime';
import { analyzeHook } from './hookScope.ts';
import type { Detector, DocFile, Effect, Finding, ScanPane, ScanWorld, SettingsFile } from './types.ts';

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
const ACCEPT = { id: 'accept', label: msg('cf.accept') };

/** 감지기가 만드는 결과: 문구는 메시지 코드(또는 그대로 보일 문자열) — coded()가 한국어 문자열 + 코드로 바꾼다 */
type FindingIn = Omit<Finding, 'what' | 'with' | 'fix' | 'actions' | 'effect' | 'whatMsg' | 'withMsg' | 'fixMsg'> & {
  what: MsgParam;
  with: MsgParam;
  fix: MsgParam[];
  actions: { id: string; label: MsgParam }[];
  effect?: { kind: 'change-prefix'; to: string } | { kind: 'hold-agent'; name: string; reason: MsgParam } | { kind: 'hold-writes'; reason: MsgParam };
};
const asMsg = (x: MsgParam): Msg => (isMsg(x) ? x : msg('raw', { s: x }));
function toFinding(f: FindingIn): Finding {
  const { effect, ...rest } = f;
  const out: Finding = {
    ...rest,
    what: textOf(f.what),
    with: textOf(f.with),
    fix: f.fix.map(textOf),
    whatMsg: asMsg(f.what),
    withMsg: asMsg(f.with),
    fixMsg: f.fix.map(asMsg),
    actions: f.actions.map((a) => ({ id: a.id, label: textOf(a.label), ...(isMsg(a.label) ? { labelMsg: a.label } : {}) })),
  };
  if (effect) out.effect = effect.kind === 'change-prefix' ? effect : ({ ...effect, reason: textOf(effect.reason), ...(isMsg(effect.reason) ? { reasonMsg: effect.reason } : {}) } as Effect);
  return out;
}
const coded = (d: (w: ScanWorld) => FindingIn[]): Detector => (w) => d(w).map(toFinding);
/** 문서 이름 (메시지 코드가 있으면 코드) */
const docName = (d: DocFile): MsgParam => d.labelMsg ?? d.label;

// ─── 1. 이름 공간 ───────────────────────────────────────

export const detectNamespace: Detector = coded((w) => {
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
        what: msg('cf.prefix.what', { prefix: w.prefix }),
        with: takenBy,
        fix: [msg('cf.prefix.fixed', { to })],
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
      what: msg('cf.prefixPinned.what', { prefix: w.prefix }),
      with: msg('cf.prefixPinned.with', { takenBy }),
      fix: [msg('cf.prefixPinned.fix1', { to }), msg('cf.prefixPinned.fix2')],
      actions: [{ id: 'change-prefix', label: msg('cf.prefixPinned.action', { to }) }],
    },
  ];
});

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

export const detectHooks: Detector = coded((w) => {
  const out: FindingIn[] = [];
  const hooks = listHooks(w.settings).filter((h) => GUARD_EVENTS.has(h.event));
  const passive = new Map<string, HookEntry[]>();
  const target = { root: w.root, home: w.home, slugs: w.slugs };
  const unreadable = new Set(w.unreadable ?? []);
  for (const h of hooks) {
    const text = hookText(w, h);
    const hit = w.roles.flatMap((r) => neededTools(r).filter((t) => matcherHits(h.matcher, t)).map((t) => ({ role: r.name, tool: t })));
    const tools = [...new Set(hit.map((x) => x.tool))];
    const roles = [...new Set(hit.map((x) => x.role))];
    const label = msg('cf.hook.label', { file: h.file.label, event: h.event, matcher: h.matcher || '*', command: short(h.command) });
    const needs = msg('cf.hook.needs', { roles: roles.map((r) => `\`${r}\``).join(', '), tools: tools.join('·') });
    const keyTail = `${h.file.label}:${h.event}:${h.matcher}:${h.command}`;
    const ifBlocked = [msg('cf.hook.ifBlocked', { prefix: w.prefix }), msg('cf.hook.appWontEdit', { file: h.file.label })];
    if (hit.length && unreadable.has(h.command)) {
      out.push({
        key: `hooks:warn:${keyTail}`,
        item: 'hooks',
        severity: 'auto-resolved',
        level: 'warning',
        what: label,
        with: msg('cf.hook.unreadable', { needs }),
        fix: [msg('cf.hook.assumeOk'), ...ifBlocked],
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
        with: msg('cf.hook.thisRepo', { root: w.root }),
        fix: [
          msg('cf.hook.notThisRepo'),
          msg('cf.hook.scope', {
            scopes: scope.scopes
              .slice(0, 4)
              .map((x) => `\`${x}\``)
              .join(', '),
          }),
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
        with: msg('cf.hook.unknownScope', { needs }),
        fix: [msg('cf.hook.assumeOk'), ...ifBlocked],
        actions: [],
      });
      continue;
    }
    const why =
      scope.reason === 'unconditional' ? msg('cf.hook.unconditional') : scope.reason === 'default-deny' ? msg('cf.hook.defaultDeny') : msg('cf.hook.inScope', { match: scope.match ?? '' });
    out.push({
      key: `hooks:block:${keyTail}`,
      item: 'hooks',
      severity: 'unresolvable',
      code: 'U1',
      what: label,
      with: msg('cf.hook.blocks', { needs, why }),
      fix: [
        msg('cf.hook.fixException', { prefix: w.prefix }),
        msg('cf.hook.fixDisable'),
        msg('cf.hook.fixPerms'),
        msg('cf.hook.appWontEdit', { file: h.file.label }),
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
      what: msg('cf.hooks.what', { file: h.file.label, event: h.event, n: list.length }),
      with: msg('cf.hooks.with'),
      fix: [msg('cf.hooks.fix', { prefix: w.prefix }), ...list.map((x) => msg('cf.hooks.item', { command: short(x.command, 80), matcher: x.matcher || '*' }))],
      actions: [],
    });
  }
  return out;
});

// ─── 3. 지시문 ─────────────────────────────────────────

const NEGATED = /\b(don'?t|do not|never|not|no)\b|않|금지|말 것|마세요|하지 ?마/i;

interface InstrRule {
  id: string;
  /** 줄이 이 규칙인가 */
  test: (line: string) => boolean;
  /** 이 역할과 모순이면 설명 */
  clash: (role: RoleDef, w: ScanWorld) => Msg | undefined;
  fix: (role: RoleDef, doc: DocFile) => Msg[];
  actions: (role: RoleDef) => { id: string; label: Msg }[];
}

const LANGS: [RegExp, string, Msg][] = [
  [/english|영어/i, 'en', msg('cf.lang.en')],
  [/korean|한국어/i, 'ko', msg('cf.lang.ko')],
  [/japanese|일본어/i, 'ja', msg('cf.lang.ja')],
  [/chinese|중국어/i, 'zh', msg('cf.lang.zh')],
];
const LANG_RULE = /\b(always|only)\s+(respond|reply|answer|write|speak|communicate)\s+in\s+(english|korean|japanese|chinese)\b|\b(respond|reply|answer)\s+(only\s+)?in\s+(english|korean|japanese|chinese)\b|(한국어|영어|일본어|중국어)로(만)?\s*(답|응답|대답|작성|대화|말)/i;
const langOf = (line: string) => LANGS.find(([re]) => re.test(line.match(LANG_RULE)?.[0] ?? ''));

const removeRule = (doc: DocFile) => msg('cf.instr.removeRule', { file: docName(doc) });
/** 첫 해결책으로 쓸 때 ("또는" 없이) */
const removeRuleFirst = (doc: DocFile) => msg('cf.instr.removeRuleFirst', { file: docName(doc) });
const dropRole = (role: RoleDef) => msg('cf.instr.dropRole', { role: role.name });

export const INSTRUCTION_RULES: InstrRule[] = [
  {
    id: 'commit-direct',
    test: (l) => /\bcommit\s+(directly|your (own )?changes|after each|each change|everything|as you go)\b|직접 커밋|바로 커밋|각자 커밋|커밋까지 (하|해)/i.test(l) && !NEGATED.test(l),
    clash: (r) => (r.permissions.write && r.permissions.git !== 'write' ? msg('cf.instr.commitClash', { git: r.permissions.git }) : undefined),
    fix: (r, d) => [msg('cf.instr.commitFix', { role: r.name }), removeRule(d), dropRole(r)],
    actions: (r) => [{ id: `grant-git:${r.name}`, label: msg('cf.instr.commitAction', { role: r.name }) }],
  },
  {
    id: 'no-commit',
    test: (l) => /\b(don'?t|do not|never)\s+(git\s+)?commit\b|커밋(을|은)?\s*하지\s*(마|않)|커밋 금지/i.test(l),
    clash: (r) => (r.permissions.git === 'write' ? msg('cf.instr.noCommitClash') : undefined),
    fix: (r, d) => [msg('cf.instr.noCommitFix', { role: r.name }), removeRule(d), dropRole(r)],
    actions: (r) => [{ id: `revoke-git:${r.name}`, label: msg('cf.instr.noCommitAction', { role: r.name }) }],
  },
  {
    id: 'push',
    test: (l) => /\b(always|then|and)\s+push\b|\bpush\s+(directly|right away|immediately|to (main|master|origin))\b|바로 push|push까지/i.test(l) && !NEGATED.test(l),
    clash: (r) => (r.permissions.git === 'write' ? msg('cf.instr.pushClash') : undefined),
    fix: (r, d) => [removeRuleFirst(d), msg('cf.instr.pushFix', { role: r.name })],
    actions: () => [ACCEPT],
  },
  {
    id: 'no-branch',
    test: (l) => /\b(work|commit)\s+(directly\s+)?on\s+(main|master)\b|\b(do not|don'?t|never)\s+(create|make|use)\s+(new\s+|feature\s+)?branch(es)?\b|\bno\s+(feature\s+)?branches\b|브랜치(를)?\s*(만들지|쓰지)\s*(마|않)|main에서 (바로|직접)/i.test(l),
    clash: (r, w) => (r.permissions.write && w.runtime?.worktrees ? msg('cf.instr.branchClash') : undefined),
    fix: (r, d) => [removeRuleFirst(d), msg('cf.instr.readOnlyFix', { role: r.name })],
    actions: (r) => [{ id: `revoke-write:${r.name}`, label: msg('cf.instr.readOnlyAction', { role: r.name }) }],
  },
  {
    id: 'no-edit',
    test: (l) => /^\s*(?:[-*]\s*)?(do not|don'?t|never)\s+(edit|modify|change|write to)\s+(any\s+)?(files|code|source)\b|코드를?\s*(수정|편집)하지\s*(마|않)|읽기 전용으로만/i.test(l),
    clash: (r) => (r.permissions.write ? msg('cf.instr.noEditClash') : undefined),
    fix: (r, d) => [removeRuleFirst(d), msg('cf.instr.readOnlyFix', { role: r.name }), dropRole(r)],
    actions: (r) => [{ id: `revoke-write:${r.name}`, label: msg('cf.instr.readOnlyAction', { role: r.name }) }],
  },
  {
    id: 'language',
    test: (l) => LANG_RULE.test(l) && !/\b(don'?t|do not|never)\b/i.test(l),
    clash: () => undefined, // 줄마다 언어가 달라서 detectInstructions에서 따로 본다
    fix: (r, d) => [msg('cf.instr.langFix', { role: r.name }), removeRule(d)],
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

export const detectInstructions: Detector = coded((w) => {
  const out: FindingIn[] = [];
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
          why = lang ? msg('cf.instr.langWhy', { lang: role.lang, doc: lang[2] }) : undefined;
        }
        if (!why || !quoted.length) continue;
        out.push({
          key: `instructions:${doc.label}:${rule.id}:${role.name}`,
          item: 'instructions',
          severity: 'unresolvable',
          code: 'U2',
          what: msg('cf.instr.what', {
            doc: docName(doc),
            quotes: quoted
              .slice(0, 2)
              .map((l) => `"${short(l.trim())}"`)
              .join(' / '),
          }),
          with: msg('cf.instr.with', { role: role.name, why }),
          fix: rule.fix(role, doc),
          actions: rule.actions(role),
        });
      }
    }
  }
  return out;
});

// ─── 4. 공유 자원 ──────────────────────────────────────

/** 이 저장소 메인 트리 안인가 (하네스 worktree `<root>.oma-wt/` 밖) */
const inMainTree = (cwd: string | undefined, root: string) => {
  if (!cwd) return false;
  const c = resolve(cwd);
  const r = resolve(root);
  return c === r || c.startsWith(r + sep);
};

export const detectShared: Detector = coded((w) => {
  const out: FindingIn[] = [];
  const wt = !!w.runtime?.worktrees;
  /** 다른 도구 때문에 기다리는 쓰기 작업 수 (U3 둘째 줄) */
  const heldN = (w.runtime?.tasks ?? []).filter((t) => t.status === 'queued' && t.attention === 'conflict-hold').length;
  const occupied = (key: string, who: MsgParam, where: MsgParam, held: MsgParam, longWhere: MsgParam = where) => {
    const reason = msg('task.conflictHold', { who, where });
    out.push({
      key,
      item: 'shared',
      severity: 'auto-resolved',
      what: msg('cf.shared.what', { who, where }),
      with: wt ? msg('cf.shared.ourWrites') : msg('cf.shared.ourHeld', { held }),
      fix: [wt ? msg('cf.shared.wtContinue') : msg('cf.shared.heldResume', { held })],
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
        what: msg('cf.shared.longWhat', { who, where: longWhere, min: Math.round((w.now - since) / 60_000) }),
        with: heldN > 0 ? msg('cf.shared.longWith', { n: heldN }) : msg('cf.shared.longWithAny'),
        fix: [msg('cf.shared.fixDone'), msg('cf.shared.fixMove'), msg('cf.shared.fixSkip')],
        actions: [{ id: 'skip-held', label: msg('cf.shared.skipAction') }],
      });
  };
  // 다른 에이전트가 메인 트리에서 작업 중
  for (const p of w.panes ?? []) {
    if (ours(p.name, w.prefix) || (p.agent !== 'claude' && p.agent !== 'codex') || !inMainTree(p.cwd, w.root)) continue;
    const who = p.name ? msg('cf.shared.herdrWho', { name: p.name }) : msg('cf.shared.unnamedWho', { agent: p.agent });
    occupied(`shared:main-tree:${p.name ?? p.agentId ?? '?'}`, who, msg('cf.shared.mainTree', { path: p.cwd ?? '' }), msg('cf.shared.writeTask'), msg('cf.shared.mainFolder'));
  }
  // 하네스 브랜치(`oma/*`)를 다른 곳에서 체크아웃
  const mine = worktreesRoot(w.root) + sep;
  for (const t of w.worktrees ?? []) {
    if (!t.branch?.startsWith('oma/') || resolve(t.path).startsWith(mine)) continue;
    occupied(`shared:branch:${t.branch}:${t.path}`, msg('cf.shared.branchWho', { branch: t.branch }), t.path, msg('cf.shared.writeTask'));
  }
  if (w.reclaimedLock)
    out.push({
      key: `shared:lock-reclaimed`, // one record per office, not one more per takeover (qa-23 N6)
      item: 'shared',
      severity: 'auto-resolved',
      what: msg('cf.lock.what'),
      with: msg('cf.lock.with'),
      fix: [msg('cf.lock.fix')],
      actions: [],
    });
  return out;
});

// ─── 5. 트리거 ─────────────────────────────────────────

const DISPATCH_RE = /herdr\s+(agent\s+prompt|pane\s+send)|\bclaude\s+(-p|--print)\b|\bcodex\s+exec\b/;
/** 우리가 보낸 지시 (`Read and do .oma/tasks/…`) */
export const OUR_PROMPT_RE = /^Read and do \S*\.oma\/tasks\//;

export const detectTrigger: Detector = coded((w) => {
  const out: FindingIn[] = [];
  const dispatchers = listHooks(w.settings).filter((h) => !GUARD_EVENTS.has(h.event) && DISPATCH_RE.test(hookText(w, h)) && !exempts(hookText(w, h), w.prefix));
  for (const h of dispatchers)
    out.push({
      key: `trigger:hook:${h.file.label}:${h.event}:${h.command}`,
      item: 'trigger',
      severity: 'auto-resolved',
      what: msg('cf.trigger.hookWhat', { file: h.file.label, event: h.event, command: short(h.command) }),
      with: msg('cf.trigger.ourInstr'),
      fix: [msg('cf.trigger.hookFix1'), msg('cf.trigger.hookFix2')],
      actions: [],
    });
  for (const name of w.excluded)
    out.push({
      key: `trigger:excluded:${name}`,
      item: 'trigger',
      severity: 'auto-resolved',
      what: msg('cf.trigger.paneWhat', { name }),
      with: msg('cf.trigger.ourAssign'),
      fix: [msg('cf.trigger.excludedFix')],
      actions: [{ id: `include-pane:${name}`, label: msg('cf.trigger.includeAction') }],
      effect: { kind: 'hold-agent', name, reason: msg('cf.trigger.excluded') },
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
      what: msg('cf.trigger.foreignWhat', { name: p.name, text: short(last.text, 80) }),
      with: msg('cf.trigger.ourInstr'),
      fix: [msg('cf.trigger.foreignFix')],
      actions: [],
      effect: { kind: 'hold-agent', name: p.name, reason: msg('cf.trigger.external') },
    });
    const since = w.firstSeen[key];
    if (since !== undefined && w.now - since >= EXTERNAL_PERSIST_MS)
      out.push({
        key: `trigger:two-orchestrators:${p.name}`,
        item: 'trigger',
        severity: 'unresolvable',
        code: 'U4',
        what: dispatchers.length ? msg('cf.trigger.repeatWhatHook', { name: p.name, command: short(dispatchers[0]!.command, 60) }) : msg('cf.trigger.repeatWhat', { name: p.name }),
        with: msg('cf.trigger.ourInstr'),
        fix: [msg('cf.trigger.repeatFix1'), msg('cf.trigger.repeatFix2')],
        actions: [{ id: `exclude-pane:${p.name}`, label: msg('cf.trigger.excludeAction') }],
      });
  }
  return out;
});

// ─── 6. 권한·승인 모드 ─────────────────────────────────

// plan 모드는 파일을 못 고친다 → 보류. default(일반 승인)는 D49부터 기본 — 승인은 pane에서 사용자가, 앱은 blocked로 보여 준다
const STRICT_MODES = new Set(['plan']);

/** 넓은 허용 규칙: 파일·셸 도구 전체 또는 와일드카드 (S27-2) */
const BROAD_TOOLS = new Set(['bash', 'write', 'edit', 'multiedit', 'notebookedit']);
export function broadAllow(rule: string): boolean {
  const m = /^\s*([^(\s]+)\s*(?:\((.*)\))?\s*$/.exec(rule);
  if (!m) return false;
  const tool = m[1]!;
  const arg = m[2]?.trim();
  if (tool.includes('*')) return true;
  if (!BROAD_TOOLS.has(tool.toLowerCase())) return false;
  if (arg === undefined || arg === '') return true;
  // 인자가 와일드카드뿐이거나 (`*`, `:*`, `**`), 파일 도구가 `**`로 저장소 전체를 가리킴
  if (/^[:*/\s]*$/.test(arg) || (tool.toLowerCase() !== 'bash' && arg.includes('**'))) return true;
  // sec-28 S28-3: a wildcard after a general-purpose command (shell, interpreter, git, file writers) runs anything
  const first = /^\s*([^\s:*]+)/.exec(arg)?.[1]?.toLowerCase() ?? '';
  return tool.toLowerCase() === 'bash' && arg.includes('*') && ANY_COMMAND.has(first.replace(/^.*\//, ''));
}

/** Commands that can write any file or run any code once their arguments are open (S28-3) */
const ANY_COMMAND = new Set(
  'sh bash zsh fish dash env eval exec xargs sudo git node nodejs python python3 perl ruby php deno bun bunx npx pnpx tsx ts-node cp mv tee dd ln install chmod rsync curl wget sed awk cat echo printf find make'.split(' '),
);

/** Repo settings `env` keys that change how commands and hooks start (S28-1/S28-3) */
const RISKY_ENV = /^(NODE_OPTIONS|CLAUDE_CODE_SHELL(_PREFIX)?|SHELL|BASH_ENV|ENV|PATH|LD_[A-Z_]+|DYLD_[A-Z_]+)$/;

/**
 * 저장소의 Claude 설정이 role-guard를 약하게 함 (S27-2): `disableAllHooks`, 넓은 `permissions.allow`, `permissions.defaultMode`.
 * 프로젝트·local 설정만 (사용자 전역 설정은 사용자의 것). 앱이 띄우는 Claude pane을 막는 해결 불가 충돌
 */
export function weakeningSettings(files: readonly SettingsFile[]): { label: string; issues: Msg[] }[] {
  const out: { label: string; issues: Msg[] }[] = [];
  for (const f of files) {
    if (f.scope === 'global' || typeof f.json !== 'object' || f.json === null) continue;
    const j = f.json as Record<string, unknown>;
    const issues: Msg[] = [];
    if (j.disableAllHooks === true) issues.push(msg('cf.settings.hooksOff'));
    const p = typeof j.permissions === 'object' && j.permissions !== null ? (j.permissions as Record<string, unknown>) : {};
    const broad = Array.isArray(p.allow) ? p.allow.filter((x): x is string => typeof x === 'string' && broadAllow(x)) : [];
    if (broad.length) issues.push(msg('cf.settings.allow', { list: broad.slice(0, 5).map((x) => `\`${short(x, 40)}\``).join(', ') }));
    if (typeof p.defaultMode === 'string' && p.defaultMode !== 'default') issues.push(msg('cf.settings.mode', { mode: short(p.defaultMode, 30) }));
    const env = typeof j.env === 'object' && j.env !== null ? Object.keys(j.env).filter((k) => RISKY_ENV.test(k)) : [];
    if (env.length) issues.push(msg('cf.settings.env', { list: env.slice(0, 5).map((k) => `\`${short(k, 40)}\``).join(', ') }));
    if (issues.length) out.push({ label: f.label, issues });
  }
  return out;
}

export const detectPermission: Detector = coded((w) => {
  const out: FindingIn[] = [];
  if (w.roles.some((r) => r.kind === 'claude'))
    for (const s of weakeningSettings(w.settings))
      out.push({
        key: `permission:settings:${s.label}`,
        item: 'permission',
        severity: 'unresolvable',
        what: msg('cf.settings.what', { file: s.label }),
        with: msg('cf.settings.with', { list: joinDot(s.issues) }),
        fix: [msg('cf.settings.fix1', { file: s.label }), msg('cf.settings.fix2')],
        actions: [ACCEPT],
      });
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
      what: msg(mode === 'plan' ? 'cf.perm.planWhat' : 'cf.perm.defaultWhat', { name: p.name }),
      with: msg(role.permissions.write ? 'cf.perm.writeWith' : 'cf.perm.gitWith', { role: role.name }),
      fix: [msg('cf.perm.fix1'), msg('cf.perm.fix2')],
      actions: [ACCEPT],
      effect: { kind: 'hold-agent', name: p.name, reason: msg('cf.perm.held', { mode }) },
    });
  }
  for (const role of w.roles) {
    if (role.kind !== 'codex') continue;
    const names = w.roles.map((r) => r.name);
    const panes = (w.panes ?? []).filter((p) => p.name && isRoleAgent(p.name, w.prefix, role.name, names));
    const seen = [...new Set(panes.map((p) => agentOf(w, p)?.meta?.sandbox).filter((s): s is string => typeof s === 'string'))];
    // 아직 pane이 없다 (첫 시작 전): 앱이 띄울 때 붙이는 --sandbox로 판단한다 (qa-23 M7 — "알 수 없음"으로 시작을 막지 않게)
    const sandboxes = seen.length || panes.length ? seen : [role.permissions.write ? 'workspace-write' : 'read-only'];
    const readOnly = sandboxes.length > 0 && sandboxes.every((s) => s === 'read-only');
    if (!role.permissions.write && readOnly) continue; // 읽기 역할을 read-only sandbox로 → 경계가 지켜진다
    const sb = sandboxes.length ? msg('cf.codex.sandbox', { list: sandboxes.join(', ') }) : msg('cf.codex.sandboxUnknown');
    out.push({
      key: `permission:codex:${role.name}`,
      item: 'permission',
      severity: 'unresolvable',
      code: 'U6',
      what: msg('cf.codex.what', { role: role.name, sandbox: sb }),
      with: role.permissions.write ? msg('cf.codex.withWrite', { git: role.permissions.git }) : msg('cf.codex.withRead'),
      fix: [
        role.permissions.write ? msg('cf.codex.fixWrite') : msg('cf.codex.fixRead'),
        msg('cf.codex.fixClaude'),
        msg('cf.codex.fixAccept'),
      ],
      actions: [{ id: `role-to-claude:${role.name}`, label: msg('cf.codex.action', { role: role.name }) }, ACCEPT],
    });
  }
  return out;
});

// ─── 7. 비용·레이트리밋 ────────────────────────────────

const KIND_SOURCE = { claude: 'claude-code', codex: 'codex' } as const;
const KIND_NAME = { claude: 'Claude', codex: 'Codex' } as const;

export const detectCost: Detector = coded((w) => {
  const out: FindingIn[] = [];
  const day = dayKey(w.now);
  for (const l of w.limits) {
    const per = new Map<string, number>();
    const names = new Map<string, MsgParam>();
    let mine = 0;
    let total = 0;
    for (const a of w.agents) {
      if (a.source !== KIND_SOURCE[l.kind]) continue;
      const c = a.usage?.daily?.[day]?.costUsd ?? 0;
      if (!c) continue;
      total += c;
      if (a.office?.id === w.officeId) mine += c;
      else {
        const n = a.office?.name ?? '';
        if (!names.has(n)) names.set(n, a.office?.name ?? msg('cf.cost.lounge'));
        per.set(n, (per.get(n) ?? 0) + c);
      }
    }
    const others = total - mine;
    const until = new Date(l.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const reason = l.reasonMsg ?? short(l.reason, 60);
    if (total > 0 && others / total >= COST_OTHERS_SHARE) {
      const [topKey, topUsd] = [...per.entries()].sort((a, b) => b[1] - a[1])[0] ?? [undefined, others];
      const top: MsgParam = topKey === undefined ? msg('cf.cost.elsewhere') : (names.get(topKey) ?? topKey);
      const alt = l.kind === 'claude' ? 'codex' : 'claude';
      out.push({
        key: `cost:limit:${l.kind}`,
        item: 'cost',
        severity: 'unresolvable',
        code: 'U5',
        what: msg('cf.cost.what', { kind: KIND_NAME[l.kind], pct: Math.round((others / total) * 100), others: usd(others), total: usd(total), top, topUsd: usd(topUsd) }),
        with: msg('cf.cost.with', { kind: KIND_NAME[l.kind], reason, mine: usd(mine) }),
        fix: [msg('cf.cost.fix1', { top }), msg('cf.cost.fix2', { alt }), msg('cf.cost.fix3', { until })],
        actions: [],
      });
    } else
      out.push({
        key: `cost:limit:${l.kind}:${l.until}`,
        item: 'cost',
        severity: 'auto-resolved',
        what: msg('cf.limit.what', { kind: KIND_NAME[l.kind], reason }),
        with: msg('cf.limit.with'),
        fix: [msg('cf.limit.fix', { until })],
        actions: [],
      });
  }
  return out;
});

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
