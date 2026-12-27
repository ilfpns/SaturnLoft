import { useCallback, useEffect, useState } from 'react';
import { PROVIDERS, type ConnectionInfo, type Provider } from '@oma/shared';
import { useStore } from '../store.ts';
import { cssColor, STATUS_COLORS, STATUS_LABELS } from '../office/palette.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';

const PROVIDER_LABELS: Record<Provider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  'openai-compatible': 'OpenAI 호환 (vLLM, LM Studio …)',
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
      const res = await fetch('/api/connections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { error?: string; ping?: { ok: boolean; message: string } };
      if (!res.ok) {
        setMsg({ text: json.error ?? `HTTP ${res.status}`, ok: false });
        return;
      }
      setForm({ ...EMPTY, provider: form.provider });
      setMsg({ text: json.ping?.ok ? '저장했고 연결을 확인했습니다' : `저장했지만 연결 확인에 실패했습니다 (${json.ping?.message ?? '?'})`, ok: !!json.ping?.ok });
      await load();
    } catch {
      setMsg({ text: '서버에 연결할 수 없습니다', ok: false });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    await fetch(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await load();
  };

  const needsBase = form.provider === 'openai-compatible';
  const canSubmit = form.name.trim() && form.apiKey.trim() && form.model.trim() && (!needsBase || form.baseUrl.trim());

  return (
    <div className="conn-section">
      <div className="section-head">
        <h2>API 키</h2>
      </div>
      <p className="muted small">
        키는 이 컴퓨터의 <code>~/.oh-my-agents/config.json</code>(권한 600)에만 저장되고, 화면에는 마스킹된 값만 보입니다. 저장하면 모델
        목록 API로 연결만 확인하고, 실제 생성 호출은 하네스가 요청할 때만 합니다.
      </p>

      <form
        className="key-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit && !busy) void submit();
        }}
      >
        <label>
          <span>제공자</span>
          <select className="select" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as Provider })}>
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>이름</span>
          <input className="input" placeholder="예: 회사 Claude" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label>
          <span>API 키</span>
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
          <span>모델</span>
          <input className="input" placeholder={MODEL_HINT[form.provider]} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
        </label>
        <button className="btn" type="submit" disabled={!canSubmit || busy}>
          {busy ? '확인 중…' : '저장하고 연결 확인'}
        </button>
      </form>
      {msg && <p className={msg.ok ? 'ok-text' : 'error-text'}>{msg.text}</p>}

      <table className="fields keys">
        <thead>
          <tr>
            <th>이름</th>
            <th>제공자</th>
            <th>모델</th>
            <th>키</th>
            <th>상태</th>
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
                      {a.status === 'error' ? `오류 (${a.detail ?? '?'})` : STATUS_LABELS[a.status]}
                    </>
                  ) : (
                    <span className="muted">확인 전</span>
                  )}
                </td>
                <td className="num">
                  <button className="btn ghost small-btn" type="button" onClick={() => setDeleting(c)}>
                    삭제
                  </button>
                </td>
              </tr>
            );
          })}
          {list.length === 0 && (
            <tr>
              <td colSpan={6} className="muted">
                등록된 키가 없습니다
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {deleting && (
        <ConfirmModal title="API 키 삭제" confirmLabel="삭제" onClose={() => setDeleting(null)} onConfirm={() => void remove(deleting.id)}>
          <b>{deleting.name}</b> ({deleting.apiKeyMasked}) 키와 그 에이전트를 지웁니다. 되돌릴 수 없습니다 — 다시 쓰려면 키를 새로 등록해야 합니다.
        </ConfirmModal>
      )}
    </div>
  );
}
