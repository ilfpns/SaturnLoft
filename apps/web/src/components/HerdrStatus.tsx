import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { HerdrCheck } from '@oma/shared';
import { fetchHerdr } from '../api.ts';
import { CopyButton } from './CopyButton.tsx';
import { t } from '../i18n/index.ts';

export const HERDR_URL = 'https://herdr.dev';

/** Last herdr check, shared by the wizard, the graph banner and the task cards so they always agree (N-7) */
let lastCheck: HerdrCheck | undefined;
const listeners = new Set<() => void>();
function setLastCheck(c: HerdrCheck) {
  lastCheck = c;
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
/** The shared last check (undefined until someone checked) */
export function useLastHerdrCheck(): HerdrCheck | undefined {
  return useSyncExternalStore(subscribe, () => lastCheck, () => lastCheck);
}

/** Live herdr check: undefined while loading. A failed request counts as "not found" (nothing to dispatch with either way) */
export function useHerdrCheck(auto = true): { check: HerdrCheck | undefined; busy: boolean; recheck: () => Promise<HerdrCheck> } {
  const check = useLastHerdrCheck();
  const [busy, setBusy] = useState(false);
  const recheck = useCallback(async () => {
    setBusy(true);
    try {
      const c = await fetchHerdr().catch((): HerdrCheck => ({ installed: false, connected: false }));
      setLastCheck(c);
      return c;
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (auto) void recheck();
  }, [auto, recheck]);
  return { check, busy, recheck };
}

/**
 * One herdr state for every surface (N-7):
 * - running: this server was started with herdr (tasks go out)
 * - stopped: herdr is installed and wired, but its server isn't running / answering (qa-23 M2 — never "connected")
 * - restart: herdr is installed but this server started without it
 * - missing: herdr isn't installed (the only state with an Install button)
 * - unknown: not checked yet
 */
export type HerdrState = 'running' | 'stopped' | 'restart' | 'missing' | 'unknown';
export function herdrState(check: HerdrCheck | undefined): HerdrState {
  if (!check) return 'unknown';
  if (check.connected) return 'running';
  if (check.started && check.down) return 'stopped';
  return check.installed ? 'restart' : 'missing';
}

/**
 * Tasks header chip (qa-24 N4): the same source as the banners under it, so it never says "running" while a herdr
 * banner says tasks can't go out. `herdrMissing` = the runtime's own flag (HerdrBanner), else the live check (HerdrDownBanner)
 */
export type HarnessChip = 'running' | 'paused' | 'noHerdr';
export function harnessChip(paused: boolean, herdrMissing: boolean | undefined, check: HerdrCheck | undefined): HarnessChip {
  if (paused) return 'paused';
  if (herdrMissing || herdrState(check) === 'stopped') return 'noHerdr';
  return 'running';
}

/**
 * One install line to copy (onb-3 U3). Not set: there is no documented one-liner in this repo yet, and the app must not
 * guess a `curl | sh` URL — until the user/master decides it, the guide link is the way (open question in onb-3-result)
 */
export const HERDR_INSTALL_CMD: string | null = null;

/** The command that starts herdr (copy button) */
export const HERDR_START_CMD = 'herdr';

/** "Run herdr in a terminal" + copy, for the stopped state */
function HerdrStartHint() {
  return (
    <span className="herdr-start">
      <code>{HERDR_START_CMD}</code>
      <CopyButton text={HERDR_START_CMD} />
    </span>
  );
}

/** Task chip text for the 'herdr-missing' attention: "waiting for herdr" once it is installed */
export function herdrAttentionKey(check: HerdrCheck | undefined): 'ta.herdrMissing' | 'ta.herdrWaiting' {
  return check?.installed ? 'ta.herdrWaiting' : 'ta.herdrMissing';
}

function HerdrButtons({ busy, onRecheck, install = true, recheck = true }: { busy: boolean; onRecheck: () => void; install?: boolean; recheck?: boolean }) {
  return (
    <span className="herdr-actions">
      {install && (
        <a className="btn sm" href={HERDR_URL} target="_blank" rel="noopener noreferrer">
          {t('hd.install')} ↗
        </a>
      )}
      {recheck && (
        <button type="button" className="btn sm" onClick={onRecheck} disabled={busy}>
          {busy ? t('hd.checking') : t('hd.recheck')}
        </button>
      )}
    </span>
  );
}

/** Wizard step 0 requirement row: ✓ found / ! missing (icon + text change, not color alone).
 *  `inlineRecheck` false: the dialog footer has its own "Check again" primary button */
export function HerdrRequirement({ check, busy, onRecheck, inlineRecheck = true }: { check: HerdrCheck | undefined; busy: boolean; onRecheck: () => void; inlineRecheck?: boolean }) {
  if (!check)
    return (
      <div className="herdr-req" role="status">
        <span className="herdr-req-text muted">{t('hd.checking')}</span>
      </div>
    );
  const state = herdrState(check);
  if (state === 'stopped')
    return (
      <div className="herdr-req missing" role="status">
        <span className="herdr-req-text">
          <span className="herdr-icon" aria-hidden>
            !
          </span>
          {t('hx.herdrStopped')} <HerdrStartHint />
        </span>
        <HerdrButtons busy={busy} onRecheck={onRecheck} install={false} recheck={inlineRecheck} />
      </div>
    );
  return (
    <>
      <div className={`herdr-req ${check.installed ? 'ok' : 'missing'}`} role="status">
        <span className="herdr-req-text">
          <span className="herdr-icon" aria-hidden>
            {check.installed ? '✓' : '!'}
          </span>
          {check.installed ? t('hx.herdrFound') : t('hx.herdrMissing')}
        </span>
        {!check.installed && <HerdrButtons busy={busy} onRecheck={onRecheck} recheck={inlineRecheck} />}
      </div>
      {/* onb-3 U3: what to do, in order — SaturnLoft doesn't install herdr itself (master decision) */}
      {!check.installed && (
        <p className="note small herdr-steps">
          {t('hd.installSteps')}
          {HERDR_INSTALL_CMD && (
            <span className="herdr-start">
              <code>{HERDR_INSTALL_CMD}</code>
              <CopyButton text={HERDR_INSTALL_CMD} />
            </span>
          )}
        </p>
      )}
      {check.installed && !check.connected && <p className="note small">{t('hd.restart')}</p>}
      {check.connected && check.down === 'no-workspace' && <p className="note small">{t('hd.noWorkspace')}</p>}
    </>
  );
}

/** Banner body for one herdr state (pure, so it can be tested). `rechecked`: "Check again" ran and herdr is still missing */
export function HerdrBannerView({ check, busy, rechecked, onRecheck }: { check: HerdrCheck | undefined; busy: boolean; rechecked: boolean; onRecheck: () => void }) {
  const state = herdrState(check);
  // running: the runtime sends tasks; its herdrMissing flag clears with the next harness update
  if (state === 'running') return null;
  return (
    <div className={`herdr-banner herdr-${state}`} role="status">
      <span className="herdr-banner-icon" aria-hidden>
        ⏸
      </span>
      <span className="herdr-banner-text">
        {state === 'stopped' ? t('tg.herdrStopped') : state === 'restart' ? t('tg.herdrRestart') : state === 'missing' ? t('tg.herdrNotInstalled') : t('tg.herdrMissing')}
        {state === 'stopped' && <HerdrStartHint />}
        {(state === 'missing' || state === 'stopped') && rechecked && <span className="herdr-banner-sub">{t(state === 'stopped' ? 'hd.stillStopped' : 'hd.stillMissing')}</span>}
      </span>
      <HerdrButtons busy={busy} onRecheck={onRecheck} install={state === 'missing'} />
    </div>
  );
}

/** Task graph banner when the office harness has no herdr: amber waiting style, copy and buttons follow the live check */
export function HerdrBanner() {
  const { check, busy, recheck } = useHerdrCheck();
  const [rechecked, setRechecked] = useState(false);
  return <HerdrBannerView check={check} busy={busy} rechecked={rechecked} onRecheck={() => void recheck().then(() => setRechecked(true))} />;
}

/**
 * herdr installed and wired, but its server stopped (qa-23 M2): the harness looks fine otherwise, so watch the live check
 * every 15 s and show the stopped banner only then
 */
export function HerdrDownBanner() {
  const { check, busy, recheck } = useHerdrCheck();
  const [rechecked, setRechecked] = useState(false);
  useEffect(() => {
    const id = setInterval(() => void recheck(), 15_000);
    return () => clearInterval(id);
  }, [recheck]);
  if (herdrState(check) !== 'stopped') return null;
  return <HerdrBannerView check={check} busy={busy} rechecked={rechecked} onRecheck={() => void recheck().then(() => setRechecked(true))} />;
}
