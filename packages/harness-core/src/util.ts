/** JSON 객체(배열 아님)인지. server/src/adapters/summary.ts의 isRecord와 같은 규칙 (코어는 서버를 import하지 않는다) */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
