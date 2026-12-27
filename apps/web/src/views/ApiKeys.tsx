import { useCallback, useEffect, useState } from 'react';
import { PROVIDERS, type ConnectionInfo, type Provider } from '@oma/shared';
import { useStore } from '../store.ts';
import { guardedFetch } from '../api.ts';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../office/palette.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { detailText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';

const PROVIDER_LABELS: Record<Provider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  get 'openai-compatible'() {
    return t('keys.openaiCompat');
  },
  gemini: 'Google Gemini',
};

const MODEL_HINT: Record<Provider, string> = {
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-4o-mini',
  'openai-compatible': 'served-model-name',
  gemini: 'gemini-2.0-flash',
};

const EMPTY = { provider: 'anthropic' as Provider, name: '', apiKey: '', baseUrl: '', model: '' };

/** API 키 등록 폼 + 목록 (키는 서버로 한 번 보내고 다시 받아오지 않는다 — 목록엔 마스킹만) */
export function ApiKeys() {
  const agents = useStore((s) => s.agents);
  const [list, setList] = useState<ConnectionInfo[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  /** 삭제 확인 중인 키 */
  const [deleting, setDeleting] = useState<ConnectionInfo | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/connections');
      if (res.ok) setList((await res.json()) as ConnectionInfo[]);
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
      const body: Record<string, string> = { provider: form.provider, name: form.name, apiKey: form.apiKey, model: form.model };
      if (form.provider === 'openai-compatible' || form.baseUrl.trim()) body.baseUrl = form.baseUrl;
      const res = await guardedFetch('/api/connections', { method: 'POST', body });
      const json = (await res.json()) as { error?: string; ping?: { ok: boolean; message: string } };
      if (!res.ok) {
        setMsg({ text: json.error ?? `HTTP ${res.status}`, ok: false });
        return;
      }
      setForm({ ...EMPTY, provider: form.provider });
      setMsg({ text: json.ping?.ok ? t('keys.savedOk') : t('keys.savedFail', { message: detailText(json.ping?.message) ?? '?' }), ok: !!json.ping?.ok });
      await load();
    } catch {
      setMsg({ text: t('keys.noServer'), ok: false });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    await guardedFetch(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
    await load();
  };

  const needsBase = form.provider === 'openai-compatible';
  const canSubmit = form.name.trim() && form.apiKey.trim() && form.model.trim() && (!needsBase || form.baseUrl.trim());

  return (
    <div className="conn-section">
      <div className="section-head">
        <h2>{t('keys.apiKey')}</h2>
      </div>
      <p className="muted small">
        {tRich('keys.note')}
      </p>

      <form
        className="key-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit && !busy) void submit();
        }}
      >
        <label>
          <span>{t('keys.provider')}</span>
          <select className="select" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as Provider })}>
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t('team.name')}</span>
          <input className="input" placeholder={t('keys.namePh')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label>
          <span>{t('keys.apiKey')}</span>
          <input
            className="input"
            type="password"
            autoComplete="off"
            placeholder="sk-…"
            value={form.apiKey}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
          />
        </label>
        {needsBase && (
          <label>
            <span>Base URL</span>
            <input className="input" placeholder="http://localhost:8000/v1" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
          </label>
        )}
        <label>
          <span>{t('team.model')}</span>
          <input className="input" placeholder={MODEL_HINT[form.provider]} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
        </label>
        <button className="btn primary" type="submit" disabled={!canSubmit || busy}>
          {busy ? t('common.checking') : t('keys.save')}
        </button>
      </form>
      {msg && <p className={msg.ok ? 'ok-text' : 'error-text'}>{msg.text}</p>}

      <table className="fields keys">
        <thead>
          <tr>
            <th>{t('team.name')}</th>
            <th>{t('keys.provider')}</th>
            <th>{t('team.model')}</th>
            <th>{t('keys.key')}</th>
            <th>{t('team.status')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.map((c) => {
            const a = agents[`api:${c.id}`];
            return (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td className="muted">{PROVIDER_LABELS[c.provider]}</td>
                <td className="mono">{c.model}</td>
                <td className="mono muted">{c.apiKeyMasked}</td>
                <td>
                  {a ? (
                    <>
                      <span className="dot" style={{ background: cssColor(STATUS_COLORS[a.status]) }} />
                      {a.status === 'error' ? t('keys.error', { detail: detailText(a.detail) ?? '?' }) : STATUS_LABELS[a.status]}
                    </>
                  ) : (
                    <span className="muted">{t('keys.unchecked')}</span>
                  )}
                </td>
                <td className="num">
                  <button className="btn ghost small-btn btn-danger" type="button" onClick={() => setDeleting(c)}>
                    {t('common.delete')}
                  </button>
                </td>
              </tr>
            );
          })}
          {list.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                {t('keys.none')}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {deleting && (
        <ConfirmModal title={t('keys.deleteTitle')} confirmLabel={t('common.delete')} onClose={() => setDeleting(null)} onConfirm={() => void remove(deleting.id)}>
          <b>{deleting.name}</b> ({deleting.apiKeyMasked}) {t('keys.deleteBody')}
        </ConfirmModal>
      )}
    </div>
  );
}
