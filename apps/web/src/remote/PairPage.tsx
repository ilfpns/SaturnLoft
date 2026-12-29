import { useEffect, useRef, useState, type FormEvent } from 'react';
import { normalizeTypedCode, REMOTE_TYPED_CODE_LEN } from '@oma/shared';
import { RailLogo } from '../components/shell/icons.tsx';
import { t, useLang } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { fetchMe, pairPhone, RemoteApiError } from './api.ts';
import { ADD_HOME_KEY } from './RemoteChrome.tsx';
import { PixelStar } from './PixelStar.tsx';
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
        // after a reload the form state is gone: show the name the laptop got (qa-17 C2)
        if (me.device.name) setName(me.device.name);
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

  const ended = state === 'denied' || state === 'expired' || state === 'badname' || state === 'rate' || state === 'nostorage' || state === 'nocode' || state === 'failed';
  const canRetry = typed.current && (state === 'expired' || state === 'badname' || state === 'rate' || state === 'denied' || state === 'failed');

  /** Cancel while waiting: forget the pending token (the laptop drops it after 10 min) and start over with a typed code */
  const cancel = () => {
    clearToken();
    typed.current = true;
    setTypedCode('');
    setSas(null);
    setState('form');
  };

  return (
    <main className={`pair-page ${state === 'form' || state === 'sending' ? 'is-form' : 'is-center'}`}>
      {(state === 'form' || state === 'sending') && (
        <form className="pair-form" onSubmit={(e) => void submit(e)}>
          <div className="pair-top">
            <RailLogo size={48} />
            <h1 className="pair-title">{t('pair.title')}</h1>
            <p className="pair-lead">{tRich('pair.lead')}</p>
          </div>
          {typed.current && (
            <div className="pair-field">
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
                <p id="pair-code-err" className="err-text pair-help">
                  {codeErr}
                </p>
              ) : (
                <p id="pair-code-hint" className="pair-help">
                  {t('pair.codeHint')}
                </p>
              )}
            </div>
          )}
          <div className="pair-field">
            <label className="pair-label" htmlFor="pair-name">
              {t('pair.name')}
            </label>
            <input id="pair-name" className="input pair-input" value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(e) => setName(e.target.value)} aria-invalid={!!nameErr} aria-describedby={nameErr ? 'pair-name-err' : 'pair-name-hint'} />
            {nameErr ? (
              <p id="pair-name-err" className="err-text pair-help">
                {nameErr}
              </p>
            ) : (
              <p id="pair-name-hint" className="pair-help">
                {t('pair.nameHint')}
              </p>
            )}
          </div>
          {isIos(navigator.userAgent) && <p className="pair-help pair-tip">{t('pair.iosFirst')}</p>}
          <button type="submit" className="btn primary pair-btn" disabled={state === 'sending'}>
            {state === 'sending' ? t('pair.connecting') : t('pair.connect')}
          </button>
        </form>
      )}
      {state === 'waiting' && (
        <div className="pair-box pair-wait" role="status">
          <PixelStar tone="wait" />
          <h1 className="pair-head">{t('pair.waiting')}</h1>
          <ol className="pair-steps" aria-label={t('pair.steps')}>
            {(['pair.step1', 'pair.step2'] as const).map((k, i) => (
              <li key={k}>
                <span className="pair-n mono" aria-hidden>
                  {i + 1}
                </span>
                <span>{t(k)}</span>
              </li>
            ))}
            <li>
              <span className="pair-n mono" aria-hidden>
                3
              </span>
              <span>{tRich('pair.step3', { name: cleanName(name) || defaultPhoneName(navigator.userAgent) })}</span>
            </li>
          </ol>
          {sas && (
            <div className="pair-sas">
              <span className="pair-help">{t('pair.sas')}</span>
              <span className="mono pair-sas-code">{sasDisplay(sas)}</span>
            </div>
          )}
          <p className="pair-help">{t('pair.polling')}</p>
          <button type="button" className="btn quiet pair-btn pair-ghost" onClick={cancel}>
            {t('common.cancel')}
          </button>
        </div>
      )}
      {state === 'approved' && (
        <div className="pair-box" role="status">
          <PixelStar tone="ok" />
          <h1 className="pair-head">{t('pair.approved')}</h1>
        </div>
      )}
      {ended && (
        <div className="pair-box pair-end" role="alert">
          <PixelStar tone={state === 'denied' || state === 'failed' || state === 'nostorage' ? 'err' : 'wait'} />
          <h1 className="pair-head">{t(END_KEY[state])}</h1>
          {state === 'denied' && <p className="pair-sub">{t('pair.deniedSub')}</p>}
          {canRetry && (
            <button
              type="button"
              className="btn primary pair-btn"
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
    </main>
  );
}

const END_KEY = { denied: 'pair.denied', expired: 'pair.expired', badname: 'pair.badName', rate: 'pair.rateLimited', nostorage: 'pair.noStorage', nocode: 'pair.noCode', failed: 'pair.failed' } as const;
