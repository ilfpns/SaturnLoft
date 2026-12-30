import { useCallback, useEffect, useRef, useState } from 'react';
import type { HarnessRuntimeState, HarnessTakeoverStatus } from '@oma/shared';
import { acceptTakeover, cancelTakeover, fetchTakeover, rejectTakeover, requestTakeover } from '../api.ts';
import { useStore } from '../store.ts';
import { useNow } from '../hooks.ts';
import { msgText, t } from '../i18n/index.ts';
import { ago, bannerState, secondsLeft } from './takeoverModel.ts';

/**
 * Harness takeover (dev-73, plan-11 D77 §9). Two parts:
 * - TakeoverBanner: the Tasks lock banner (replaces tg.lockedBanner) — who holds it · last signal · [Take over here] [Leave it],
 *   then the request's progress / declined / no answer / [Take over anyway] (stale only)
 * - TakeoverNotice: app-wide, for the holder ("<host> wants to take over — handing over in 10 s [Reject]") and the
 *   requester's "Taken over" toast. pid stays in the tooltip only.
 */

/** GET /harness/takeover every 2 s while `on` (the holder's last signal changes every 5 s) */
export function useTakeoverStatus(officeId: string | undefined, on: boolean): [HarnessTakeoverStatus | undefined, () => void] {
  const [status, setStatus] = useState<HarnessTakeoverStatus>();
  const [seq, setSeq] = useState(0);
  useEffect(() => {
    setStatus(undefined);
    if (!officeId || !on) return;
    let alive = true;
    const load = () =>
      fetchTakeover(officeId).then(
        (s) => alive && setStatus(s),
        () => undefined,
      );
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [officeId, on, seq]);
  return [status, useCallback(() => setSeq((n) => n + 1), [])];
}

/** where the holder runs: "this Mac · port 4427" on the same machine (qa-27 U4), else its host name */
export function holderWhere(held: HarnessTakeoverStatus['heldBy'] | undefined, lockedBy: HarnessRuntimeState['lockedBy']): string {
  const port = held?.port ?? lockedBy?.port;
  if (held?.sameMachine && port) return t(/Mac/i.test(globalThis.navigator?.userAgent ?? '') ? 'tk.thisMac' : 'tk.thisComputer', { port });
  return held?.host ?? lockedBy?.host ?? '?';
}

/**
 * qa-27 U4/B3: on Universe and Dashboard a project another SaturnLoft holds says so (it used to look empty and "all clear"),
 * with [Take over here] (dev-73) and, on this machine, a link to that server's screen
 */
export function ProjectHeldBanner({ officeId, project, className = '' }: { officeId: string; project?: string | undefined; className?: string }) {
  const runtime = useStore((s) => s.runtimes[officeId]);
  const locked = runtime?.state === 'locked';
  const [status, reload] = useTakeoverStatus(officeId, locked);
  const [busy, setBusy] = useState(false);
  if (!locked || !runtime) return null;
  const out = runtime.takeover?.outgoing;
  const where = holderWhere(status?.heldBy, runtime.lockedBy);
  const port = status?.heldBy?.sameMachine ? (status.heldBy.port ?? runtime.lockedBy?.port) : undefined;
  const waiting = out && (out.phase === 'waiting' || out.phase === 'handing-over');
  return (
    <div className={`rt-warn held-banner ${className}`.trim()} role="status" title={runtime.lockedBy ? t('tk.detail', { pid: runtime.lockedBy.pid, host: runtime.lockedBy.host }) : undefined}>
      <p className="tk-text">
        <b>{project ? t('tk.projectHeldIn', { where, project }) : t('tk.projectHeld', { where })}</b> <span className="tk-sub">{waiting ? t('tk.waiting') : t('tk.projectHeldSub')}</span>
      </p>
      <div className="tk-actions">
        {port && (
          <a className="btn sm ghost" href={`http://127.0.0.1:${port}/`} target="_blank" rel="noopener noreferrer">
            {t('tk.openThere')} ↗
          </a>
        )}
        {!waiting && (
          <button
            type="button"
            className="btn sm primary"
            disabled={busy || !!status?.heldBy?.oldVersion}
            title={t('tk.takeTip')}
            onClick={() => {
              setBusy(true);
              void takeOver(officeId).finally(() => {
                setBusy(false);
                reload();
              });
            }}
          >
            {t('tk.take')}
          </button>
        )}
      </div>
    </div>
  );
}

/** [Take over here] (also the lock chip): errors go to the app toast */
export async function takeOver(officeId: string, force = false): Promise<boolean> {
  try {
    await requestTakeover(officeId, force);
    return true;
  } catch (e) {
    useStore.getState().notify((e as Error).message);
    return false;
  }
}

export function TakeoverBanner({ officeId, runtime }: { officeId: string; runtime: HarnessRuntimeState }) {
  const [status, reload] = useTakeoverStatus(officeId, true);
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(false);
  // [강제로 이어받기] asks first (sec-29 S29-2 a): the holder never answered, but its pid may still look alive
  const [confirmForce, setConfirmForce] = useState(false);
  const state = bannerState(runtime, status);
  const held = status?.heldBy;
  const host = state === 'moved' ? (runtime.takeover?.moved?.host ?? '?') : holderWhere(held, runtime.lockedBy);
  const pid = held?.pid ?? runtime.lockedBy?.pid;
  const out = runtime.takeover?.outgoing ?? status?.takeover?.outgoing;
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      reload();
    }
  };
  const take = (force = false) => act(() => takeOver(officeId, force));
  const cancel = () =>
    act(() =>
      cancelTakeover(officeId).catch((e: Error) => {
        useStore.getState().notify(e.message);
      }),
    );
  if (state === 'none') return null;
  const tip = pid !== undefined ? t('tk.detail', { pid, host }) : undefined;
  const beat = held?.lastBeatMs !== undefined ? ago(held.lastBeatMs) : undefined;
  const takeBtn = (label = t('tk.take')) => (
    <button type="button" className="btn sm primary" disabled={busy} title={t('tk.takeTip')} onClick={() => void take()}>
      {label}
    </button>
  );
  let body: React.ReactNode;
  let actions: React.ReactNode = null;
  switch (state) {
    case 'moved':
      body = (
        <>
          <b>{t('tk.movedTitle')}</b> {t('tk.movedBody', { host })}
        </>
      );
      actions = takeBtn();
      break;
    case 'waiting':
      body = out?.awaitingConfirm ? t('tk.awaitingConfirm') : t('tk.waiting');
      actions = (
        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void cancel()}>
          {t('tk.keep')}
        </button>
      );
      break;
    case 'handing':
      body = out?.handAt && out.handAt > now ? t('tk.handing', { n: secondsLeft(out.handAt, now) }) : t('tk.handingNow');
      break;
    case 'rejected':
    case 'failed':
      body = t(state === 'rejected' ? 'tk.rejected' : 'tk.failed');
      actions = takeBtn(t('tk.retry'));
      break;
    case 'no-answer':
      body = (
        <>
          <b>{t('tk.noAnswer')}</b> {t('tk.noAnswerHint')}
        </>
      );
      actions = (
        <>
          {takeBtn(t('tk.retry'))}
          {(out?.canForce || held?.stale) && (
            <button type="button" className="btn sm" disabled={busy} onClick={() => (held?.stale ? void take(true) : setConfirmForce(true))}>
              {t('tk.force')}
            </button>
          )}
        </>
      );
      break;
    case 'busy':
      body = msgText({ code: 'takeover.busy', params: { host: out?.host ?? '?' } });
      actions = takeBtn(t('tk.retry'));
      break;
    case 'stale':
      body = (
        <>
          <b>{t('tk.heldTitle', { host })}</b> {t('tk.stale')}
        </>
      );
      actions = (
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void take(true)}>
          {t('tk.force')}
        </button>
      );
      break;
    case 'old':
      body = (
        <>
          <b>{t('tk.heldTitle', { host })}</b> {t('tk.oldVersion')}
        </>
      );
      break;
    default:
      body = (
        <>
          <b>{t('tk.heldTitle', { host })}</b>
          {beat && <span className="tk-beat"> · {t('tk.lastBeat', { ago: t(beat.key, { n: beat.n }) })}</span>}
        </>
      );
      actions = kept ? null : (
        <>
          {takeBtn()}
          <button type="button" className="btn sm ghost" onClick={() => setKept(true)}>
            {t('tk.keep')}
          </button>
        </>
      );
  }
  if (confirmForce && state === 'no-answer')
    return (
      <div className="rt-warn takeover-banner" role="alertdialog" aria-label={t('tk.forceConfirm')}>
        <p className="tk-text">
          <b>{t('tk.forceConfirm')}</b> {t('tk.forceConfirmNote')}
        </p>
        <div className="tk-actions">
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => void take(true).then(() => setConfirmForce(false))}>
            {t('tk.forceYes')}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setConfirmForce(false)}>
            {t('tk.cancel')}
          </button>
        </div>
      </div>
    );
  return (
    <div className="rt-warn takeover-banner" role="status" title={tip}>
      <p className="tk-text">
        {body}
        {held && !held.sameMachine && state !== 'moved' && <span className="tk-note">{t('tk.otherMachine')}</span>}
      </p>
      {actions && <div className="tk-actions">{actions}</div>}
    </div>
  );
}

/** app-wide: the holder's [Reject] window and the requester's "Taken over" toast */
export function TakeoverNotice() {
  const runtimes = useStore((s) => s.runtimes);
  const agents = useStore((s) => s.agents);
  const now = useNow(1000);
  const seen = useRef(new Set<string>());
  const [hidden, setHidden] = useState<string[]>([]);
  // "Taken over" (requester) and "took it back" (holder, incomplete) — once each
  useEffect(() => {
    for (const r of Object.values(runtimes)) {
      const out = r.takeover?.outgoing;
      if (out?.phase === 'done' && r.state !== 'locked') {
        const key = `done:${r.officeId}:${out.since}`;
        if (!seen.current.has(key)) {
          seen.current.add(key);
          useStore.getState().notify(t('tk.done'));
        }
      }
      const inc = r.takeover?.incomplete;
      if (inc) {
        const key = `incomplete:${r.officeId}:${inc.at}`;
        if (!seen.current.has(key)) {
          seen.current.add(key);
          useStore.getState().notify(t('tk.incomplete'));
        }
      }
    }
  }, [runtimes]);
  const incoming = Object.values(runtimes).filter((r) => r.takeover?.incoming && !hidden.includes(`${r.officeId}:${r.takeover.incoming.handAt}`));
  if (!incoming.length) return null;
  const nameOf = (id: string) => Object.values(agents).find((a) => a.office?.id === id)?.office?.name;
  return (
    <div className="takeover-notice-stack">
      {incoming.map((r) => (
        <IncomingNotice
          key={r.officeId}
          name={nameOf(r.officeId)}
          inc={r.takeover!.incoming!}
          now={now}
          onAccept={() => void acceptTakeover(r.officeId).catch((e: Error) => useStore.getState().notify(e.message))}
          onReject={() =>
            void rejectTakeover(r.officeId).then(
              () => setHidden((h) => [...h, `${r.officeId}:${r.takeover!.incoming!.handAt}`]),
              (e: Error) => useStore.getState().notify(t('tk.rejectFailed', { error: e.message })),
            )
          }
        />
      ))}
    </div>
  );
}

/** one holder-side card: countdown + [Reject], or (after an incomplete takeover, sec-29 S29-2 c) [Hand over] + [Reject] */
export function IncomingNotice({ name, inc, now, onAccept, onReject }: { name?: string | undefined; inc: NonNullable<NonNullable<HarnessRuntimeState['takeover']>['incoming']>; now: number; onAccept: () => void; onReject: () => void }) {
  return (
    <div className="takeover-notice" role="alert">
      {name && <b className="tk-project">{name}</b>}
      <p>
        {inc.handingOver
          ? t('tk.incomingNow', { host: inc.host })
          : inc.needsConfirm
            ? t('tk.incomingConfirm', { host: inc.host })
            : inc.handAt <= now
              ? t('tk.incomingNow', { host: inc.host })
              : t('tk.incoming', { host: inc.host, n: secondsLeft(inc.handAt, now) })}
      </p>
      {inc.needsConfirm && !inc.handingOver && (
        <button type="button" className="btn sm primary" onClick={onAccept}>
          {t('tk.accept')}
        </button>
      )}
      {!inc.handingOver && (inc.needsConfirm || inc.handAt > now) && (
        <button type="button" className="btn sm" onClick={onReject}>
          {t('tk.reject')}
        </button>
      )}
    </div>
  );
}
