import type { AutoStartAgent, AutoStartStatus, Task } from '@oma/shared';

/** 빠진 역할 자동 시작 (D49) — 화면 판단만 (그리기는 AutoStart.tsx) */

const IN_PROGRESS: ReadonlySet<AutoStartAgent['state']> = new Set(['starting', 'trust-pending', 'handshake']);

/** 띄우는 중·신뢰 대기·연결 확인 중인 담당 */
export const inProgress = (s: AutoStartStatus | null | undefined): AutoStartAgent[] => (s?.agents ?? []).filter((a) => IN_PROGRESS.has(a.state));

/** 담당이 없어서 기다리는 Task가 있다 (자동 시작 상태를 다시 읽을 때) */
export const waitsForAgent = (tasks: readonly Task[]): boolean => tasks.some((t) => t.status === 'queued' && (t.attention === 'no-agent-for-role' || t.reasonMsg?.code.startsWith('auto.')));

/** 확인 창을 권할까: herdr 있음(켜져 있음), 아직 동의 안 함, 대기 Task가 필요로 하는 역할이 herdr에 없음, 띄우는 중 아님 */
export const shouldOffer = (s: AutoStartStatus | null | undefined): boolean =>
  !!s && s.herdr && !s.herdrDown && !s.enabled && s.needed.length > 0 && inProgress(s).length === 0 && !s.starting && !s.needed.every((r) => s.agents.some((a) => a.role === r && a.state === 'failed')); // a failed row has its own Retry

/** 막 연결된 담당은 잠깐 보여 준다 */
export const RECENT_CONNECTED_MS = 60_000;

/** 띠에 보여 줄 담당 (진행 중 + 실패(다시 시도할 때까지 — qa-23 N2) + 최근 연결) */
export const barAgents = (s: AutoStartStatus | null | undefined, now: number): AutoStartAgent[] =>
  (s?.agents ?? []).filter((a) => IN_PROGRESS.has(a.state) || a.state === 'failed' || (a.state === 'connected' && now - a.at < RECENT_CONNECTED_MS));

const param = (t: Task, k: string): string | undefined => {
  const v = t.reasonMsg?.params?.[k];
  return typeof v === 'string' ? v : undefined;
};

/** "pane 열기" 대상: 폴더 신뢰 대기(자동 시작) 또는 담당이 승인·질문 대기 (D16) */
export function focusTarget(t: Task): string | undefined {
  if (t.reasonMsg?.code === 'auto.trustWait' || t.reasonMsg?.code === 'auto.confirmWait' || t.reasonMsg?.code === 'auto.needsTerminal' || t.reasonMsg?.code === 'auto.checkingScreen') return param(t, 'agent');
  if (t.attention === 'agent-blocked' || t.attention === 'approval-waiting') return t.assigneeName ?? param(t, 'name');
  return undefined;
}

/** 이 탭(세션)에서 오피스마다 확인 창을 한 번만 저절로 연다 */
const OFFERED_KEY = 'oma.autostart.offered';

export function offeredOnce(officeId: string, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.sessionStorage): boolean {
  try {
    const list = JSON.parse(storage?.getItem(OFFERED_KEY) ?? '[]') as unknown;
    const ids = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    if (ids.includes(officeId)) return true;
    storage?.setItem(OFFERED_KEY, JSON.stringify([...ids, officeId].slice(-50)));
    return false;
  } catch {
    return false;
  }
}
