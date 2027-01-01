import { useEffect, useState, type ReactNode } from 'react';
import { shownMode, useStore } from '../store.ts';
import { useDisconnected } from '../hooks.ts';
import { detailText, selfName, setLang, t, useLang } from '../i18n/index.ts';
import { useEscLayer } from '../escape.ts';
import { Icon, RailLogo, type IconName } from '../components/shell/icons.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { StarIcon } from '../components/StarIcon.tsx';
import { STATUS_LABELS } from '../office/palette.ts';
import { pickMainAgent } from '../control.ts';
import { agentsInOffice } from '../offices.ts';
import { reconnectNow } from '../ws.ts';
import { clearToken, defaultPhoneName, isIos, remoteTransport, useRemoteSession } from './mode.ts';
import { PixelStar } from './PixelStar.tsx';

/**
 * Phone chrome in remote mode (brief-21 §3-1, brief-22 §3-5): the view-only chip, the nav (≤599 bottom tabs,
 * 600–1023 left rail), the More page, the office "picked agent" card, the "can't reach your laptop" card,
 * the full-screen "pair again" screen and the add-to-home hint.
 */

/** `보기만` + eye glyph (head, every width). The network is in More › Connection */
export function RemoteChip() {
  useLang();
  const net = remoteTransport() === 'tailscale' ? t('rm.tailscale') : t('rm.lan');
  return (
    <span className="rm-chip-view" title={`${t('rm.viewOnlyTitle')} · ${net}`}>
      <Icon name="eye" size={16} />
      <span>{t('rm.viewOnly')}</span>
    </span>
  );
}

// ─── nav: ≤599 bottom tabs · 600–1023 left rail (brief-22 §3-5 ⑧, §3-6) ───

type NavKey = 'home' | 'office' | 'dashboard' | 'more';

/** Slice 1 = view only: four tabs. Assign and Terminal (control) come with slice 2 (brief-21) */
const TABS: { key: NavKey; icon: IconName; label: () => string }[] = [
  { key: 'home', icon: 'home', label: () => t('rm.home') },
  { key: 'office', icon: 'office', label: () => t('tab.officeLevel') },
  { key: 'dashboard', icon: 'dashboard', label: () => t('tab.dashboard') },
  { key: 'more', icon: 'more', label: () => t('rm.moreTab') },
];

export function RemoteTabs({ onAddHome }: { onAddHome: () => void }) {
  const view = useStore((s) => s.view);
  const officeId = useStore((s) => s.officeId);
  const [more, setMore] = useState(false);
  useLang();
  useEscLayer(() => setMore(false), { active: more });
  const go = (k: NavKey) => {
    if (k === 'more') return setMore(true);
    setMore(false);
    const s = useStore.getState();
    if (k === 'office' && officeId) s.enterOffice(officeId);
    else s.setView(k);
  };
  const current: NavKey | null = more ? 'more' : view === 'home' || view === 'office' || view === 'dashboard' ? view : null;
  return (
    <>
      {more && <MorePage onClose={() => setMore(false)} onAddHome={onAddHome} />}
      {!more && <RemotePick />}
      <nav className="rm-tabs" aria-label={t('shell.nav')}>
        <span className="rm-tabs-logo" aria-hidden>
          <RailLogo size={28} />
        </span>
        {TABS.map((tab) => {
          const on = current === tab.key;
          return (
            <button key={tab.key} type="button" className={`rm-tab ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => go(tab.key)}>
              {/* text only, 15px (brief-27 §3-4 phone) */}
              <span>{tab.label()}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}

/** avatar star: 24 px in a 40 box (brief-22 §3-3), whole pixels */
export const AV_CROP = { cell: 3, max: 24 };
export const AV_CROP_SM = { cell: 2, max: 18 };

// ─── office: the "picked agent" card under the picture (④) ───

/** One card at the bottom of the phone office: the selected agent, else the office's main agent. Tap = the read-only sheet */
function RemotePick() {
  const view = useStore((s) => s.view);
  const mode = useStore((s) => shownMode(s.officeMode, s.classicView));
  const selected = useStore((s) => s.selectedAgentId);
  const agent = useStore((s) => {
    if (s.view !== 'office' || !s.officeId) return undefined;
    const here = agentsInOffice(s.agents, s.officeId);
    const id = pickMainAgent(here, s.mainPinned);
    // no lead in this office: the most recently active one
    return id ? s.agents[id] : Object.values(here).filter((a) => a.status !== 'offline').sort((a, b) => b.lastTs - a.lastTs)[0];
  });
  useLang();
  if (view !== 'office' || mode !== 'office' || selected || !agent) return null;
  const detail = detailText(agent.detail);
  return (
    <button type="button" className="rm-pick" onClick={() => useStore.getState().select(agent.id)} aria-label={t('rm.openSheet', { name: agent.name })}>
      <span className="rm-av">
        <StarIcon agent={agent} crop={AV_CROP} />
      </span>
      <span className="rm-grow">
        <span className="rm-name">{agent.name}</span>
        <span className="rm-meta rm-clamp2">
          {STATUS_LABELS[agent.status]}
          {detail && ` · ${detail}`}
        </span>
      </span>
      <span className="rm-chev" aria-hidden>
        ›
      </span>
    </button>
  );
}

// ─── More (⑦) ────────────────────────────────────────────────

function MorePage({ onClose, onAddHome }: { onClose: () => void; onAddHome: () => void }) {
  const version = useStore((s) => s.serverVersion);
  const [forget, setForget] = useState(false);
  const lang = useLang();
  const other = lang === 'ko' ? 'en' : 'ko';
  const net = remoteTransport() === 'tailscale' ? t('ph.tailscale') : t('rm.wifi');
  return (
    <section className="rm-page" aria-label={t('rm.moreTab')}>
      <h1 className="rm-page-title">{t('rm.moreTab')}</h1>
      <div className="rm-list">
        <button
          type="button"
          className="rm-row"
          onClick={() => {
            onClose();
            onAddHome();
          }}
        >
          <span className="rm-row-main">{t('rm.addHome')}</span>
          <span className="rm-meta">{t('rm.addHomeSub')}</span>
          <span className="rm-chev" aria-hidden>
            ›
          </span>
        </button>
        <button type="button" className="rm-row" onClick={() => setLang(other)} aria-label={`${t('rm.lang')}: ${selfName(lang)} → ${selfName(other)}`}>
          <span className="rm-row-main">{t('rm.lang')}</span>
          <span className="rm-meta" lang={lang}>
            {selfName(lang)}
          </span>
          <span className="rm-chev" aria-hidden>
            ›
          </span>
        </button>
        <div className="rm-row rm-row-static">
          <span className="rm-row-main">{t('rm.connInfo')}</span>
          <span className="rm-meta mono rm-ell">
            {net} · {location.hostname}
          </span>
        </div>
        <button
          type="button"
          className="rm-row"
          onClick={() => {
            onClose();
            // dev-92: the plain-language help page (#/help); the shortcut list means nothing without a keyboard
            useStore.getState().setView('help');
          }}
        >
          <span className="rm-row-main">{t('hp.title')}</span>
          <span className="rm-chev" aria-hidden>
            ›
          </span>
        </button>
      </div>
      <div className="rm-list">
        <button type="button" className="rm-row rm-danger" onClick={() => setForget(true)}>
          <span className="rm-sq" aria-hidden />
          <span className="rm-row-main">{t('rm.forget')}</span>
        </button>
      </div>
      <p className="rm-meta rm-foot">{t('rm.footer', { v: version ?? '—', device: defaultPhoneName(navigator.userAgent) })}</p>
      {forget && (
        <ConfirmModal title={t('rm.forgetTitle')} confirmLabel={t('rm.forget')} onClose={() => setForget(false)} onConfirm={() => forgetThisPhone()}>
          {t('rm.forgetBody')}
        </ConfirmModal>
      )}
    </section>
  );
}

/** The phone can't revoke itself (no remote write route in slice 1): forget the token here; the laptop can remove the device */
function forgetThisPhone(): void {
  clearToken();
  useRemoteSession.getState().setPhase('unpaired');
}

// ─── laptop unreachable (⑥) ──────────────────────────────────

const hhmm = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/**
 * "! Disconnected · as of 18:40" card: on Home it sits inline above the greyed "last seen" content;
 * on the other views it floats at the top (compact, no reasons). 4503 = phone access off on the laptop (token kept).
 */
export function UnreachableCard({ compact = false }: { compact?: boolean }) {
  const syncedAt = useRemoteSession((s) => s.syncedAt);
  const off = useRemoteSession((s) => s.off);
  useLang();
  return (
    <div className={`rm-unreach ${compact ? 'compact' : ''}`} role="alert">
      <div className="rm-row-line">
        <span className="rm-tag wait">
          <i aria-hidden>!</i>
          {t('rm.offline')}
        </span>
        {syncedAt && <span className="rm-meta rm-asof">{t('rm.asOf', { time: hhmm(syncedAt) })}</span>}
      </div>
      <p className="rm-body">{off ? t('rm.offTitle') : t('rm.cantReach')}</p>
      {!compact &&
        (off ? (
          <p className="rm-meta">{t('rm.offWhy')}</p>
        ) : (
          <ul className="rm-meta rm-why">
            <li>{t('rm.why1')}</li>
            <li>{t('rm.why2')}</li>
          </ul>
        ))}
      <button type="button" className="btn primary rm-wide" onClick={reconnectNow}>
        {t('rm.retry')}
      </button>
    </div>
  );
}

/** App-level slot: Home shows the card inline itself */
export function RemoteUnreachable() {
  const view = useStore((s) => s.view);
  if (view === 'home') return null;
  return <UnreachableCard compact />;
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
  const title = phase === 'revoked' ? t('rm.revokedTitle') : phase === 'pending' ? t('pair.waiting') : t('rm.unpairedTitle');
  const text = phase === 'revoked' ? t('rm.revoked') : phase === 'pending' ? t('rm.pending') : t('rm.unpaired');
  return (
    <main className="pair-page is-center rm-gate">
      <div className="pair-box" role={phase === 'pending' ? 'status' : 'alert'}>
        <PixelStar tone={phase === 'revoked' ? 'err' : 'wait'} />
        {phase === 'revoked' && (
          <span className="rm-tag err">
            <i aria-hidden>!</i>
            {t('rm.revokedTag')}
          </span>
        )}
        <h1 className="pair-head">{title}</h1>
        <p className="pair-sub">{text}</p>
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
        {/* qa-27 U12: iPhone's home-screen app keeps its own login — say so before the user follows the steps */}
        {ios && <p className="rm-meta rm-sheet-warn">{t('rm.addHomeRepair')}</p>}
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

/**
 * qa-27 U12: after pairing the hint is a small note at the end of the home list (never a sheet over a waiting or failing
 * agent); "Show how" opens the steps
 */
export function AddHomeNote({ onShow, onClose }: { onShow: () => void; onClose: () => void }) {
  return (
    <div className="card rm-addhome-note" role="note">
      <p className="rm-meta">{t('rm.addHomeTitle')}</p>
      {isIos(navigator.userAgent) && <p className="rm-meta rm-sheet-warn">{t('rm.addHomeRepair')}</p>}
      <div className="rm-row-line">
        <button type="button" className="btn sm" onClick={onShow}>
          {t('rm.addHomeHow')}
        </button>
        <button type="button" className="btn sm ghost" onClick={onClose}>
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
