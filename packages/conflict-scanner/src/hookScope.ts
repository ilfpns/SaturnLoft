import { basename } from 'node:path';

/**
 * 막을 수 있는 훅(exit 2 등)이 **이 저장소에서** 막는지 짐작한다 (U1 오탐 줄이기).
 * - blocks: 무조건 막음 / 기본이 거부(`*)`·`else`·`|| exit 2`) / 범위가 이 저장소와 맞음 → U1
 * - elsewhere: 경로·저장소 범위가 분명하고 이 저장소가 들어가지 않음 → 정보 기록
 * - unclear: 조건부로 막지만 범위를 읽어 낼 수 없음 → 경고 (막지 않는다고 보고 계속)
 * 셸 스크립트는 if/case/루프 깊이를 따라가고, 그 밖(python·node)은 범위 문자열만 본다.
 */

export type HookScope =
  | { kind: 'blocks'; reason: 'unconditional' | 'default-deny' | 'matches-repo'; match?: string }
  | { kind: 'elsewhere'; scopes: string[] }
  | { kind: 'unclear' };

export interface RepoTarget {
  root: string;
  home?: string | undefined;
  /** `owner/repo` (git remote에서) */
  slugs?: readonly string[] | undefined;
}

/** 경로·저장소를 보고 판단하는 훅인가 */
const READS_PATH = /file_path|notebook_path|tool_input|\.cwd\b|\bcwd\b|CLAUDE_PROJECT_DIR|\bPWD\b|\bpwd\b|getcwd|git\s+(?:-C\s+\S+\s+)?(?:remote|rev-parse|config\s+--get\s+remote)/;
const NOT_SHELL = /^#!.*\b(python[0-9.]*|node|bun|deno|ruby|perl)\b|^\s*(import\s+\w|from\s+\w+\s+import|const\s+\w+\s*=\s*require\(|require\()/m;

/** heredoc 본문을 지운다 (명령이 아니므로) */
function dropHeredocs(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    out.push(line);
    const m = /<<-?\s*(['"]?)(\w+)\1/.exec(line);
    if (!m) continue;
    while (i + 1 < lines.length && lines[i + 1]!.trim() !== m[2]) {
      i++;
      out.push(''); // 줄 번호 유지
    }
  }
  return out.join('\n');
}

/** 따옴표 문자열을 빈 자리로, 주석을 지운다 (줄 구조는 유지) */
function stripQuotes(line: string): string {
  return line
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/(^|\s)#.*$/, '$1')
    .replace(/[0-9]*>&[0-9-]+|&>>?/g, ' ');
}

type Frame = { t: 'if'; inElse: boolean } | { t: 'case'; pattern: boolean; isDefault: boolean } | { t: 'loop' } | { t: 'group'; cond: '' | 'fn' | '&&' | '||' } | { t: 'sub' };
type Site = 'unconditional' | 'default-deny' | 'conditional';

/**
 * 셸 스크립트의 차단 지점마다 조건을 분류한다.
 * - unconditional: 어떤 조건 안에도 없음
 * - default-deny: `else`·`*)` 갈래 안, 또는 `cond || exit 2`
 * - conditional: if/case 갈래·`&&` 뒤 등
 */
export function blockSites(script: string): Site[] {
  const sites: Site[] = [];
  const stack: Frame[] = [];
  let atStart = true; // 문장 시작
  let after: '' | '&&' | '||' = '';
  let pendingCase = 0; // `case X in`을 기다리는 중
  let fnNext = false;
  const src = dropHeredocs(script);
  for (const raw of src.split('\n')) {
    const lineHasJsonBlock = /"decision"\s*:\s*"block"|permissionDecision"?\s*:\s*"?(deny|ask)/.test(raw);
    const line = stripQuotes(raw);
    const tokens = line.match(/;;|&&|\|\||[;|&(){}]|[^\s;|&(){}]+/g) ?? [];
    const classify = (): Site => {
      if (after === '&&') return 'conditional';
      if (after === '||') return 'default-deny';
      const top = [...stack].reverse().find((f) => f.t !== 'sub' && !(f.t === 'group' && f.cond === ''));
      if (!top) return 'unconditional';
      if (top.t === 'group') return top.cond === '||' ? 'default-deny' : 'conditional';
      if (top.t === 'if' && top.inElse) return 'default-deny';
      if (top.t === 'case' && top.isDefault) return 'default-deny';
      return 'conditional';
    };
    let jsonSeen = false;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      const top = stack[stack.length - 1];
      if (top?.t === 'case' && top.pattern) {
        // 패턴: `)`까지. `*`면 기본 갈래
        if (tok === 'esac') {
          stack.pop();
          atStart = false;
          continue;
        }
        if (tok === ')') {
          top.pattern = false;
          atStart = true;
          after = '';
          continue;
        }
        if (tok === '*' || tok === '"*"' || tok === "'*'") top.isDefault = true;
        continue;
      }
      if (pendingCase) {
        if (tok === 'in') {
          pendingCase = 0;
          stack.push({ t: 'case', pattern: true, isDefault: false });
        }
        continue;
      }
      if (tok === '\n' || tok === ';' || tok === '&') {
        atStart = true;
        after = '';
        continue;
      }
      if (tok === '&&' || tok === '||') {
        atStart = true;
        after = tok;
        continue;
      }
      if (tok === '|') {
        atStart = true;
        continue;
      }
      if (tok === ';;') {
        if (top?.t === 'case') {
          top.pattern = true;
          top.isDefault = false;
        }
        atStart = true;
        after = '';
        continue;
      }
      if (tok === '(') {
        if (tokens[i + 1] === ')') {
          // name() { … } — 함수 본문은 호출될 때만
          i++;
          fnNext = true;
          continue;
        }
        stack.push({ t: 'sub' });
        atStart = true;
        continue;
      }
      if (tok === ')') {
        if (top?.t === 'sub') stack.pop();
        atStart = false;
        continue;
      }
      if (tok === '{') {
        stack.push({ t: 'group', cond: fnNext ? 'fn' : after });
        fnNext = false;
        atStart = true;
        continue;
      }
      if (tok === '}') {
        if (top?.t === 'group') stack.pop();
        atStart = false;
        continue;
      }
      if (atStart) {
        if (tok === 'function') {
          fnNext = true;
          continue;
        }
        if (tok === 'if') {
          stack.push({ t: 'if', inElse: false });
          continue; // 조건 문장이 이어진다
        }
        if (tok === 'then' || tok === 'do') {
          after = '';
          continue;
        }
        if (tok === 'elif') {
          continue;
        }
        if (tok === 'else') {
          if (top?.t === 'if') top.inElse = true;
          after = '';
          continue;
        }
        if (tok === 'fi') {
          if (top?.t === 'if') stack.pop();
          atStart = false;
          continue;
        }
        if (tok === 'case') {
          pendingCase = 1;
          continue;
        }
        if (tok === 'for' || tok === 'while' || tok === 'until' || tok === 'select') {
          stack.push({ t: 'loop' });
          atStart = false;
          continue;
        }
        if (tok === 'done') {
          if (top?.t === 'loop') stack.pop();
          atStart = false;
          continue;
        }
        if (tok === 'exit' && tokens[i + 1] === '2') sites.push(classify());
        if (lineHasJsonBlock && !jsonSeen && /^(echo|printf|cat|jq)$/.test(tok)) {
          jsonSeen = true;
          sites.push(classify());
        }
        atStart = false;
      }
    }
    // 줄 끝 = 문장 끝 (`\` 이어 쓰기는 무시)
    if (!/\\$/.test(raw)) {
      atStart = true;
      after = '';
    }
  }
  return sites;
}

/** 범위로 보이는 문자열 (경로·`owner/repo`·URL) */
function pathLike(fragment: string): boolean {
  const f = fragment.replace(/^[\^(]+|[$)]+$/g, '');
  if (!f || /\s/.test(f)) return false; // 문장(안내 메시지)은 범위가 아니다
  if (/^(application|text|image|audio|video|multipart)\//i.test(f)) return false;
  if (/^\/(dev|tmp|usr|bin|sbin|etc|proc|opt\/homebrew)\b/.test(f)) return false;
  return /[\w.-]\/[\w.-]/.test(f) || /^(~|\$\{?HOME\}?|\$\{?CLAUDE_PROJECT_DIR\}?)\//.test(f);
}

/** 따옴표 문자열과 case 패턴 중 범위로 보이는 것 */
export function scopeLiterals(text: string): { value: string; glob: boolean }[] {
  const out: { value: string; glob: boolean }[] = [];
  const seen = new Set<string>();
  const add = (value: string, glob: boolean) => {
    const v = value.trim();
    if (!v || seen.has(v) || v.length > 400) return;
    if (!v.split('|').some(pathLike)) return;
    seen.add(v);
    out.push({ value: v, glob });
  };
  for (const m of dropHeredocs(text).matchAll(/'([^'\n]*)'|"((?:\\.|[^"\\\n])*)"/g)) add(m[1] ?? m[2] ?? '', false);
  // case 패턴: `  /a/b/*|*/c/*)` (따옴표 없는 것)
  for (const m of text.matchAll(/^\s*\(?([^\s()'"`;$=]+)\)\s/gm)) for (const p of m[1]!.split('|')) add(p, true);
  return out;
}

const expand = (s: string, t: RepoTarget) =>
  s
    .replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, t.root)
    .replace(/\$\{?HOME\}?/g, t.home ?? '\u0000')
    .replace(/^~(?=\/)/, t.home ?? '\u0000');

/** 이 저장소를 가리키는 문자열들 (경로·파일·remote) */
function targets(t: RepoTarget): string[] {
  const out = [t.root, `${t.root}/`, `${t.root}/src/index.ts`, `cd ${t.root} && git status`];
  for (const s of t.slugs ?? []) out.push(s, `github.com/${s}`, `https://github.com/${s}.git`, `git@github.com:${s}.git`);
  return out;
}

const globRe = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');

/** 범위 문자열이 이 저장소에 걸리나 */
export function literalMatches(lit: { value: string; glob: boolean }, t: RepoTarget): boolean {
  const value = expand(lit.value, t);
  const tg = targets(t);
  if (lit.glob) {
    try {
      const re = globRe(value);
      return tg.some((x) => re.test(x));
    } catch {
      return false;
    }
  }
  // 저장소 안쪽 경로 (`<root>/secret`)도 이 저장소
  if (value.split('|').some((p) => p.toLowerCase().startsWith(`${t.root.toLowerCase()}/`))) return true;
  try {
    const re = new RegExp(value, 'i');
    if (!re.test('') && tg.some((x) => re.test(x))) return true;
  } catch {
    // 정규식이 아니면 조각마다 문자열 비교
  }
  return value
    .split('|')
    .filter(pathLike)
    .some((p) => tg.some((x) => x.toLowerCase().includes(p.toLowerCase())));
}

/** 범위를 안내 문구용으로: 경로 조각만, 짧게 */
const show = (s: string) =>
  s
    .split('|')
    .filter(pathLike)
    .map((p) => p.replace(/[([].*$/, '').replace(/^\^/, ''))
    .map((p) => (p.length > 60 ? `${p.slice(0, 59)}…` : p));

/**
 * text = 스크립트 내용(읽었으면) 또는 훅 명령. 막을 수 있는 훅이라는 전제 (canBlock).
 */
export function analyzeHook(text: string, t: RepoTarget): HookScope {
  const shell = !NOT_SHELL.test(text);
  const sites = shell ? blockSites(text) : [];
  if (sites.includes('unconditional')) return { kind: 'blocks', reason: 'unconditional' };
  if (sites.includes('default-deny')) return { kind: 'blocks', reason: 'default-deny' };
  const lits = scopeLiterals(text);
  if (lits.length && READS_PATH.test(text)) {
    const hit = lits.find((l) => literalMatches(l, t));
    if (hit) return { kind: 'blocks', reason: 'matches-repo', match: show(hit.value).join('|') };
    return { kind: 'elsewhere', scopes: [...new Set(lits.flatMap((l) => show(l.value)))] };
  }
  return { kind: 'unclear' };
}

/** `owner/repo` (git remote URL에서) */
export function remoteSlugs(gitConfig: string): string[] {
  const out = new Set<string>();
  for (const m of gitConfig.matchAll(/^\s*url\s*=\s*(\S+)/gm)) {
    const s = /[:/]([^/:\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(m[1]!);
    if (s) out.add(s[1]!);
  }
  return [...out];
}

export const repoName = (root: string) => basename(root);
