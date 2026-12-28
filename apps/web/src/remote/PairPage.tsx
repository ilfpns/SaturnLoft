import { useEffect, useRef, useState, type FormEvent } from 'react';
import { normalizeTypedCode, REMOTE_TYPED_CODE_LEN } from '@oma/shared';
import { RailLogo } from '../components/shell/icons.tsx';
import { t, useLang } from '../i18n/index.ts';
import { fetchMe, pairPhone, RemoteApiError } from './api.ts';
import { ADD_HOME_KEY } from './RemoteChrome.tsx';
import { cleanName, clearToken, defaultPhoneName, getToken, isIos, NAME_MAX, setToken, storageWorks } from './mode.ts';

/**
 * Phone: /pair on the remote listener (brief-21 ②, slice-1 notes §2). The code comes from the URL fragment
 * (never sent to the server or logged) and is wiped from the address bar right away (sec-15 M8).
 * Name → Connect → "approve on your laptop" with the 6-digit check code (M3) → approved → the app.
 * Without a fragment (e.g. the iOS home-screen app, which can't follow the QR link) the form also asks for the
 * typed code shown under the QR on the laptop; after a failure the user can type a new one.
 */

export type PairState = 'form' | 'sending' | 'waiting' | 'approved' | 'denied' | 'expired' | 'badname' | 'rate' | 'nostorage' | 'nocode' | 'failed';

const POLL_MS = 2000;
const CONTINUE_MS = 600;

/** `#c=<code>` → code (base64url only) */
export function codeFromHash(hash: string): string | null {
  const m = /(?:^#|&)c=([A-Za-z0-9_-]{8,128})(?:&|$)/.exec(hash);
  return m ? m[1]! : null;
}

/** Server error → page state. Every presented code is burned, even on failure (sec-15 M3) — so no retry on this page */
export function stateForError(e: unknown): PairState {
  if (!(e instanceof RemoteApiError)) return 'failed';
  if (e.reason === 'bad-code' || e.reason === 'code-used' || e.status === 410) return 'expired';
  if (e.reason === 'rate-limited' || e.status === 429) return 'rate';
  if (e.reason === 'bad-name') return 'badname';
  return 'failed';
}

/** "ABCD2345" → "ABCD-2345" (laptop display) */
export const typedDisplay = (code: string): string => (code.length === REMOTE_TYPED_CODE_LEN ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

/** "482 915" — easier to compare at a glance */
export const sasDisplay = (code: string): string => (/^\d{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

function readCode(): string | null {
  const code = codeFromHash(location.hash);
  // drop the fragment from history and from any later Add to Home Screen start URL
  if (location.hash) history.replaceState(null, '', location.pathname);
  return code;
}

export function PairPage() {
  useLang();
  const code = useRef<string | null>(null);
  /** no code in the link → the user types it */
  const typed = useRef(false);
  const [state, setState] = useState<PairState>(() => {
    code.current = readCode();
    typed.current = !code.current;
    if (!storageWorks()) return 'nostorage';
    if (code.current) return 'form';
    // reopened after pairing (e.g. reload while waiting)
    return getToken() ? 'waiting' : 'form';
  });
  const [typedCode, setTypedCode] = useState('');
  const [codeErr, setCodeErr] = useState<string | null>(null);
  const [name, setName] = useState(() => defaultPhoneName(navigator.userAgent));
  const [nameErr, setNameErr] = useState<string | null>(null);
  /** the check digits come from the server (device.sas), same as on the laptop's approval card */
  const [sas, setSas] = useState<string | null>(null);

  // waiting: poll /me until approved (→ app) or denied (401)
  useEffect(() => {
    if (state !== 'waiting') return;
    const token = getToken();
    if (!token) return setState('denied');
    let alive = true;
    const check = async () => {
      try {
        const me = await fetchMe(token);
        if (!alive) return;
        setSas(me.device.sas);
        if (me.device.status === 'approved') setState('approved');
      } catch (e) {
        if (!alive) return;
        if (e instanceof RemoteApiError && e.status === 401) {
          clearToken();
          setState('denied');
        }
        // network blips: keep waiting
      }
    };
    void check();
    const timer = setInterval(() => void check(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [state]);

  useEffect(() => {
    if (state !== 'approved') return;
    try {
      if (localStorage.getItem(ADD_HOME_KEY) === null) localStorage.setItem(ADD_HOME_KEY, '0');
    } catch {
      // no hint then
    }
    const timer = setTimeout(() => location.replace('/'), CONTINUE_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (typed.current) {
      code.current = normalizeTypedCode(typedCode);
      if (!code.current) return setCodeErr(t('pair.err.badCode'));
      setCodeErr(null);
    }
    const deviceName = cleanName(name);
    if (!deviceName) return setNameErr(t('ph.err.badName'));
    if (!code.current) return setState('nocode');
    setNameErr(null);
    setState('sending');
    try {
      const r = await pairPhone(code.current, deviceName);
      code.current = null; // single use
      if (!setToken(r.token)) return setState('nostorage');
      setSas(r.device.sas);
      setState('waiting');
    } catch (err) {
      code.current = null;
      setState(stateForError(err));
    }
  };

  return (
    <main className="pair-page">
      <div className="pair-box">
        <RailLogo size={48} />
        <h1 className="pair-title">{t('pair.title')}</h1>
        {(state === 'form' || state === 'sending') && (
          <form className="pair-form" onSubmit={(e) => void submit(e)}>
            {typed.current && (
              <>
                <label className="pair-label" htmlFor="pair-code">
                  {t('pair.code')}
                </label>
                <input
                  id="pair-code"
                  className="input pair-input mono pair-code-input"
                  value={typedCode}
                  maxLength={REMOTE_TYPED_CODE_LEN + 2}
                  placeholder="ABCD-2345"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) => setTypedCode(e.target.value.toUpperCase())}
                  aria-invalid={!!codeErr}
                  aria-describedby={codeErr ? 'pair-code-err' : 'pair-code-hint'}
                />
                {codeErr ? (
                  <p id="pair-code-err" className="err-text">
                    {codeErr}
                  </p>
                ) : (
                  <p id="pair-code-hint" className="ez-dim pair-tip">
                    {t('pair.codeHint')}
                  </p>
                )}
              </>
            )}
            <label className="pair-label" htmlFor="pair-name">
              {t('pair.name')}
            </label>
            <input id="pair-name" className="input pair-input" value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(e) => setName(e.target.value)} aria-invalid={!!nameErr} aria-describedby={nameErr ? 'pair-name-err' : undefined} />
            {nameErr && (
              <p id="pair-name-err" className="err-text">
                {nameErr}
              </p>
            )}
            <button type="submit" className="btn primary pair-btn" disabled={state === 'sending'}>
              {state === 'sending' ? t('pair.connecting') : t('pair.connect')}
            </button>
            {isIos(navigator.userAgent) && <p className="ez-dim pair-tip">{t('pair.iosFirst')}</p>}
          </form>
        )}
        {state === 'waiting' && (
          <div className="pair-wait" role="status">
            <PixelStar />
            <p className="pair-state">{t('pair.waiting')}</p>
            <p className="ez-dim mono">{t('pair.waitingSub')}</p>
            {sas && (
              <div className="pair-sas">
                <span className="mono pair-sas-code">{sasDisplay(sas)}</span>
                <span className="ez-dim">{t('pair.sas')}</span>
              </div>
            )}
          </div>
        )}
        {state === 'approved' && (
          <p className="pair-state" role="status">
            <span className="pair-glyph ok" aria-hidden>
              ✓
            </span>
            {t('pair.approved')}
          </p>
        )}
        {(state === 'denied' || state === 'expired' || state === 'badname' || state === 'rate' || state === 'nostorage' || state === 'nocode' || state === 'failed') && (
          <div className="pair-end" role="alert">
            <p className="pair-state">
              <span className="pair-glyph err" aria-hidden>
                !
              </span>
              {t(END_KEY[state])}
            </p>
            {state === 'denied' && <p className="ez-dim">{t('pair.deniedSub')}</p>}
            {typed.current && (state === 'expired' || state === 'badname' || state === 'rate' || state === 'denied' || state === 'failed') && (
              <button
                type="button"
                className="btn pair-btn"
                onClick={() => {
                  setTypedCode('');
                  setState('form');
                }}
              >
                {t('pair.retry')}
              </button>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

const END_KEY = { denied: 'pair.denied', expired: 'pair.expired', badname: 'pair.badName', rate: 'pair.rateLimited', nostorage: 'pair.noStorage', nocode: 'pair.noCode', failed: 'pair.failed' } as const;

/** Waiting: a pixel star blinking in two frames (still under reduced motion) */
function PixelStar() {
  return (
    <svg className="pair-star" width="48" height="48" viewBox="0 0 12 12" shapeRendering="crispEdges" aria-hidden="true">
      <path className="ps-a" d="M5 1h2v3h3v2h-1v1h-1v2h1v2h-1v-1h-1v-1h-2v1h-1v1h-1v-2h1v-2h-1v-1h-1v-2h3z" fill="#eef0f6" />
      <path className="ps-b" d="M5 4h2v2h-2z" fill="#f2c14e" />
    </svg>
  );
}
