/**
 * 저장소 기준 경로 glob (plan-12 `owns`/`reads`, 라우팅 byPath). 순수 함수.
 * 지원: `**`(0개 이상 경로 조각), `*`, `?`, `[abc]`, `{a,b}`, 앞의 `!`(제외 — globsMatch에서만).
 * 경로 구분자는 `/`. 앞의 `./`와 끝의 `/`는 무시하고, 와일드카드가 없는 패턴은 그 아래 전부(`p/**`)도 가리킨다.
 */

const WILD = /[*?[{]/;

/** `{a,b}` 펼치기 (중첩 가능, 최대 64개) */
export function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{');
  if (open < 0) return [pattern];
  let depth = 0;
  let close = -1;
  const commas: number[] = [];
  for (let i = open; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    } else if (c === ',' && depth === 1) commas.push(i);
  }
  if (close < 0) return [pattern];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const cuts = [open, ...commas, close];
  const out: string[] = [];
  for (let k = 0; k < cuts.length - 1 && out.length < 64; k++) {
    const alt = pattern.slice(cuts[k]! + 1, cuts[k + 1]);
    for (const e of expandBraces(head + alt + tail)) if (out.length < 64) out.push(e);
  }
  return out;
}

const norm = (p: string) => p.trim().replace(/^\.\//, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
const segments = (p: string) => (p ? p.split('/') : []);
const hasWild = (seg: string) => WILD.test(seg);

/** 패턴 하나(중괄호 없는) → 경로 조각 목록. 와일드카드 없는 패턴은 끝에 `**`를 붙인다 */
function patternSegs(p: string): string[] {
  const segs = segments(norm(p));
  return segs.some(hasWild) || !segs.length ? segs : [...segs, '**'];
}

const segReCache = new Map<string, RegExp>();
function segRe(seg: string): RegExp {
  let re = segReCache.get(seg);
  if (!re) {
    let src = '';
    for (let i = 0; i < seg.length; i++) {
      const c = seg[i]!;
      if (c === '*') src += '[^/]*';
      else if (c === '?') src += '[^/]';
      else if (c === '[') {
        const end = seg.indexOf(']', i + 1);
        if (end < 0) src += '\\[';
        else {
          const body = seg.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\');
          src += `[${body}]`;
          i = end;
        }
      } else src += c.replace(/[.+^${}()|\\\]]/g, '\\$&');
    }
    re = new RegExp(`^${src}$`);
    segReCache.set(seg, re);
  }
  return re;
}

function matchSegs(pat: string[], path: string[], i = 0, j = 0): boolean {
  if (i === pat.length) return j === path.length;
  const p = pat[i]!;
  if (p === '**') {
    for (let k = j; k <= path.length; k++) if (matchSegs(pat, path, i + 1, k)) return true;
    return false;
  }
  if (j === path.length) return false;
  return segRe(p).test(path[j]!) && matchSegs(pat, path, i + 1, j + 1);
}

/** 경로가 glob 하나에 맞나 (`!`는 무시) */
export function globMatch(pattern: string, path: string): boolean {
  const target = segments(norm(path));
  return expandBraces(pattern.replace(/^!/, '')).some((p) => matchSegs(patternSegs(p), target));
}

/** 경로가 목록에 맞나: 긍정 패턴 하나 이상에 맞고 `!` 패턴에는 안 맞음 */
export function globsMatch(patterns: readonly string[], path: string): boolean {
  const pos = patterns.filter((p) => !p.trim().startsWith('!'));
  const neg = patterns.filter((p) => p.trim().startsWith('!'));
  return pos.some((p) => globMatch(p, path)) && !neg.some((p) => globMatch(p, path));
}

/** 와일드카드가 있는 조각 둘이 같은 이름에 맞을 수 있나 — 앞·뒤 고정 글자만 본다 (모르면 true) */
function segsMayMeet(a: string, b: string): boolean {
  if (a === b) return true;
  const aw = hasWild(a);
  const bw = hasWild(b);
  if (!aw && !bw) return false;
  if (!aw) return segRe(b).test(a);
  if (!bw) return segRe(a).test(b);
  const pre = (s: string) => s.slice(0, s.search(WILD));
  const suf = (s: string) => {
    let k = s.length;
    while (k > 0 && !WILD.test(s[k - 1]!) && s[k - 1] !== ']' && s[k - 1] !== '}') k--;
    return s.slice(k);
  };
  const [pa, pb, sa, sb] = [pre(a), pre(b), suf(a), suf(b)];
  if (!(pa.startsWith(pb) || pb.startsWith(pa))) return false;
  if (!(sa.endsWith(sb) || sb.endsWith(sa))) return false;
  return true;
}

function segsOverlap(a: string[], b: string[]): boolean {
  const memo = new Map<string, boolean>();
  const go = (i: number, j: number): boolean => {
    const key = `${i},${j}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    let r: boolean;
    if (i === a.length && j === b.length) r = true;
    else if (a[i] === '**') r = go(i + 1, j) || (j < b.length && go(i, j + 1));
    else if (b[j] === '**') r = go(i, j + 1) || (i < a.length && go(i + 1, j));
    else if (i === a.length || j === b.length) r = false;
    else r = segsMayMeet(a[i]!, b[j]!) && go(i + 1, j + 1);
    memo.set(key, r);
    return r;
  };
  return go(0, 0);
}

/**
 * 두 glob이 같은 파일을 가리킬 수 있나 — 보수적: 확실히 겹치지 않을 때만 false.
 * `!` 패턴은 비교하지 않는다(false): 긍정 패턴끼리는 그대로 비교하므로 제외가 있어도 겹친다고 본다.
 * `!`만 있는 owns는 절대 겹치지 않는 셈이지만, 계획 Task에서는 owns-missing 규칙 때문에 그런 경우가 생기지 않는다
 * (validateTaskGraph — 쓰기 Task는 owns가 비면 안 되고, 제외만 있는 owns는 아무 파일도 쓸 수 없다)
 */
export function globsOverlap(a: string, b: string): boolean {
  if (a.trim().startsWith('!') || b.trim().startsWith('!')) return false;
  for (const x of expandBraces(a)) for (const y of expandBraces(b)) if (segsOverlap(patternSegs(x), patternSegs(y))) return true;
  return false;
}

/** 두 목록 사이에 겹치는 쌍 (`[a, b]`) */
export function overlappingGlobs(a: readonly string[], b: readonly string[]): [string, string][] {
  const out: [string, string][] = [];
  for (const x of a) for (const y of b) if (globsOverlap(x, y)) out.push([x, y]);
  return out;
}

/**
 * glob이 가리키는 대표 경로 하나 (라우팅: "이 영역은 어느 규칙에 드나"). `**`·`*`·`?`·`[..]` → `x`, `{a,b}` → a.
 * 예: `packages/api/src/**` → `packages/api/src/x`, `src/ui/*.tsx` → `src/ui/x.tsx`
 */
export function sampleOf(pattern: string): string {
  const p = expandBraces(norm(pattern.replace(/^!/, '')))[0] ?? '';
  return segments(p)
    .map((s) => (s === '**' ? 'x' : s.replace(/\[[^\]]*\]/g, 'x').replace(/[*?]+/g, 'x')))
    .join('/');
}

/** owns 게이트: 바뀐 파일 중 owns 밖인 것 (owns가 비면 검사하지 않음 → []) */
export function ownsOutside(owns: readonly string[], files: readonly string[]): string[] {
  if (!owns.length) return [];
  return files.filter((f) => !globsMatch(owns, f));
}
