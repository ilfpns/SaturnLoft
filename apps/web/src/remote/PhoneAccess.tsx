import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { REMOTE_DEFAULT_PORT, REMOTE_PAIR_TTL_MS, type RemoteAccessEntry, type RemoteDevice, type RemoteInterface, type RemotePairing } from '@oma/shared';
import { BackBar } from '../components/BackBar.tsx';
import { breakable } from '../components/breakable.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { Modal } from '../components/RepoActions.tsx';
import { Label, Notice, StatusPill, Toast } from '../components/ui.tsx';
import { useNow } from '../hooks.ts';
import { t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { durationKo } from '../time.ts';
import { approveDevice, createPairing, fetchAccessLog, fetchDevices, fetchInterfaces, putRemote, removeDevice, revokeAll, RemoteApiError } from './api.ts';
import { Icon, LOGO_PATH } from '../components/shell/icons.tsx';
import { encodeQr, qrArt } from './qr.ts';
import { mmss, phonePause, usePhoneStatus } from './status.ts';
import { sasDisplay, typedDisplay } from './PairPage.tsx';
import { REASON_KEYS } from './mode.ts';

/**
 * Settings > Phone access (B40 slice 1, laptop only — brief-21 §1). Off by default. Turning on asks which network;
 * Tailscale first and preselected, plain Wi-Fi needs a second explicit confirm (sec-15 M9). While on, the kill switch
 * is always in the strip at the top.
 */

const TAILSCALE_URL = 'https://tailscale.com/download';
const DEVICE_POLL_MS = 2000;
const LOG_PAGE = 50;
/** access log rows shown at first (brief-30 §42-3) */
const LOG_FIRST = 5;
/**
 * light plate (matrix + quiet zone) in px. Brief-23 asks >= 240; at 256 on a 1× screen OpenCV still missed some blurred
 * renders, at 320 all four offline decoders read every condition (dev3-33 matrix)
 */
const QR_PX = 320;
/** star card around the plate, px per side */
const QR_CARD_PX = 24;
const QR_QUIET = 4;
const QR_PLATE = '#eef0f6';
const QR_FINDER = '#0b0f2a';
const AMBER_MS = 30_000;

type Device = RemoteDevice;

const errText = (e: unknown) => (e instanceof RemoteApiError ? e.message : t('ph.err.generic'));

export function ago(ms: number): string {
  return ms < 60_000 ? t('ph.justNow') : t('time.ago', { d: durationKo(ms) });
}

const netName = (kind: RemoteInterface['kind'] | undefined) => (kind === 'tailscale' ? t('ph.tailscale') : t('ph.wifi'));

/** Default choice: the saved bind unless it's an "other" network, else Tailscale, else the first Wi-Fi/Ethernet. Never an "other" one */
export function defaultPick(list: RemoteInterface[], current: string): string {
  const cur = list.find((i) => i.address === current);
  if (cur && cur.group === 'primary') return cur.address;
  return (list.find((i) => i.kind === 'tailscale') ?? list.find((i) => i.group === 'primary'))?.address ?? '';
}

export function PhoneAccess() {
  const status = usePhoneStatus((s) => s.status);
  const setStatus = usePhoneStatus((s) => s.set);
  const refresh = usePhoneStatus((s) => s.refresh);
  const [ifaces, setIfaces] = useState<RemoteInterface[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // bumps when a phone used the shown code (a new pending device) — the QR card swaps it for "New code"
  const [paired, setPaired] = useState(0);
  const ifaceSeq = useRef(0);

  /** Fresh list every time (an interface can come or go without a reload — qa-16 B6); the last call wins */
  const loadIfaces = useCallback(async (): Promise<RemoteInterface[]> => {
    const seq = ++ifaceSeq.current;
    let list: RemoteInterface[] = [];
    try {
      list = await fetchInterfaces();
    } catch {
      // none offered
    }
    if (seq === ifaceSeq.current) setIfaces(list);
    return list;
  }, []);

  const openDialog = () => {
    setIfaces(null);
    setError(null);
    setAsking(true);
    void loadIfaces();
  };
  const onPaired = useCallback(() => setPaired((n) => n + 1), []);

  useEffect(() => {
    void refresh();
    void loadIfaces();
  }, [refresh, loadIfaces]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const running = !!status?.running;
  const bind = status?.settings.bind ?? '';
  const kind = status?.transport ?? ifaces?.find((i) => i.address === bind)?.kind;
  const addr = status ? `${bind}:${status.settings.port}` : '';
  const port = status?.settings.port ?? REMOTE_DEFAULT_PORT;

  const turnOn = async (address: string) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await putRemote({ enabled: true, bind: address }));
      setAsking(false);
      setToast(t('ph.onToast'));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** Kill switch: one click, no confirm (off is the safe direction) */
  const turnOff = async () => {
    setBusy(true);
    try {
      setStatus(await putRemote({ enabled: false }));
      setToast(t('ph.offToast'));
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  /** "Start again" on the same Tailscale address: one click only if that address is still a Tailscale one now, else pick again */
  const startAgain = async (address: string) => {
    setBusy(true);
    const list = await loadIfaces();
    setBusy(false);
    if (list.some((i) => i.address === address && i.kind === 'tailscale')) void turnOn(address);
    else {
      setError(null);
      setAsking(true);
    }
  };

  const pause = phonePause(status);
  // §42-4 paused: on was wanted but nothing listens (restart · 12 h idle · network change · listener gone)
  const paused = !!status && !running && (!!pause || status.settings.enabled);
  const [learn, setLearn] = useState(false);
  const learnRef = useRef<HTMLDetailsElement>(null);
  const openLearn = () => {
    setLearn(true);
    requestAnimationFrame(() => learnRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const [explain, setExplain] = useState(false);
  const [install, setInstall] = useState(false);

  return (
    <section className="view view-scroll ez-page pa-page pm-page">
      {/* brief-30 §42: the MOBILE wordmark screen (its own menu tab) */}
      <BackBar title={t('wm.mobile')} label={t('ph.title')} wordmark />
      {/* while the dialog is open its own line shows the error (not twice) */}
      {error && !asking && <Notice tone="err" glyph="err" title={<b>{error}</b>} action={<button type="button" className="btn sm quiet" onClick={() => setError(null)}>{t('common.close')}</button>} />}
      {status === null ? (
        <p className="muted">{t('common.checking')}</p>
      ) : running ? (
        // §42-3 one status line: on · address · network · view only · change network · turn off
        <div className="pm-strip" role="status">
          <span className="pa-on-sq" aria-hidden />
          <b>{t('ph.stOn')}</b>
          <span className="pm-dot" aria-hidden>
            ·
          </span>
          <span className="mono pm-addr">{breakable(addr)}</span>
          <span className="pm-dot" aria-hidden>
            ·
          </span>
          <span className="pm-net">{netName(kind)}</span>
          <StatusPill tone="rest" glyph="dot" className="pa-chip">
            {t('ph.viewOnlyChip')}
          </StatusPill>
          <span className="pm-strip-btns">
            <button type="button" className="link-btn" disabled={busy} onClick={openDialog}>
              {t('ph.changeNet')}
            </button>
            {/* kill switch: one click, no confirm (off is the safe direction) */}
            <button type="button" className="link-btn pm-off" disabled={busy} aria-label={t('ph.turnOff')} onClick={() => void turnOff()}>
              {t('ph.turnOffShort')}
            </button>
          </span>
        </div>
      ) : paused ? (
        // §42-4 paused: amber card with the reason and one way back
        <div className="card pm-paused" role="status">
          <span className="pm-pause-ic" aria-hidden>
            <i />
            <i />
          </span>
          <div className="pm-paused-text">
            <b>{t('ph.pausedTitle')}</b>
            <p>{status.error ? t(REASON_KEYS[status.error]) : t('ph.notRunning')}</p>
          </div>
          <div className="pm-paused-btns">
            {status.error === 'paused-after-restart' && status.settings.bind && kind === 'tailscale' ? (
              // same Tailscale address as before: one click. Plain Wi-Fi goes through the dialog again (second confirm, sec-15 M9)
              <button type="button" className="btn primary" disabled={busy} onClick={() => void startAgain(status.settings.bind)}>
                {t('ph.startAgain')}
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={openDialog}>
                {status.error === 'network-changed' ? t('ph.pickNet') : t('ph.startAgain')}
              </button>
            )}
            {status.settings.enabled && (
              <button type="button" className="link-btn pm-off" disabled={busy} aria-label={t('ph.turnOff')} onClick={() => void turnOff()}>
                {t('ph.turnOffShort')}
              </button>
            )}
          </div>
        </div>
      ) : (
        // §42-2 off = the first-use screen: what you get, then "Turn on…"
        <div className="card pm-hero">
          <div className="pm-hero-main">
            <h2 className="pm-hero-title">{t('ph.heroTitle')}</h2>
            <p className="ez-sub">{t('ph.heroSub')}</p>
            <ul className="pm-benefits">
              {(
                [
                  ['clock', 'ph.b1t', 'ph.b1'],
                  ['eye', 'ph.b2t', 'ph.b2'],
                  ['lock', 'ph.b3t', 'ph.b3'],
                ] as const
              ).map(([icon, title, body]) => (
                <li key={title}>
                  <span className="pm-bi" aria-hidden>
                    <Icon name={icon} size={16} />
                  </span>
                  <span>
                    <b>{t(title)}</b>
                    <span className="ez-sub">{t(body)}</span>
                  </span>
                </li>
              ))}
            </ul>
            <div className="ez-row">
              <button type="button" className="btn primary" onClick={openDialog}>
                {t('ph.turnOnEllipsis')}
              </button>
              <button type="button" className="link-btn" aria-expanded={learn} onClick={openLearn}>
                {t('ph.howBtn')}
              </button>
            </div>
          </div>
          {/* no real QR before it is on — a blurred stand-in */}
          <div className="pm-qr-ghost">
            {/* a QR of placeholder text, blurred past reading — the real pairing QR is only made once it is on */}
            <span className="pm-qr-blur" aria-hidden>
              <QrCode text="https://saturnloft.invalid/preview" px={212} label="" />
            </span>
            <span className="pm-qr-soon">{t('ph.qrSoon')}</span>
          </div>
        </div>
      )}
      {status !== null && (running || paused) && (
        <div className="pm-grid">
          {running ? (
            <ConnectPhone paired={paired} onError={setError} />
          ) : (
            <div className="card pm-pair">
              <Label>{t('ph.pairLbl')}</Label>
              <p className="pm-pair-off">{t('ph.pausedPair')}</p>
            </div>
          )}
          <Devices onToast={setToast} onError={setError} onPaired={onPaired} />
          <AccessLog />
        </div>
      )}
      {status !== null && <Learn open={learn} onToggle={setLearn} innerRef={learnRef} onCompare={() => setExplain(true)} />}
      {explain && <Explainer onClose={() => setExplain(false)} onInstall={() => (setExplain(false), setInstall(true))} />}
      {install && <InstallSteps onClose={() => setInstall(false)} />}
      {asking && <TurnOnDialog ifaces={ifaces} current={bind} port={port} busy={busy} error={error} onCancel={() => setAsking(false)} onConfirm={(a) => void turnOn(a)} />}
      {toast && (
        <Toast kind="ok" className="pa-toast" role="status">
          {toast}
        </Toast>
      )}
    </section>
  );
}

/** §42-3 LEARN · How does it work? — folded at the bottom in every state: four short cells + the network comparison */
function Learn({ open, onToggle, innerRef, onCompare }: { open: boolean; onToggle: (open: boolean) => void; innerRef: React.RefObject<HTMLDetailsElement | null>; onCompare: () => void }) {
  return (
    <details ref={innerRef} className="card pm-learn" open={open} onToggle={(e) => e.currentTarget.open !== open && onToggle(e.currentTarget.open)}>
      <summary>
        <span>{t('ph.learn')}</span>
        <span className="more-caret" aria-hidden>
          ⌄
        </span>
      </summary>
      {open && (
        <div className="pm-learn-body">
          <ul className="pm-learn-grid">
            {(
              [
                ['ph.l1t', 'ph.l1'],
                ['ph.l2t', 'ph.l2'],
                ['ph.l3t', 'ph.l3'],
                ['ph.l4t', 'ph.l4'],
              ] as const
            ).map(([title, body]) => (
              <li key={title}>
                <b>{t(title)}</b>
                <span className="ez-sub">{t(body)}</span>
              </li>
            ))}
          </ul>
          <button type="button" className="link-btn" onClick={onCompare}>
            {t('ph.compare')}
          </button>
        </div>
      )}
    </details>
  );
}

// ─── turn on: pick the network (brief-22 ⑨) ───────────────────

/** `ssid` arrives with dev-59 (b40-api v3; local route only, often absent on recent macOS) */
type Iface = RemoteInterface & { ssid?: string };

const isMac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || navigator.userAgent);
const isWired = (i: RemoteInterface) => /^(eth\d|en[opsx])/.test(i.name);

/** Option title in plain words: "This Mac's Wi-Fi · Home_5G" (no interface names up front, brief-22 §3-8) */
export function optionTitle(i: Iface, mac = isMac()): string {
  if (i.kind === 'tailscale') return t('ph.tailscale');
  if (i.group === 'other') return i.name;
  const head = isWired(i) ? t(mac ? 'ph.thisWired' : 'ph.thisWiredPc') : t(mac ? 'ph.thisWifi' : 'ph.thisWifiPc');
  return i.ssid ? `${head} · ${i.ssid}` : head;
}

function TurnOnDialog({ ifaces, current, port, busy, error, onCancel, onConfirm }: { ifaces: RemoteInterface[] | null; current: string; port: number; busy: boolean; error: string | null; onCancel: () => void; onConfirm: (address: string) => void }) {
  const list = (ifaces ?? []) as Iface[];
  const tailscale = list.filter((i) => i.kind === 'tailscale');
  const lan = list.filter((i) => i.kind === 'lan' && i.group === 'primary');
  // bridges / VM / VPN nets: folded away, a phone usually can't reach them (macOS bridge100 bug)
  const others = list.filter((i) => i.kind === 'lan' && i.group === 'other');
  // Tailscale is the default whenever there is one (sec-15 M9); never preselect an "other" network
  const [pick, setPick] = useState<string>(() => defaultPick(list, current));
  const [lanOk, setLanOk] = useState(false);
  const [sheet, setSheet] = useState<'learn' | 'install' | null>(null);
  const picked = list.find((i) => i.address === pick);
  const needsLanOk = picked?.kind === 'lan';

  // the list arrives after the dialog opens (the server may take ~1.5 s probing Tailscale / SSID); never keep a pick that isn't in it
  useEffect(() => {
    if (!ifaces || ifaces.some((i) => i.address === pick)) return;
    const next = defaultPick(ifaces, current);
    if (next !== pick) setPick(next);
  }, [ifaces, pick, current]);

  const facts = (i: Iface) =>
    i.kind === 'tailscale' ? (
      <span className="pa-facts">{t('ph.tailscaleDesc')}</span>
    ) : (
      // qa-42 N5: separate items (no " · " left dangling at a line end when the row wraps)
      <span className="pa-facts pa-facts-list">
        <span>{i.group === 'other' ? t('ph.otherDesc') : t('ph.lanWhere')}</span>
        <span className="pa-warn">
          <span className="pa-warn-tile" aria-hidden>
            !
          </span>
          {t('ph.notEncrypted')}
        </span>
        {i.group !== 'other' && <span>{t('ph.noInstall')}</span>}
      </span>
    );

  const card = (i: Iface) => (
    <div key={i.address} className={`pa-net ${pick === i.address ? 'on' : ''}`}>
      <label className="pa-net-pick">
        <input type="radio" name="pa-net" value={i.address} checked={pick === i.address} onChange={() => setPick(i.address)} />
        <span className="pa-net-body">
          <span className="pa-net-head">
            <b className="pa-net-title">{optionTitle(i)}</b>
            {i.kind === 'tailscale' && <span className="ez-chip ez-chip-good pa-rec">{t('ph.recommended')}</span>}
          </span>
          {facts(i)}
        </span>
      </label>
      {/* interface name + address only in the folded details (brief-22 §3-8: no "en0"/"bridge" at first glance) */}
      <details className="pa-more">
        <summary>{t('ph.details')}</summary>
        <span className="mono pa-addr">
          {i.address}:{port} · {i.name}
        </span>
      </details>
    </div>
  );

  return (
    <>
      <Modal title={t('ph.confirmTitle')} onClose={onCancel}>
        <p className="modal-summary pa-lead">{tRich('ph.confirmBody')}</p>
        <div className="pa-nets" role="radiogroup" aria-label={t('ph.pickNetwork')}>
          {ifaces === null && <p className="muted">{t('common.checking')}</p>}
          {tailscale.map(card)}
          {ifaces !== null && tailscale.length === 0 && (
            <div className="pa-net disabled">
              {/* whole row is the label (44+ target, qa-17 C1); the name says why it is off */}
              <label className="pa-net-pick">
                <input type="radio" name="pa-net" disabled aria-label={`${t('ph.tailscale')} · ${t('ph.tailscaleMissing')}`} />
                <span className="pa-net-body">
                  <span className="pa-net-head">
                    <b className="pa-net-title">{t('ph.tailscale')}</b>
                    <span className="ez-chip pa-rec">{t('ph.tailscaleMissing')}</span>
                  </span>
                  <span className="pa-facts">{t('ph.tailscaleDesc')}</span>
                </span>
              </label>
              {/* not a dead end: short setup steps (brief-22 §3-8) */}
              <button type="button" className="link-btn pa-install" onClick={() => setSheet('install')}>
                {t('ph.installHow')} ↗
              </button>
            </div>
          )}
          {lan.map(card)}
          {ifaces !== null && tailscale.length + lan.length === 0 && <Notice tone="wait" glyph="wait" title={t('ph.noInterfaces')} />}
          {others.length > 0 && (
            <details className="pa-others" open={others.some((i) => i.address === pick)}>
              <summary>{t('ph.otherNets', { n: others.length })}</summary>
              <p className="pa-facts">{t('ph.otherNote')}</p>
              {others.map(card)}
            </details>
          )}
        </div>
        {/* Wi-Fi = second explicit confirm (sec-15 M9): one short line + the explainer with the concrete risk */}
        {needsLanOk && (
          <div className="pa-ok">
            <label className="pa-ok-check">
              <input type="checkbox" checked={lanOk} onChange={(e) => setLanOk(e.target.checked)} />
              <span>{t('ph.okLine')}</span>
            </label>
            <button type="button" className="link-btn pa-learn" onClick={() => setSheet('learn')}>
              {t('ph.learnMore')}
            </button>
          </div>
        )}
        {!needsLanOk && (
          <div className="pa-ok">
            <button type="button" className="link-btn pa-learn" onClick={() => setSheet('learn')}>
              {t('ph.learnMore')}
            </button>
          </div>
        )}
        {error && <p className="err-text">{error}</p>}
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={busy || !picked || (needsLanOk && !lanOk)} onClick={() => picked && onConfirm(picked.address)}>
            {t('ph.turnOn')}
          </button>
        </footer>
      </Modal>
      {sheet === 'learn' && <Explainer onClose={() => setSheet(null)} onInstall={() => setSheet('install')} />}
      {sheet === 'install' && <InstallSteps onClose={() => setSheet(null)} />}
    </>
  );
}

/** "Learn more" (⑩): what phone access is, what works, Wi-Fi vs Tailscale, how to turn it off, what is logged */
export function Explainer({ onClose, onInstall }: { onClose: () => void; onInstall: () => void }) {
  const rows: [string, ReactNode, ReactNode][] = [
    [t('ph.ex.where'), t('ph.ex.whereWifi'), t('ph.ex.whereTs')],
    [
      t('ph.ex.enc'),
      <span className="pa-warn-text">
        <span className="pa-warn-tile" aria-hidden>
          !
        </span>
        {t('ph.ex.encWifi')}
      </span>,
      <span>✓ {t('ph.ex.encTs')}</span>,
    ],
    [
      t('ph.ex.install'),
      t('ph.ex.installWifi'),
      <span>
        {t('ph.ex.installTs')}{' '}
        <button type="button" className="link-btn pa-install" onClick={onInstall}>
          {t('ph.installHow')}
        </button>
      </span>,
    ],
    [t('ph.ex.best'), t('ph.ex.bestWifi'), t('ph.ex.bestTs')],
  ];
  return (
    <Modal title={t('ph.ex.title')} onClose={onClose}>
      <div className="pa-explain">
        <p className="pa-ex-intro">{t('ph.ex.intro')}</p>
        <div className="pa-ex-cards">
          <div className="card pa-ex-card">
            <b>{t('ph.ex.can')}</b>
            <span className="pa-facts">{t('ph.ex.canList')}</span>
          </div>
          <div className="card pa-ex-card">
            <b>{t('ph.ex.cant')}</b>
            <span className="pa-facts">{t('ph.ex.cantList')}</span>
          </div>
        </div>
        <table className="pa-ex-table">
          <caption className="lbl">{t('ph.ex.compare')}</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">{t(isMac() ? 'ph.thisWifi' : 'ph.thisWifiPc')}</th>
              <th scope="col">{t('ph.tailscale')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([h, a, b]) => (
              <tr key={h}>
                <th scope="row">{h}</th>
                <td>{a}</td>
                <td>{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="pa-facts">
          <b>{t('ph.ex.offTitle')}</b> {t('ph.ex.off')}
        </p>
        <p className="pa-facts">
          <b>{t('ph.ex.logTitle')}</b> {t('ph.ex.log')}
        </p>
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn primary" onClick={onClose}>
          {t('common.close')}
        </button>
      </footer>
    </Modal>
  );
}

/** Tailscale missing: four short steps, then reopen the dialog */
function InstallSteps({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={t('ph.installTitle')} onClose={onClose}>
      <ol className="pa-steps">
        {(['ph.install1', 'ph.install2', 'ph.install3', 'ph.install4'] as const).map((k, i) => (
          <li key={k}>
            <span className="pa-step-n mono" aria-hidden>
              {i + 1}
            </span>
            <span>{t(k)}</span>
          </li>
        ))}
      </ol>
      <footer className="modal-foot">
        <a className="btn quiet" href={TAILSCALE_URL} target="_blank" rel="noopener noreferrer">
          {t('ph.installLink')} ↗
        </a>
        <button type="button" className="btn primary" onClick={onClose}>
          {t('common.close')}
        </button>
      </footer>
    </Modal>
  );
}

// ─── connect a phone: QR + countdown ─────────────────────────

/** fixed starfield for the card band (px offsets from the card corner, opacity, cross sparkle), same on every code */
function cardStars(card: number, band: number): { x: number; y: number; o: number; big: boolean }[] {
  let seed = 0x2a2160;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let z = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  const stars: { x: number; y: number; o: number; big: boolean }[] = [];
  const want = Math.round((card * card - (card - 2 * band) ** 2) / 900);
  while (stars.length < want) {
    const x = rnd() * card;
    const y = rnd() * card;
    // stars stay on the dark card, never on the light plate (quiet zone stays empty)
    if (x > band - 3 && x < card - band + 3 && y > band - 3 && y < card - band + 3) continue;
    const r2 = (n: number) => Math.round(n * 100) / 100;
    stars.push({ x: r2(x), y: r2(y), o: r2(0.35 + rnd() * 0.6), big: rnd() < 0.12 });
  }
  return stars;
}

/** module ink, top-left → bottom-right (contrast on the plate >= 15:1, brief-23 §3-2) */
const INK_STOPS = (
  <>
    <stop offset="0" stopColor="#0b0f2a" />
    <stop offset=".55" stopColor="#1a1240" />
    <stop offset="1" stopColor="#0d1a2e" />
  </>
);

/**
 * Pairing QR, brief-23 option C: level H, dot modules in a dark gradient ink on a light plate, sharp finder rings with
 * round cores, our pixel saturn (one ink, no extra colour) in a cleared centre pad, all on a starry card outside the quiet zone.
 * `px` is the light plate (matrix + 4-module quiet zone).
 */
export function QrCode({ text, px = QR_PX, label }: { text: string; px?: number; label: string }) {
  // useId has ':' / '«' in it, which url(#…) references don't take everywhere
  const id = `qr${useId().replace(/[^\w-]/g, '')}`;
  const art = useMemo(() => qrArt(encodeQr(text, 'H'), { modules: 'dot', finderCore: 'circle', logo: true }), [text]);
  const plate = art.size + QR_QUIET * 2;
  const unit = plate / px; // modules per css px
  const band = QR_CARD_PX * unit;
  const card = px + QR_CARD_PX * 2;
  const stars = useMemo(() => cardStars(card, QR_CARD_PX), [card]);
  const ink = `${id}-ink`;
  const neb = `${id}-neb`;
  // the logo is drawn in its own 32-unit space, so it gets the same gradient mapped back into that space
  const lg = art.logo && { k: 32 / art.logo.side, x: art.logo.x, y: art.logo.y };
  return (
    <svg className="qr" width={card} height={card} viewBox={`${-band} ${-band} ${plate + band * 2} ${plate + band * 2}`} role="img" aria-label={label}>
      <defs>
        <radialGradient id={neb} cx="70%" cy="20%" r="80%">
          <stop offset="0" stopColor="#2a2160" stopOpacity=".55" />
          <stop offset="1" stopColor="#070814" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={ink} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={art.size} y2={art.size}>
          {INK_STOPS}
        </linearGradient>
        {lg && (
          <linearGradient id={`${ink}-logo`} gradientUnits="userSpaceOnUse" x1={-lg.x * lg.k} y1={-lg.y * lg.k} x2={(art.size - lg.x) * lg.k} y2={(art.size - lg.y) * lg.k}>
            {INK_STOPS}
          </linearGradient>
        )}
      </defs>
      <rect x={-band} y={-band} width={plate + band * 2} height={plate + band * 2} fill="#070814" />
      <rect x={-band} y={-band} width={plate + band * 2} height={plate + band * 2} fill={`url(#${neb})`} />
      <g transform={`translate(${-band} ${-band}) scale(${unit})`}>
        {stars.map((s, i) =>
          s.big ? (
            <g key={i} opacity={s.o}>
              <path d={`M${s.x - 3} ${s.y}h6M${s.x} ${s.y - 3}v6`} stroke="#c9d2ff" strokeWidth="1" />
              <circle cx={s.x} cy={s.y} r="1.3" fill="#dfe4ff" />
            </g>
          ) : (
            <circle key={i} cx={s.x} cy={s.y} r="0.7" fill="#dfe4ff" opacity={s.o} />
          ),
        )}
      </g>
      <rect width={plate} height={plate} fill={QR_PLATE} />
      <g transform={`translate(${QR_QUIET} ${QR_QUIET})`}>
        <path d={art.dots} fill={`url(#${ink})`} />
        <path d={art.finderRings} fill={QR_FINDER} fillRule="evenodd" shapeRendering="crispEdges" />
        <path d={art.finderCores} fill={`url(#${ink})`} />
        {art.logo && (
          <path
            d={LOGO_PATH}
            fill={`url(#${ink}-logo)`}
            shapeRendering="crispEdges"
            // the 32-unit glyph box fills the cleared pad
            transform={`translate(${art.logo.x} ${art.logo.y}) scale(${art.logo.side / 32})`}
          />
        )}
      </g>
    </svg>
  );
}

function ConnectPhone({ paired, onError }: { paired: number; onError: (text: string) => void }) {
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  const [loading, setLoading] = useState(false);
  // the code is single use: once a phone paired with it, stop counting down a burned code (qa-16 N2)
  const [used, setUsed] = useState(false);
  const pairedAt = useRef(paired);
  useEffect(() => {
    if (paired === pairedAt.current) return;
    pairedAt.current = paired;
    setUsed(true);
  }, [paired]);
  const now = useNow(250);
  const left = pairing ? pairing.expiresAt - now : 0;
  const expired = !!pairing && (used || left <= 0);

  const make = async () => {
    setLoading(true);
    try {
      setPairing(await createPairing());
      setUsed(false);
    } catch (e) {
      onError(errText(e));
    } finally {
      setLoading(false);
    }
  };

  // §42-7: on → the QR and code are there at once (no extra "Connect" press)
  useEffect(() => {
    void make();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const frac = pairing && !expired ? Math.max(0, Math.min(1, left / REMOTE_PAIR_TTL_MS)) : 0;

  return (
    <div className="card pm-pair pa-connect">
      <Label>{t('ph.pairLbl')}</Label>
      {!pairing ? (
        <div className="pm-pair-wait">
          {loading ? (
            <p className="muted">{t('common.checking')}</p>
          ) : (
            <button type="button" className="btn primary" onClick={() => void make()}>
              {t('ph.newCode')}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className={`pa-qr ${expired ? 'expired' : ''}`}>
            <div className="pa-qr-tile">
              <QrCode text={pairing.url} label={t('ph.qrLabel')} />
            </div>
            {expired && (
              <button type="button" className="btn primary pa-qr-new" disabled={loading} onClick={() => void make()}>
                {t('ph.newCode')}
              </button>
            )}
          </div>
          <p className="pm-scan">{t('ph.scanOrType')}</p>
          {!expired && (
            <div className="pm-code">
              <span className="mono pm-code-text" aria-label={t('ph.typedLabel')}>
                {typedDisplay(pairing.typedCode)}
              </span>
              <CopyButton text={pairing.typedCode} className="btn sm quiet" />
            </div>
          )}
          {/* 2-minute expiry bar (shrinks) + time left + new code */}
          <div className="pm-exp">
            <span className="pm-bar" aria-hidden>
              <i style={{ width: `${(frac * 100).toFixed(1)}%` }} />
            </span>
            <div className="pm-exp-row">
              <span className={`pa-count ${!expired && left < AMBER_MS ? 'soon' : ''}`} aria-live="off">
                {used ? t('ph.codeUsed') : expired ? t('ph.expired') : t('ph.expiresLeft', { t: mmss(left) })}
              </span>
              {!expired && (
                <button type="button" className="link-btn" disabled={loading} onClick={() => void make()}>
                  {t('ph.newCode')}
                </button>
              )}
            </div>
          </div>
          <p className="pm-ios">{t('ph.homeFirst')}</p>
        </>
      )}
    </div>
  );
}

// ─── devices ─────────────────────────────────────────────────

function Devices({ onToast, onError, onPaired }: { onToast: (text: string) => void; onError: (text: string) => void; onPaired: () => void }) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const now = useNow(15_000);

  const load = useCallback(async () => {
    try {
      const list = (await fetchDevices()) as Device[];
      // a phone that just paired shows up without a reload, with a toast (brief-21 §1)
      if (seen.current)
        for (const d of list)
          if (d.status === 'pending' && !seen.current.has(d.id)) {
            onToast(t('ph.pairedToast', { name: d.name }));
            onPaired();
          }
      seen.current = new Set(list.map((d) => d.id));
      setDevices(list);
    } catch {
      // keep the last list; the strip above shows if the server is gone
    }
  }, [onToast, onPaired]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), DEVICE_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const act = async (d: Device, op: 'approve' | 'deny' | 'revoke') => {
    try {
      if (op === 'approve') await approveDevice(d.id);
      else await removeDevice(d.id);
      onToast(t(op === 'approve' ? 'ph.approvedToast' : op === 'deny' ? 'ph.deniedToast' : 'ph.revokedToast', { name: d.name }));
    } catch (e) {
      onError(errText(e));
    }
    void load();
  };

  const doRevokeAll = async () => {
    try {
      const r = await revokeAll();
      onToast(t('ph.revokeAllToast', { n: r.revoked }));
    } catch (e) {
      onError(errText(e));
    }
    void load();
  };

  const pending = (devices ?? []).filter((d) => d.status === 'pending');
  const approved = (devices ?? []).filter((d) => d.status === 'approved');

  return (
    <div className="pm-devices pa-devices">
      {/* §42-3 DEVICES N — requests first (amber), then the device list; Revoke all on the title row */}
      <div className="pm-sec-head">
        <span className="lbl pm-sec">
          {t('ph.secDevices')} <span className="pm-n">{approved.length + pending.length}</span>
        </span>
        {(devices?.length ?? 0) > 0 && (
          <button type="button" className="link-btn pm-off pa-revoke-all" onClick={() => setConfirmAll(true)}>
            {t('ph.revokeAll')}
          </button>
        )}
      </div>
      {pending.map((d) => (
        <div key={d.id} className="card pm-req pa-pending" role="group" aria-label={d.name}>
          <span className="pm-dev-ic wait" aria-hidden>
            <Icon name="phone" size={16} />
          </span>
          <div className="pm-req-text">
            <b>{t('ph.wants', { name: d.name, ago: ago(now - d.createdAt) })}</b>
            <div className="pm-req-sub">
              {d.sas && (
                <>
                  <span>{t('ph.sasCheck')}</span> <span className="mono pa-sas-code">{sasDisplay(d.sas)}</span>
                </>
              )}
              {/* the server stores "unknown" when there was no User-Agent: the same words as the access log (qa-24 C4) */}
              {(d.ip || d.agent) && <span className="mono ez-dim"> · {[d.agent === 'unknown' ? t('ph.unknownDevice') : d.agent, d.ip && t('ph.from', { ip: d.ip })].filter(Boolean).join(' · ')}</span>}
            </div>
          </div>
          <div className="pm-req-btns">
            {/* qa-22 N3: each device's buttons say which device they act on */}
            <button type="button" className="btn primary sm" aria-label={t('ph.actAria', { action: t('ph.approve'), name: d.name })} onClick={() => void act(d, 'approve')}>
              {t('ph.approve')}
            </button>
            <button type="button" className="btn sm" aria-label={t('ph.actAria', { action: t('ph.deny'), name: d.name })} onClick={() => void act(d, 'deny')}>
              {t('ph.deny')}
            </button>
          </div>
        </div>
      ))}
      {devices !== null && devices.length === 0 && <p className="card pm-empty ez-dim">{t('ph.noDevices')}</p>}
      {approved.length > 0 && (
        <ul className="card pm-list pa-list">
          {approved.map((d) => (
            <li key={d.id} className="pm-dev pa-dev">
              <span className="pm-dev-ic" aria-hidden>
                <Icon name="phone" size={16} />
              </span>
              <div className="ez-grow">
                <b className="ez-ell">{d.name}</b>
                <div className="ez-dim">{t('ph.lastSeen', { ago: ago(now - d.lastSeen) })}</div>
              </div>
              <span className="ez-chip pa-role">{t('ph.viewOnly')}</span>
              <button type="button" className="btn sm pa-kill" aria-label={t('ph.actAria', { action: t('ph.revoke'), name: d.name })} onClick={() => void act(d, 'revoke')}>
                {t('ph.revoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {confirmAll && (
        <ConfirmModal title={t('ph.revokeAllTitle')} confirmLabel={t('ph.revokeAll')} note={t('ph.revokeAllNote')} onClose={() => setConfirmAll(false)} onConfirm={() => void doRevokeAll()}>
          {t('ph.revokeAllBody')}
        </ConfirmModal>
      )}
    </div>
  );
}

// ─── access log ──────────────────────────────────────────────

const hhmmss = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** §42-3 ACCESS LOG: a table, the latest 5 rows + "Load more"; status = ✓ / ! symbol + the code (never colour alone) */
function AccessLog() {
  const [entries, setEntries] = useState<RemoteAccessEntry[] | null>(null);
  const [limit, setLimit] = useState(LOG_FIRST);
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [list, devs] = await Promise.all([fetchAccessLog(limit + 1), fetchDevices()]);
        if (!alive) return;
        setEntries(list);
        setNames(Object.fromEntries(devs.map((d) => [d.id, d.name])));
      } catch {
        if (alive) setEntries((e) => e ?? []);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [limit]);

  const shown = (entries ?? []).slice(0, limit);
  return (
    <div className="pm-log pa-log">
      <div className="pm-sec-head">
        <span className="lbl pm-sec">
          {t('ph.secLog')} {shown.length > 0 && <span className="pm-n">{t('ph.logRecent', { n: shown.length })}</span>}
        </span>
      </div>
      <div className="card pm-log-card">
        {entries === null ? (
          <p className="muted">{t('common.checking')}</p>
        ) : shown.length === 0 ? (
          <p className="ez-dim">{t('ph.logEmpty')}</p>
        ) : (
          <table className="fields mono pa-log-table">
            <thead>
              <tr>
                <th>{t('ph.logTime')}</th>
                <th>{t('ph.logDevice')}</th>
                <th className="pm-wide">{t('ph.logMethod')}</th>
                <th className="pm-wide">{t('ph.logRoute')}</th>
                <th>{t('ph.logStatus')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e, i) => {
                const bad = e.status >= 400; // incl. WS 4401/4403
                return (
                  <tr key={`${e.ts}-${i}`}>
                    <td>{hhmmss(e.ts)}</td>
                    <td>{e.deviceId === '-' ? '—' : (names[e.deviceId] ?? t('ph.unknownDevice'))}</td>
                    <td className="pm-wide">{e.method}</td>
                    <td className="pm-wide pa-route">{e.route}</td>
                    <td className={bad ? 'pa-bad' : 'pm-ok'}>
                      <span aria-hidden>{bad ? '! ' : '✓ '}</span>
                      {e.status}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {(entries?.length ?? 0) > limit && (
          <button type="button" className="link-btn pm-log-more" onClick={() => setLimit((n) => (n === LOG_FIRST ? LOG_PAGE : n + LOG_PAGE))}>
            {t('ph.loadMore')}
          </button>
        )}
      </div>
    </div>
  );
}
