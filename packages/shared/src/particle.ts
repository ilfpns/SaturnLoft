/**
 * 목적격 조사 을/를을 낱말 끝소리로 고른다 (brief-30 §33). branch 이름처럼 영어 · 숫자로 끝나는 말에도 쓴다.
 * - 한글: 받침이 있으면 을, 없으면 를
 * - 숫자: 한국어로 읽은 끝소리 (0 영 · 1 일 · 3 삼 · 6 육 · 7 칠 · 8 팔 → 을, 2 이 · 4 사 · 5 오 · 9 구 → 를)
 * - 영어: 흔한 읽기. 끝이 m · n · l · ng 소리면 을 (main을, feat/login을), 그 밖에는 를 (feat/coupons를, server를).
 *   대문자 약어는 글자 이름으로 읽는다 (L 엘 · M 엠 · N 엔 · R 알 → 을, 나머지 → 를)
 * - 끝의 기호(`/`, `)`, `.` …)는 건너뛰고, 읽을 글자가 없으면 를
 */
export function objParticle(word: string): '을' | '를' {
  const chars = Array.from(word.trim());
  let i = chars.length - 1;
  while (i >= 0 && !/[\p{L}\p{N}]/u.test(chars[i]!)) i--;
  if (i < 0) return '를';
  const c = chars[i]!;
  const code = c.codePointAt(0)!;
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? '을' : '를';
  if (/[0-9]/.test(c)) return '013678'.includes(c) ? '을' : '를';
  if (/[A-Za-z]/.test(c)) {
    const prev = i > 0 ? chars[i - 1]! : '';
    // 대문자 약어 (API, SDK, HTML): 글자 이름으로
    if (/[A-Z]/.test(c) && (prev === '' || /[A-Z]/.test(prev))) return 'LMNR'.includes(c) ? '을' : '를';
    const low = c.toLowerCase();
    if (low === 'm' || low === 'n' || low === 'l') return '을';
    if (low === 'g' && prev.toLowerCase() === 'n') return '을';
    return '를';
  }
  return '를';
}

/** 낱말 + 을/를 */
export function withObj(word: string): string {
  return `${word}${objParticle(word)}`;
}
