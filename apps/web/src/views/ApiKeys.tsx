import { useCallback, useEffect, useState } from 'react';
import { type AgentState, type ConnectionInfo, type Msg, type Provider } from '@oma/shared';
import { useStore } from '../store.ts';
import { guardedFetch } from '../api.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { Modal } from '../components/RepoActions.tsx';
import { AgentPill, Label, More, Seg } from '../components/ui.tsx';
import { detailText, msgText, t } from '../i18n/index.ts';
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

const KEY_HINT: Record<Provider, string> = {
  anthropic: 'sk-ant-…',
  openai: 'sk-…',
  'openai-compatible': 'sk-…',
  gemini: 'AIza…',
};

/** 서비스 고르기: Anthropic / OpenAI / 기타(OpenAI 호환 · Gemini) */
type Service = 'anthropic' | 'openai' | 'other';
const OTHER: readonly Provider[] = ['openai-compatible', 'gemini'];
const serviceOf = (p: Provider): Service => (p === 'anthropic' || p === 'openai' ? p : 'other');

const EMPTY = { provider: 'anthropic' as Provider, name: '', apiKey: '', baseUrl: '', model: '' };

/** 등록된 키 목록 (마스킹만) — 키는 서버로 한 번 보내고 다시 받아오지 않는다 */
export function useApiKeys(): { list: ConnectionInfo[]; load: () => Promise<void> } {
  const [list, setList] = useState<ConnectionInfo[]>([]);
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
  return { list, load };
}

/**
 * API 키 추가 창 (brief-10 §3-13): 서비스 → 이름 → 키 → (모델·Base URL) → 저장 위치 안내 → 취소 / 저장.
 * 저장 로직은 그대로 (POST /api/connections → 연결 확인 결과를 알려 준다)
 */
export function ApiKeyDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (msg: { text: string; ok: boolean }) => void }) {
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const service = serviceOf(form.provider);
  const needsBase = form.provider === 'openai-compatible';
  /** 모델 기본값 (OpenAI 호환은 서버마다 달라 직접 입력) */
  const defaultModel = needsBase ? '' : MODEL_HINT[form.provider];

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, string> = { provider: form.provider, name: form.name, apiKey: form.apiKey, model: form.model.trim() || defaultModel };
      if (form.provider === 'openai-compatible' || form.baseUrl.trim()) body.baseUrl = form.baseUrl;
      const res = await guardedFetch('/api/connections', { method: 'POST', body });
      const json = (await res.json()) as { error?: string; errorMsg?: Msg; ping?: { ok: boolean; message: string } };
      if (!res.ok) {
        setError(json.error !== undefined ? msgText(json.errorMsg, json.error) : `HTTP ${res.status}`);
        return;
      }
      onSaved({ text: json.ping?.ok ? t('keys.savedOk') : t('keys.savedFail', { message: detailText(json.ping?.message) ?? '?' }), ok: !!json.ping?.ok });
      onClose();
    } catch {
      setError(t('keys.noServer'));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = form.name.trim() && form.apiKey.trim() && (form.model.trim() || defaultModel) && (!needsBase || form.baseUrl.trim());
  const modelField = (
    <label className="ez-field">
      <Label>{t('team.model')}</Label>
      <input className="input" placeholder={MODEL_HINT[form.provider]} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
    </label>
  );
  const baseField = (
    <label className="ez-field">
      <Label>Base URL</Label>
      <input className="input" placeholder={needsBase ? 'http://localhost:8000/v1' : ''} value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
    </label>
  );

  return (
    <Modal title={t('ez.keyAdd')} onClose={onClose}>
      <form
        className="ez-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit && !busy) void submit();
        }}
      >
        <div>
          <Label>{t('keys.provider')}</Label>
          <Seg<Service>
            full
            label={t('keys.provider')}
            value={service}
            onChange={(s) => setForm({ ...form, provider: s === 'other' ? OTHER[0]! : s })}
            items={[
              { value: 'anthropic', label: 'Anthropic' },
              { value: 'openai', label: 'OpenAI' },
              { value: 'other', label: t('ez.keyOther') },
            ]}
          />
          {service === 'other' && (
            <select className="select ez-mt" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as Provider })} aria-label={t('keys.provider')}>
              {OTHER.map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_LABELS[p]}
                </option>
              ))}
            </select>
          )}
        </div>
        <label className="ez-field">
          <Label>
            {t('team.name')} <span className="lbl-note">({t('ez.keyNameNote')})</span>
          </Label>
          <input className="input" placeholder={t('keys.namePh')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="ez-field">
          <Label>{t('keys.key')}</Label>
          <input className="input" type="password" autoComplete="off" placeholder={KEY_HINT[form.provider]} value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />
        </label>
        {/* 서비스 · 이름 · 키 3칸. 모델은 기본값이 있어 고급으로 접는다 (OpenAI 호환은 모델·주소가 필수라 그대로) */}
        {needsBase ? (
          <>
            {modelField}
            {baseField}
          </>
        ) : (
          <More screen="apikey-advanced" title={t('ez.keyAdvanced')}>
            <div className="ez-form">
              {modelField}
              {baseField}
            </div>
          </More>
        )}
        <p className="ez-sub">🔒 {tRich('ez.keyWhere')}</p>
        {error && <p className="note err-text">{error}</p>}
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" type="submit" disabled={!canSubmit || busy}>
            {busy ? t('common.checking') : t('keys.save')}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

/** 등록된 API 키: 이름 · 서비스 · 모델 · 마스킹된 키 · 상태 · 삭제 (확인 창) */
export function ApiKeyList({ list, agents, onChanged }: { list: ConnectionInfo[]; agents: Record<string, AgentState>; onChanged: () => void }) {
  const [deleting, setDeleting] = useState<ConnectionInfo | null>(null);
  const remove = async (id: string) => {
    await guardedFetch(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
    onChanged();
  };
  if (list.length === 0) return <p className="ez-sub">{t('keys.none')}</p>;
  return (
    <>
      <ul className="ez-keys">
        {list.map((c) => {
          const a = agents[`api:${c.id}`];
          return (
            <li key={c.id} className="ez-row">
              <div className="ez-grow">
                <b>{c.name}</b>{' '}
                <span className="ez-dim">
                  {PROVIDER_LABELS[c.provider]} · <span className="mono-sm">{c.model}</span> · <span className="mono-sm">{c.apiKeyMasked}</span>
                </span>
                {a?.status === 'error' && <div className="ez-sub err-text">{t('keys.error', { detail: detailText(a.detail) ?? '?' })}</div>}
              </div>
              {a ? <AgentPill status={a.status} className="sm" /> : <span className="ez-dim">{t('keys.unchecked')}</span>}
              <button className="btn sm btn-danger" type="button" onClick={() => setDeleting(c)}>
                {t('common.delete')}
              </button>
            </li>
          );
        })}
      </ul>
      {deleting && (
        <ConfirmModal title={t('keys.deleteTitle')} confirmLabel={t('common.delete')} note={t('ez.undoKeyDelete')} onClose={() => setDeleting(null)} onConfirm={() => void remove(deleting.id)}>
          <b>{deleting.name}</b> ({deleting.apiKeyMasked}) {t('keys.deleteBody')}
        </ConfirmModal>
      )}
    </>
  );
}
