/**
 * 목적격 조사 을/를을 낱말 끝소리로 고른다 (brief-30 §33). branch 이름처럼 영어 · 숫자로 끝나는 말에도 쓴다.
 * - 한글: 받침이 있으면 을, 없으면 를
 * - 숫자: 한국어로 읽은 끝소리 (0 영 · 1 일 · 3 삼 · 6 육 · 7 칠 · 8 팔 → 을, 2 이 · 4 사 · 5 오 · 9 구 → 를)
 * - 영어: 흔한 읽기. 끝이 m · n · l · ng 소리면 을 (main을, feat/login을), 그 밖에는 를 (feat/coupons를, server를).
 *   대문자 약어는 글자 이름으로 읽는다 (L 엘 · M 엠 · N 엔 · R 알 → 을, 나머지 → 를)
 * - 끝의 기호(`/`, `)`, `.` …)는 건너뛰고, 읽을 글자가 없으면 를
 */
/** How a word ends when read aloud in Korean: no final consonant · ㄹ · another final consonant (same rules as above) */
export type FinalSound = 'none' | 'rieul' | 'other';

export function finalSound(word: string): FinalSound {
  const chars = Array.from(word.trim());
  let i = chars.length - 1;
  while (i >= 0 && !/[\p{L}\p{N}]/u.test(chars[i]!)) i--;
  if (i < 0) return 'none';
  const c = chars[i]!;
  const code = c.codePointAt(0)!;
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28;
    return jong === 0 ? 'none' : jong === 8 ? 'rieul' : 'other';
  }
  // 0 영 · 1 일 · 3 삼 · 6 육 · 7 칠 · 8 팔 have a final consonant (1 · 7 · 8 = ㄹ); 2 이 · 4 사 · 5 오 · 9 구 don't
  if (/[0-9]/.test(c)) return '178'.includes(c) ? 'rieul' : '036'.includes(c) ? 'other' : 'none';
  if (/[A-Za-z]/.test(c)) {
    const prev = i > 0 ? chars[i - 1]! : '';
    // 대문자 약어 (API, SDK, HTML): 글자 이름으로 — L 엘 (ㄹ) · M 엠 · N 엔 · R 알 (ㄹ)
    if (/[A-Z]/.test(c) && (prev === '' || /[A-Z]/.test(prev))) return 'LR'.includes(c) ? 'rieul' : 'MN'.includes(c) ? 'other' : 'none';
    const low = c.toLowerCase();
    if (low === 'l') return 'rieul';
    if (low === 'm' || low === 'n') return 'other';
    if (low === 'g' && prev.toLowerCase() === 'n') return 'other';
    return 'none';
  }
  return 'none';
}

export function objParticle(word: string): '을' | '를' {
  return finalSound(word) === 'none' ? '를' : '을';
}

/** 낱말 + 을/를 */
export function withObj(word: string): string {
  return `${word}${objParticle(word)}`;
}

/**
 * Template particle kinds (`{name:subj}` …): the particle is picked from the value, so no "이(가)" ever shows
 * obj 을/를 · subj 이/가 · top 은/는 · with 과/와 · dir (으)로 (ㄹ or no final consonant → 로)
 */
export type ParticleKind = 'obj' | 'subj' | 'top' | 'with' | 'dir';
const PAIRS: Record<Exclude<ParticleKind, 'dir'>, readonly [withFinal: string, without: string]> = {
  obj: ['을', '를'],
  subj: ['이', '가'],
  top: ['은', '는'],
  with: ['과', '와'],
};

export function particle(word: string, kind: ParticleKind): string {
  const f = finalSound(word);
  if (kind === 'dir') return f === 'other' ? '으로' : '로';
  return PAIRS[kind][f === 'none' ? 1 : 0];
}

/** 낱말 + 조사 */
export function withParticle(word: string, kind: ParticleKind): string {
  return `${word}${particle(word, kind)}`;
}
