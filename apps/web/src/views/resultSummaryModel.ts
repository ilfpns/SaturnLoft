import { RESULT_SUMMARY_FIELDS } from '@oma/shared';
import type { Tone } from '../components/ui.tsx';

/** 2층 결과 요약의 필드 (D45). 키는 영어 그대로, 값은 사용자 언어 (dev-70) */
export type SummaryField = (typeof RESULT_SUMMARY_FIELDS)[number];

export interface SummaryRow {
  key: SummaryField;
  value: string;
}

const KEY_RE = new RegExp(`^\\s*(?:[-*+]\\s+)?(?:\\*\\*|__)?(${RESULT_SUMMARY_FIELDS.map((f) => f.replace('-', '[-_ ]')).join('|')})(?:\\*\\*|__)?\\s*:(?:\\*\\*|__)?\\s*(.*)$`, 'i');
const normKey = (k: string) => k.toLowerCase().replace(/[_ ]/, '-') as SummaryField;

/**
 * 요약 글 → 필드 목록. 아는 키가 2개 이상이고, 첫 키 앞에는 제목(#)·빈 줄만 있어야 한다.
 * 키 없는 줄은 앞 필드 값에 이어 붙인다. 형식이 아니면 null (화면은 예전 글 보기)
 */
export function parseSummary(text: string): SummaryRow[] | null {
  const rows: SummaryRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = KEY_RE.exec(line);
    if (m) {
      rows.push({ key: normKey(m[1]!), value: m[2]!.trim() });
      continue;
    }
    if (!line.trim()) continue;
    const last = rows[rows.length - 1];
    if (!last) {
      if (/^\s*#/.test(line)) continue;
      return null;
    }
    last.value = last.value ? `${last.value}\n${line.trim()}` : line.trim();
  }
  return new Set(rows.map((r) => r.key)).size >= 2 ? rows : null;
}

export type SummaryStatus = 'done' | 'failed' | 'partial' | 'blocked';

// 한국어 값: 완료·성공·통과 / 실패·오류 / 부분·일부 / 막힘·차단 (소스에는 \u 이스케이프로 — i18n 테스트)
const STATUS_WORDS: [SummaryStatus, RegExp][] = [
  ['done', /^(done|complete[d]?|implemented|fixed|finished|resolved|success(ful)?|ok|pass(ed)?|\uC644\uB8CC|\uC131\uACF5|\uD1B5\uACFC)/i],
  ['failed', /^(fail(ed|ing)?|error|\uC2E4\uD328|\uC624\uB958)/i],
  ['partial', /^(partial(ly)?|incomplete|\uBD80\uBD84|\uC77C\uBD80)/i],
  ['blocked', /^(blocked|\uB9C9\uD798|\uCC28\uB2E8)/i],
];

/** status 값 → 칩 단어(영어, brief-30 §7) + 나머지 설명. 모르는 값이면 status 없음 (값을 글로만 보여 준다) */
export function statusOf(value: string): { status?: SummaryStatus; rest: string } {
  const v = value.trim().replace(/^[`*_]+/, '');
  for (const [status, re] of STATUS_WORDS) {
    const m = re.exec(v);
    if (!m) continue;
    const after = v.slice(m[0].length);
    // 단어 중간에서 끊긴 것(예: "donewith")은 아님. 한국어는 이어진 말("완료했어요")이면 값 전체를 설명으로 둔다
    if (after && /^[\p{L}\p{N}]/u.test(after)) {
      if (!/^[\uAC00-\uD7A3]/.test(m[0])) continue;
      return { status, rest: v };
    }
    return { status, rest: after.replace(/^[`*_]+/, '').replace(/^\s*[-—–:,.·]+\s*/, '').trim() };
  }
  return { rest: value.trim() };
}

export const STATUS_TONE: Record<SummaryStatus, Tone> = { done: 'done', failed: 'err', partial: 'wait', blocked: 'wait' };

/** "none", "없음", "없어요", "해당 없음", "-" 같은 빈 값 */
export const isNone = (v: string) => /^\s*(none|n\/a|na|nothing|no|-|—|\uC5C6\uC74C|\uC5C6\uC5B4\uC694|\uC5C6\uC2B5\uB2C8\uB2E4|\uD574\uB2F9 \uC5C6\uC74C)\s*\.?\s*$/i.test(v);

/** detail 값에서 자세히 파일 경로 (`.oma/tasks/…-detail.md` 등). 없으면 undefined */
export function detailPathIn(value: string): string | undefined {
  if (isNone(value)) return undefined;
  const m = /`?([^\s`]*-detail\.md)`?/.exec(value);
  return m?.[1];
}

/** 경로·명령처럼 보이는 조각 → mono로 그린다. `코드`와 경로 비슷한 토큰을 가른다 */
export type ValuePart = { text: string; mono: boolean };

const PATHISH = /^(?:[\w.@~-]*\/[\w./@~-]+|[\w-]+\.(?:ts|tsx|js|mjs|cjs|json|md|css|html|yml|yaml|toml|sh|py|rs|go)|--?[\w-]+)[,.;:]?$/;

export function valueParts(value: string): ValuePart[] {
  const out: ValuePart[] = [];
  const push = (text: string, mono: boolean) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.mono === mono && !mono) last.text += text;
    else out.push({ text, mono });
  };
  const segs = value.split(/(`[^`]+`)/);
  for (const seg of segs) {
    if (/^`[^`]+`$/.test(seg)) {
      push(seg.slice(1, -1), true);
      continue;
    }
    for (const tok of seg.split(/(\s+)/)) {
      if (PATHISH.test(tok)) {
        const m = /^(.*?)([,.;:]?)$/.exec(tok)!;
        push(m[1]!, true);
        push(m[2]!, false);
      } else push(tok, false);
    }
  }
  return out;
}
