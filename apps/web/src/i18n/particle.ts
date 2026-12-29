/**
 * Korean object particle 을 / 를 after any word (brief-30 §33 addendum): Hangul by its final consonant (batchim),
 * digits by their Korean reading, Latin letters by common pronunciation (a final m / n / l or "ng" sounds like a
 * batchim → 을; other endings → 를). Trailing punctuation is skipped ("feat/coupons)" → s → 를).
 */
const DIGIT_BATCHIM = [true, true, false, true, false, false, true, true, true, false]; // 영 일 이 삼 사 오 육 칠 팔 구

export function hasBatchim(word: string): boolean {
  const w = word.replace(/[^\p{L}\p{N}]+$/u, '');
  const last = w.at(-1);
  if (!last) return false;
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
  if (last >= '0' && last <= '9') return DIGIT_BATCHIM[Number(last)]!;
  const lower = w.toLowerCase();
  if (/ng$/.test(lower)) return true;
  return /[mnl]$/.test(lower);
}

/** 을 after a batchim sound, 를 otherwise ("feat/coupons" → 를, "main" → 을, "v2" → 를) */
export function objParticle(word: string): string {
  return hasBatchim(word) ? '\uC744' : '\uB97C';
}
