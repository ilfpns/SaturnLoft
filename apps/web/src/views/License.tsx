import { useCallback, useEffect, useState } from 'react';
import type { LicenseState, LicenseStatus, TeamAccess } from '@oma/shared';
import { guardedFetch } from '../api.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { locale, t, type Key } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { relTime } from '../time.ts';

const STATE_KEY: Record<LicenseState, Key> = {
  none: 'lic.stateNone',
  valid: 'lic.stateValid',
  grace: 'lic.stateGrace',
  invalid: 'lic.stateInvalid',
  expired: 'lic.stateExpired',
  revoked: 'lic.stateRevoked',
  'grace-over': 'lic.stateGraceOver',
};

const ACCESS_KEY: Record<TeamAccess, Key> = { full: 'lic.accessFull', 'read-only': 'lic.accessReadOnly', none: 'lic.accessNone' };

/** POST /api/license 실패 이유 → 문구 */
const REASON_KEY: Record<string, Key> = {
  invalid: 'lic.errInvalid',
  expired: 'lic.errExpired',
  revoked: 'lic.errRevoked',
  'activation-limit': 'lic.errLimit',
  unreachable: 'lic.errUnreachable',
  empty: 'lic.errEmpty',
};

const date = (ms: number) => new Date(ms).toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' });

/** 팀 라이선스 키 (ee가 켜졌을 때만 보인다). 키는 한 번 보내고 다시 받아오지 않는다 — 마스킹만 */
export function License() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/license');
      if (res.ok) setStatus((await res.json()) as LicenseStatus);
    } catch {
      // 연결 화면 위쪽에 서버 오류가 이미 보인다
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await guardedFetch('/api/license', { method: 'POST', body: { key } });
      const json = (await res.json().catch(() => ({}))) as LicenseStatus & { reason?: string; error?: string; status?: LicenseStatus };
      if (!res.ok) {
        const k = json.reason ? REASON_KEY[json.reason] : undefined;
        setMsg({ text: k ? t(k) : (json.error ?? `HTTP ${res.status}`), ok: false });
        if (json.status) setStatus(json.status);
        return;
      }
      setKey('');
      setStatus(json);
      setMsg({ text: t('lic.activated'), ok: true });
    } catch {
      setMsg({ text: t('keys.noServer'), ok: false });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setMsg(null);
    const res = await guardedFetch('/api/license', { method: 'DELETE' }).catch(() => undefined);
    if (res?.ok) setStatus((await res.json()) as LicenseStatus);
    else await load();
  };

  const s = status;
  const bad = s && s.teamAccess !== 'full' && s.state !== 'none';
  return (
    <div className="conn-section">
      <div className="section-head">
        <h2>{t('lic.title')}</h2>
      </div>
      <p className="muted small">{tRich('lic.note')}</p>

      {s && (
        <table className="fields keys">
          <tbody>
            <tr>
              <th>{t('team.status')}</th>
              <td>
                <span className={`pill ${s.teamAccess === 'full' ? 'ok' : 'off'}`}>{t(STATE_KEY[s.state])}</span>{' '}
                <span className={bad ? 'error-text' : 'muted'}>{t(ACCESS_KEY[s.teamAccess])}</span>
              </td>
            </tr>
            {s.keyMasked && (
              <tr>
                <th>{t('keys.key')}</th>
                <td className="mono muted">
                  {s.keyMasked}{' '}
                  <button className="btn ghost small-btn" type="button" onClick={() => setRemoving(true)}>
                    {t('lic.remove')}
                  </button>
                </td>
              </tr>
            )}
            {s.lastCheck !== undefined && (
              <tr>
                <th>{t('lic.lastCheck')}</th>
                <td>
                  {relTime(s.lastCheck, Date.now())}
                  {s.detail && <span className="muted"> · {s.detail}</span>}
                </td>
              </tr>
            )}
            {s.graceUntil !== undefined && s.state === 'grace' && (
              <tr>
                <th>{t('lic.graceUntil')}</th>
                <td>{date(s.graceUntil)}</td>
              </tr>
            )}
            {s.expiresAt != null && (
              <tr>
                <th>{t('lic.expires')}</th>
                <td>{date(s.expiresAt)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      <form
        className="key-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (key.trim() && !busy) void submit();
        }}
      >
        <label>
          <span>{t('lic.key')}</span>
          <input className="input" type="password" autoComplete="off" placeholder={t('lic.keyPh')} value={key} onChange={(e) => setKey(e.target.value)} />
        </label>
        <button className="btn" type="submit" disabled={!key.trim() || busy}>
          {busy ? t('common.checking') : s?.keyMasked ? t('lic.replace') : t('lic.activate')}
        </button>
      </form>
      {msg && <p className={msg.ok ? 'ok-text' : 'error-text'}>{msg.text}</p>}
      {removing && s?.keyMasked && (
        <ConfirmModal title={t('lic.removeTitle')} confirmLabel={t('lic.remove')} onClose={() => setRemoving(false)} onConfirm={() => void remove()}>
          <b>{s.keyMasked}</b> {t('lic.removeBody')}
        </ConfirmModal>
      )}
    </div>
  );
}
