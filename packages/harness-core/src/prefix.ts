import { resolve, sep } from 'node:path';
import { koText, PREFIX_MAX, type PrefixCheck } from '@oma/shared';
import { prefixError } from './config.ts';

const RR_INITIAL = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const RR_MEDIAL = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const RR_FINAL = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'p', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

/** Hangul syllables → Revised Romanization (letter by letter, no sound changes): 기획서 → gihoekseo (onb-3 U9) */
export function romanizeHangul(text: string): string {
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0)! - 0xac00;
    if (c < 0 || c > 11171) {
      out += ch;
      continue;
    }
    out += RR_INITIAL[Math.floor(c / 588)]! + RR_MEDIAL[Math.floor((c % 588) / 28)]! + RR_FINAL[c % 28]!;
  }
  return out;
}

/** 저장소 이름 → 접두사 제안 (소문자, [a-z0-9-], 12자 이하). 한글 폴더 이름은 로마자로 (기획서 → gihoekseo) */
export function suggestPrefix(repoName: string): string {
  const s = romanizeHangul(repoName)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, PREFIX_MAX)
    .replace(/-+$/, '');
  return s || 'oma';
}

/** herdr pane 중 필요한 것 */
export interface NamedPane {
  name?: string | undefined;
  cwd?: string | undefined;
}

export interface PrefixWorld {
  /** 이 오피스 저장소 최상위 */
  root: string;
  /** 지금 살아 있는 herdr pane들 */
  panes: readonly NamedPane[];
  /** 다른 오피스의 `.oma/config.json` 접두사 */
  others: readonly { prefix: string; root: string }[];
}

/** pane의 폴더가 이 저장소(또는 이 저장소의 하네스 worktree `<root>.oma-wt/`) 안인가 */
export function sameRepo(cwd: string | undefined, root: string): boolean {
  if (!cwd) return false;
  const c = resolve(cwd);
  const r = resolve(root);
  return c === r || c.startsWith(r + sep) || c.startsWith(`${r}.oma-wt${sep}`);
}

const usesPrefix = (name: string | undefined, prefix: string) => !!name && (name === prefix || name.startsWith(`${prefix}-`));

/** 이미 다른 곳이 쓰고 있으면 그 설명, 아니면 undefined */
export function prefixTakenBy(prefix: string, w: PrefixWorld): string | undefined {
  // cwd를 모르는 pane은 다른 저장소로 본다 (안전한 쪽)
  const pane = w.panes.find((p) => usesPrefix(p.name, prefix) && !sameRepo(p.cwd, w.root));
  if (pane) return `herdr ${pane.name}${pane.cwd ? ` (${pane.cwd})` : ''}`;
  const office = w.others.find((o) => o.prefix === prefix && resolve(o.root) !== resolve(w.root));
  if (office) return `오피스 ${office.root}`;
  return undefined;
}

/** 형식 + 중복 검사. 쓸 수 없으면 `<접두사>2`, `<접두사>3` … 중 빈 것을 제안 */
export function checkPrefix(prefix: string, w: PrefixWorld): PrefixCheck {
  const error = prefixError(prefix);
  const base = error ? suggestPrefix(prefix) : prefix;
  const takenBy = error ? undefined : prefixTakenBy(prefix, w);
  let suggestion = base;
  if (error || takenBy || prefixTakenBy(base, w)) {
    for (let n = error && !prefixTakenBy(base, w) ? 1 : 2; n < 1000; n++) {
      const tail = n === 1 ? '' : String(n);
      const cand = `${base.slice(0, PREFIX_MAX - tail.length).replace(/-+$/, '')}${tail}`;
      if (!prefixTakenBy(cand, w)) {
        suggestion = cand;
        break;
      }
    }
  }
  const out: PrefixCheck = { ok: !error && !takenBy, suggestion };
  if (error) {
    out.error = koText(error);
    out.errorMsg = error;
  }
  if (takenBy) out.takenBy = takenBy;
  return out;
}
