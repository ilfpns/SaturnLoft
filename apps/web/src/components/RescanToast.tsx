import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n/index.ts';
import { useMedia } from '../hooks.ts';
import { Presence } from './Presence.tsx';
import { Toast } from './ui.tsx';

/** 점이 바뀌는 간격 · 결과가 빨라도 점을 보여 주는 최소 시간 · 결과 알림이 머무는 시간 (brief-30 §8) */
export const SCAN_DOT_MS = 350;
export const SCAN_MIN_MS = 900;
export const SCAN_RESULT_MS = 1800;

type Phase = { s: 'running' } | { s: 'done'; n: number } | { s: 'failed'; error: string };

/** 결과 알림 문구 (같은 알림 자리에서 글자만 바뀐다) */
export function scanResultText(p: Exclude<Phase, { s: 'running' }>): string {
  if (p.s === 'failed') return t('cfx.rescanFailed', { error: p.error });
  return p.n > 0 ? t('scan.found', { n: p.n }) : t('scan.none');
}

/** "다시 찾는 중" + 350ms마다 . → .. → ... (점 자리는 폭 고정, 스크린리더에는 안 읽힘). reduced-motion이면 "..." 고정 */
function Dots() {
  const still = useMedia('(prefers-reduced-motion: reduce)');
  const [k, setK] = useState(1);
  useEffect(() => {
    if (still) return;
    const id = setInterval(() => setK((n) => (n % 3) + 1), SCAN_DOT_MS);
    return () => clearInterval(id);
  }, [still]);
  return (
    <span className="rescan-dots" aria-hidden="true">
      {'.'.repeat(still ? 3 : k)}
    </span>
  );
}

/**
 * "다시 찾기" 진행 알림 (brief-30 §8). scan()은 새로 찾은 항목 수를 돌려준다 (실패면 throw).
 * 찾는 동안 busy = true (버튼을 막는다, 두 번 눌러도 한 번만 찾는다).
 */
export function useRescan(scan: () => Promise<number>): { run: () => void; busy: boolean; toast: ReactNode } {
  const [phase, setPhase] = useState<Phase | null>(null);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      clearTimeout(timer.current);
    },
    [],
  );
  const run = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    clearTimeout(timer.current);
    setPhase({ s: 'running' });
    const started = Date.now();
    void (async () => {
      let next: Phase;
      try {
        next = { s: 'done', n: await scan() };
      } catch (e) {
        next = { s: 'failed', error: e instanceof Error ? e.message : String(e) };
      }
      const wait = SCAN_MIN_MS - (Date.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      busy.current = false;
      if (!alive.current) return;
      setPhase(next);
      timer.current = setTimeout(() => alive.current && setPhase(null), SCAN_RESULT_MS);
    })();
  }, [scan]);
  const toast = (
    <Presence value={phase}>
      {(p) => (
        <Toast kind={p.s === 'failed' ? 'err' : 'ok'} role="status" className="rescan-toast">
          {p.s === 'running' ? (
            <span>
              {t('scan.running')}
              <Dots />
            </span>
          ) : (
            <span>{scanResultText(p)}</span>
          )}
        </Toast>
      )}
    </Presence>
  );
  return { run, busy: phase?.s === 'running', toast };
}
