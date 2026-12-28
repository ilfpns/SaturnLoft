import { useEffect, useState, type ReactNode } from 'react';
import { useStore, type View } from '../store.ts';
import { useDisconnected } from '../hooks.ts';
import { getLang, selfName, setLang, t, useLang } from '../i18n/index.ts';
import { useEscLayer } from '../escape.ts';
import { Icon, RailLogo, type IconName } from '../components/shell/icons.tsx';
import { reconnectNow } from '../ws.ts';
import { isIos, remoteTransport, useRemoteSession } from './mode.ts';

/**
 * Phone chrome in remote mode (brief-21 §3-1, slice-1 notes §3): the VIEW ONLY chip, the ≤599 bottom tab bar,
 * the "can't reach your laptop" strip, the full-screen "pair again" screen and the add-to-home hint.
 */

/** `VIEW ONLY · LAN` + eye glyph (head, every width) */
export function RemoteChip() {
  useLang();
  const net = remoteTransport() === 'tailscale' ? t('rm.tailscale') : t('rm.lan');
  return (
    <span className="rm-chip-view mono" title={t('rm.viewOnlyTitle')}>
      <Icon name="eye" size={14} />
      <span>
        {t('rm.viewOnly')} · {net}
      </span>
    </span>
  );
}

// ─── ≤599 bottom tabs ────────────────────────────────────────

/** Slice 1 shows the view tabs only — Assign and Terminal (control) come with slice 2 and stay hidden */
const TABS: { view: View; icon: IconName; label: () => string }[] = [
  { view: 'home', icon: 'home', label: () => t('rm.home') },
  { view: 'office', icon: 'office', label: () => t('tab.office') },
  { view: 'dashboard', icon: 'dashboard', label: () => t('tab.dashboard') },
];

export function RemoteTabs({ onAddHome }: { onAddHome: () => void }) {
  const view = useStore((s) => s.view);
  const officeId = useStore((s) => s.officeId);
  const [more, setMore] = useState(false);
  useLang();
  useEscLayer(() => setMore(false), { active: more });
  const go = (v: View) => {
    setMore(false);
    const s = useStore.getState();
    if (v === 'office' && officeId) s.enterOffice(officeId);
    else s.setView(v);
  };
  return (
    <>
      {more && <div className="drawer-backdrop rm-more-back" onClick={() => setMore(false)} aria-hidden />}
      {more && (
        <div className="rm-more glass-rim" role="menu" aria-label={t('shell.more')}>
          <button type="button" role="menuitem" className="rm-more-item" onClick={() => go('lobby')}>
            <Icon name="lobby" />
            {t('tab.lobby')}
          </button>
          <button
            type="button"
            role="menuitem"
            className="rm-more-item"
            onClick={() => {
              setMore(false);
              onAddHome();
            }}
          >
            <Icon name="plus" />
            {t('rm.addHome')}
          </button>
          <button type="button" role="menuitem" className="rm-more-item" lang={getLang() === 'ko' ? 'en' : 'ko'} onClick={() => setLang(getLang() === 'ko' ? 'en' : 'ko')}>
            <Icon name="globe" />
            {selfName(getLang() === 'ko' ? 'en' : 'ko')}
          </button>
        </div>
      )}
      <nav className="rm-tabs" aria-label={t('shell.nav')}>
        {TABS.map((tab) => {
          const on = view === tab.view;
          return (
            <button key={tab.view} type="button" className={`rm-tab ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => go(tab.view)}>
              <Icon name={tab.icon} size={20} />
              <span>{tab.label()}</span>
            </button>
          );
        })}
        <button type="button" className={`rm-tab ${more ? 'on' : ''}`} aria-expanded={more} aria-haspopup="menu" onClick={() => setMore((m) => !m)}>
          <Icon name="more" size={20} />
          <span>{t('shell.more')}</span>
        </button>
      </nav>
    </>
  );
}

// ─── laptop unreachable (⑬) ──────────────────────────────────

const hhmm = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

export function RemoteUnreachable() {
  const syncedAt = useRemoteSession((s) => s.syncedAt);
  useLang();
  return (
    <div className="rm-unreach" role="alert">
      <span className="rm-unreach-glyph" aria-hidden>
        !
      </span>
      <span className="ez-grow">{syncedAt ? t('rm.unreachable', { time: hhmm(syncedAt) }) : t('rm.unreachableNever')}</span>
      <button type="button" className="btn sm" onClick={reconnectNow}>
        {t('rm.retry')}
      </button>
    </div>
  );
}

/** Greyscale the stale content while the laptop is unreachable (class on the shell) */
export function useRemoteStale(): boolean {
  return useDisconnected();
}

// ─── full-screen states: unpaired / pending / revoked ────────

export function RemoteGate({ children }: { children: ReactNode }) {
  const phase = useRemoteSession((s) => s.phase);
  useLang();
  if (phase === 'ok') return <>{children}</>;
  const text = phase === 'revoked' ? t('rm.revoked') : phase === 'pending' ? t('rm.pending') : t('rm.unpaired');
  return (
    <main className="pair-page rm-gate">
      <div className="pair-box">
        <RailLogo size={48} />
        <h1 className="pair-title">SaturnLoft</h1>
        <p className="pair-state" role="status">
          {phase !== 'pending' && (
            <span className="pair-glyph err" aria-hidden>
              !
            </span>
          )}
          {text}
        </p>
        {/* the iOS home-screen app starts at / and can't open the QR link → type the code on /pair */}
        {phase !== 'pending' && (
          <a className="btn primary pair-btn" href="/pair">
            {t('rm.typeCode')}
          </a>
        )}
      </div>
    </main>
  );
}

// ─── add to home screen (③) ──────────────────────────────────

interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
}

let deferred: InstallPrompt | null = null;
const installListeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPrompt;
    for (const l of installListeners) l();
  });
}

export const ADD_HOME_KEY = 'oma.addHomeShown';

/** Show the hint once after the first approval (the pair page sets the flag to '0') */
export function addHomePending(): boolean {
  try {
    return localStorage.getItem(ADD_HOME_KEY) === '0';
  } catch {
    return false;
  }
}

export function markAddHomeShown(): void {
  try {
    localStorage.setItem(ADD_HOME_KEY, '1');
  } catch {
    // shown again next time — harmless
  }
}

const standalone = () => typeof matchMedia !== 'undefined' && (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

export function AddHomeHint({ onClose }: { onClose: () => void }) {
  const [canInstall, setCanInstall] = useState(!!deferred);
  useLang();
  useEscLayer(onClose);
  useEffect(() => {
    const on = () => setCanInstall(!!deferred);
    installListeners.add(on);
    return () => void installListeners.delete(on);
  }, []);
  const ios = isIos(navigator.userAgent);
  return (
    <div className="rm-sheet-back" onClick={onClose}>
      <div className="rm-sheet glass-rim" role="dialog" aria-modal="true" aria-label={t('rm.addHomeTitle')} onClick={(e) => e.stopPropagation()}>
        <h2 className="rm-sheet-title">{t('rm.addHomeTitle')}</h2>
        {canInstall && !ios ? (
          <button
            type="button"
            className="btn primary rm-wide"
            onClick={() => {
              void deferred?.prompt();
              deferred = null;
              onClose();
            }}
          >
            {t('rm.install')}
          </button>
        ) : (
          <ol className="rm-steps">
            {[t('rm.ios1'), t('rm.ios2'), t('rm.ios3')].map((s, i) => (
              <li key={i}>
                <span className="rm-step-n mono" aria-hidden>
                  {i + 1}
                </span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        )}
        <button type="button" className="btn rm-wide" onClick={onClose}>
          {t('rm.later')}
        </button>
      </div>
    </div>
  );
}

/** Show it once after approval, never inside the installed app */
export function useAddHomeOnce(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => addHomePending() && !standalone());
  return [
    open,
    (next: boolean) => {
      if (!next) markAddHomeShown();
      setOpen(next);
    },
  ];
}
