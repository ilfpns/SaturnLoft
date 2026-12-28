import { koText, type Msg } from '@oma/shared';

export type OmaError = { error: string; errorMsg?: Msg; status: number };
/** 사람용 오류 (한국어 error + 메시지 코드) */
export const omaError = (status: number, m: Msg): OmaError => ({ error: koText(m), errorMsg: m, status });
/** 응답 본문 */
export const errBody = (r: { error: string; errorMsg?: Msg }): { error: string; errorMsg?: Msg } => (r.errorMsg ? { error: r.error, errorMsg: r.errorMsg } : { error: r.error });
export const isOmaError = (v: unknown): v is OmaError => typeof v === 'object' && v !== null && 'error' in v && 'status' in v;

/**
 * 실행한 명령이 0이 아닌 코드로 끝남. 서버의 GitRunner(server/src/git/exec.ts)가 던지고,
 * 런타임(worktree)이 instanceof로 구분하므로 같은 클래스를 여기 둔다.
 */
export class CommandFailed extends Error {
  constructor(
    message: string,
    readonly code: string | number | undefined,
    readonly stderr: string,
    readonly stdout = '',
  ) {
    super(message);
  }
}
