import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { keyOptional, type AgentState, type ConnectionInfo, type Msg, type Provider } from '@oma/shared';
import { useStore } from '../store.ts';
import { guardedFetch } from '../api.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { Modal } from '../components/RepoActions.tsx';
import { AgentPill, Label, More } from '../components/ui.tsx';
import { ConnTagChip, KindTile } from '../components/Kind.tsx';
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

const KEY_HINT: Record<Provider, string> = {
  anthropic: 'sk-ant-…',
  openai: 'sk-…',
  'openai-compatible': 'sk-…',
  gemini: 'AIza…',
};

/**
 * Where to connect (brief-15 §3-5): cloud services vs servers on this computer.
 * OpenAI-compatible servers differ only by address (a loopback address saves without a key — keyOptional).
 * `model` = default model (empty = the user types it: local servers name models their own way)
 */
export type PresetId = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'groq' | 'lmstudio' | 'llamacpp' | 'vllm' | 'custom';
export interface KeyPreset {
  id: PresetId;
  provider: Provider;
  group: 'cloud' | 'local';
  label: string;
  baseUrl: string;
  model: string;
  modelHint: string;
  /** address field shown up front (otherwise under Advanced) */
  showBase: boolean;
}
export const KEY_PRESETS: readonly KeyPreset[] = [
  { id: 'openai', provider: 'openai', group: 'cloud', label: 'OpenAI', baseUrl: '', model: 'gpt-4o-mini', modelHint: 'gpt-4o-mini', showBase: false },
  { id: 'anthropic', provider: 'anthropic', group: 'cloud', label: 'Anthropic', baseUrl: '', model: 'claude-sonnet-4-5', modelHint: 'claude-sonnet-4-5', showBase: false },
  { id: 'gemini', provider: 'gemini', group: 'cloud', label: 'Gemini', baseUrl: '', model: 'gemini-2.5-flash', modelHint: 'gemini-2.5-flash', showBase: false },
  { id: 'openrouter', provider: 'openai-compatible', group: 'cloud', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', modelHint: 'openai/gpt-4o-mini', showBase: true },
  { id: 'groq', provider: 'openai-compatible', group: 'cloud', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', modelHint: 'llama-3.3-70b-versatile', showBase: true },
  { id: 'lmstudio', provider: 'openai-compatible', group: 'local', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', model: '', modelHint: 'qwen2.5-7b-instruct', showBase: true },
  { id: 'llamacpp', provider: 'openai-compatible', group: 'local', label: 'llama.cpp', baseUrl: 'http://localhost:8080/v1', model: '', modelHint: 'local-model', showBase: true },
  { id: 'vllm', provider: 'openai-compatible', group: 'local', label: 'vLLM', baseUrl: 'http://localhost:8000/v1', model: '', modelHint: 'served-model-name', showBase: true },
  {
    id: 'custom',
    provider: 'openai-compatible',
    group: 'local',
    get label() {
      return t('pk.custom');
    },
    baseUrl: '',
    model: '',
    modelHint: 'served-model-name',
    showBase: true,
  },
];
export const presetOf = (id: PresetId): KeyPreset => KEY_PRESETS.find((p) => p.id === id) ?? KEY_PRESETS[0]!;

/** Card sub line: cloud = "Key required (· …)", local = default address (mono) */
function presetSub(p: KeyPreset): string {
  if (p.id === 'openrouter') return t('pk.manyModels');
  if (p.id === 'groq') return t('pk.fast');
  if (p.group === 'cloud') return t('pk.keyRequired');
  if (p.id === 'custom') return t('pk.customSub');
  return p.baseUrl.replace(/^https?:\/\//, '').replace(/\/v1$/, '');
}

/** Default name for a preset ("LM Studio (this computer)") */
export const presetName = (p: KeyPreset): string => (p.group === 'local' && p.id !== 'custom' ? t('pk.nameDefault', { name: p.label }) : p.id === 'custom' ? '' : p.label);

/** Form fields after picking a preset — name follows the preset until the user types one */
export function applyPreset(form: KeyForm, id: PresetId): KeyForm {
  const p = presetOf(id);
  return { ...form, preset: id, provider: p.provider, baseUrl: p.baseUrl, name: form.nameTouched ? form.name : presetName(p) };
}

export interface KeyForm {
  preset: PresetId;
  provider: Provider;
  name: string;
  nameTouched: boolean;
  apiKey: string;
  baseUrl: string;
  model: string;
}
const emptyForm = (id: PresetId): KeyForm => applyPreset({ preset: id, provider: 'openai', name: '', nameTouched: false, apiKey: '', baseUrl: '', model: '' }, id);

/** Request body + whether it can be sent (pure, tested) */
export function keyRequest(form: KeyForm): { body: Record<string, string>; ok: boolean } {
  const p = presetOf(form.preset);
  const model = form.model.trim() || p.model;
  const baseUrl = form.baseUrl.trim();
  const keyOpt = keyOptional({ provider: form.provider, baseUrl });
  const body: Record<string, string> = { provider: form.provider, name: form.name.trim(), apiKey: form.apiKey.trim(), model };
  if (form.provider === 'openai-compatible' || baseUrl) body.baseUrl = baseUrl;
  const ok = !!body.name && (keyOpt || !!body.apiKey) && !!model && (form.provider !== 'openai-compatible' || !!baseUrl);
  return { body, ok };
}

/** "localhost:1234" for the "make sure it's running" hint */
const shortHost = (baseUrl: string): string => baseUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '');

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

/** Preset cards as one radiogroup: arrows move focus, Space/Enter picks (brief-15 §3-5) */
function PresetPicker({ value, onPick }: { value: PresetId; onPick: (id: PresetId) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    refs.current[(i + step + KEY_PRESETS.length) % KEY_PRESETS.length]?.focus();
  };
  const group = (g: 'cloud' | 'local') => (
    <div className="pk-group">
      <div className="pk-label" id={`pk-${g}`}>
        <KindTile kind={g} size={16} />
        {t(g === 'cloud' ? 'pk.cloud' : 'pk.local')}
      </div>
      <div className={`pk-grid pk-${g}`} role="group" aria-labelledby={`pk-${g}`}>
        {KEY_PRESETS.map((p, i) => {
          if (p.group !== g) return null;
          const on = p.id === value;
          return (
            <button
              key={p.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              className={`pk-card ${on ? 'on' : ''}`}
              onClick={() => onPick(p.id)}
              onKeyDown={(e) => onKey(e, i)}
            >
              <span className="pk-top">
                <b>{p.label}</b>
                {p.group === 'local' && p.id !== 'custom' && <ConnTagChip tag="nokey" />}
              </span>
              <span className={`pk-sub ${p.group === 'local' && p.id !== 'custom' ? 'mono-sm' : ''}`}>{presetSub(p)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
  return (
    <div className="pk" role="radiogroup" aria-label={t('pk.where')}>
      {group('cloud')}
      {group('local')}
    </div>
  );
}

/**
 * API 키 추가 창 (brief-15 §3-5, brief-10 §3-13 대체): 연결할 곳 고르기 → 이름 → 주소 → 키 → 고급 → 저장 위치 안내 → 취소 / 저장.
 * 저장 로직은 그대로 (POST /api/connections → 연결 확인 결과를 알려 준다)
 */
export function ApiKeyDialog({ onClose, onSaved, initialPreset = 'openai' }: { onClose: () => void; onSaved: (msg: { text: string; ok: boolean }) => void; initialPreset?: PresetId }) {
  const [form, setForm] = useState<KeyForm>(() => emptyForm(initialPreset));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = presetOf(form.preset);
  const local = preset.group === 'local';
  /** 로컬 OpenAI 호환 서버(LM Studio · llama.cpp …)는 키 없이 저장된다 */
  const keyOpt = keyOptional({ provider: form.provider, baseUrl: form.baseUrl.trim() });
  const req = keyRequest(form);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await guardedFetch('/api/connections', { method: 'POST', body: req.body });
      const json = (await res.json()) as { error?: string; errorMsg?: Msg; ping?: { ok: boolean; message: string } };
      if (!res.ok) {
        setError(json.error !== undefined ? msgText(json.errorMsg, json.error) : `HTTP ${res.status}`);
        return;
      }
      // 로컬 서버가 꺼져 있으면 쉬운 말로: "LM Studio가 켜져 있는지 확인하세요 (localhost:1234)"
      const why = local && form.baseUrl.trim() ? t('pk.running', { name: preset.id === 'custom' ? shortHost(form.baseUrl.trim()) : preset.label, host: shortHost(form.baseUrl.trim()) }) : (detailText(json.ping?.message) ?? '?');
      onSaved({ text: json.ping?.ok ? t('keys.savedOk') : t('keys.savedFail', { message: why }), ok: !!json.ping?.ok });
      onClose();
    } catch {
      setError(t('keys.noServer'));
    } finally {
      setBusy(false);
    }
  };

  // 기본 모델이 있으면 모델은 고급으로 (로컬 서버·직접 입력은 모델 이름이 서버마다 달라 앞에 둔다)
  const modelUpFront = !preset.model;
  const modelField = (
    <label className="ez-field">
      <Label>{t('team.model')}</Label>
      <input className="input mono-input" placeholder={preset.modelHint} value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
    </label>
  );
  const baseField = (
    <label className="ez-field">
      <Label>{t('pk.address')}</Label>
      <span className="pk-input">
        <input className="input mono-input" placeholder="http://localhost:8000/v1" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
        {preset.showBase && <span className="pk-input-note">{t('pk.editable')}</span>}
      </span>
    </label>
  );
  const keyPh = keyOpt ? (preset.id === 'custom' ? t('pk.keyEmptyCustom') : t('pk.keyEmpty', { name: preset.label })) : KEY_HINT[form.provider];

  return (
    // a server that needs no key (LM Studio, llama.cpp, vLLM) isn't "adding an API key" (qa-24 C4)
    <Modal title={local && preset.id !== 'custom' ? t('pk.connectTitle', { name: preset.label }) : t('ez.keyAdd')} onClose={onClose}>
      <form
        className="ez-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (req.ok && !busy) void submit();
        }}
      >
        <p className="ez-sub">{t('pk.intro')}</p>
        <PresetPicker value={form.preset} onPick={(id) => setForm(applyPreset(form, id))} />
        <div className="pk-fields">
          <label className="ez-field">
            <Label>
              {t('team.name')} <span className="lbl-note">({t('ez.keyNameNote')})</span>
            </Label>
            <input className="input" placeholder={t('keys.namePh')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, nameTouched: true })} />
          </label>
          {preset.showBase && baseField}
          <label className="ez-field">
            <Label>
              {t('keys.key')}
              {keyOpt && <span className="lbl-note"> ({t('keys.keyOptional')})</span>}
            </Label>
            <span className="pk-input">
              <input className="input" type="password" autoComplete="off" placeholder={keyPh} value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />
              {keyOpt && <ConnTagChip tag="nokey" />}
            </span>
          </label>
          {modelUpFront && modelField}
          {(!modelUpFront || !preset.showBase) && (
            <More screen="apikey-advanced" title={preset.showBase ? t('pk.advanced') : t('pk.advancedAddr')}>
              <div className="ez-form">
                {!modelUpFront && modelField}
                {!preset.showBase && baseField}
              </div>
            </More>
          )}
        </div>
        <p className="ez-sub">🔒 {tRich('ez.keyWhere')}</p>
        {error && <p className="note err-text">{error}</p>}
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" type="submit" disabled={!req.ok || busy}>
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
