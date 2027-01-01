import { useState, type ReactNode } from 'react';
import type { AgentState, ConnectionInfo, SourceStatus } from '@oma/shared';
import { guardedFetch } from '../api.ts';
import { BackBar } from '../components/BackBar.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { HERDR_URL } from '../components/HerdrStatus.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { Modal } from '../components/RepoActions.tsx';
import { ConnTagChip, KindTile, kindName } from '../components/Kind.tsx';
import { Notice } from '../components/ui.tsx';
import { REQUEST_CONNECTOR_URL, sourceStatusKind, sourceTags, unusedPresets, type ConnKind, type ReadyPreset } from '../connectors.ts';
import { useMedia } from '../hooks.ts';
import { detailText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { relTime } from '../time.ts';
import { agentEventFields } from './hookSnippet.ts';
import type { PresetId } from './ApiKeys.tsx';

/**
 * CONNECTIONS v2 (brief-30 §41): one column top → bottom — status line · NEXT (what to do, max 3) · CONNECTED (one list,
 * same columns) · AVAILABLE (three groups, one step weaker) · "Don't see your tool?". No category tabs, no floating card.
 * Pure view over the data the Connections screen already loads; actions are passed in.
 */

/** install / how-to pages (new tab) */
const INSTALL_URL: Record<string, string> = {
  'claude-code': 'https://docs.anthropic.com/en/docs/claude-code/overview',
  codex: 'https://github.com/openai/codex',
  'gemini-cli': 'https://github.com/google-gemini/gemini-cli',
  ollama: 'https://ollama.com/download',
};
const AGENT_TOOLS = ['claude-code', 'codex', 'gemini-cli', 'herdr'] as const;
const TITLE: Record<string, () => string> = {
  'claude-code': () => 'Claude Code',
  codex: () => 'Codex',
  'gemini-cli': () => t('src.geminiTitle'),
  herdr: () => 'herdr',
  ollama: () => 'Ollama',
  'api-key': () => t('cx2.apiKeyName'),
  webhook: () => t('src.webhook'),
};
const DESC: Record<string, () => string> = {
  'claude-code': () => t('src.claudeTip'),
  codex: () => t('src.codexTip'),
  'gemini-cli': () => t('src.geminiTip'),
  herdr: () => t('src.herdrTip'),
  ollama: () => t('src.ollamaTip'),
  'api-key': () => t('cx2.apiKeyLine'),
  webhook: () => t('src.webhookTip'),
};
const PRESET_DESC: Record<ReadyPreset, 'cx2.lmstudio' | 'cx2.llamacpp' | 'cx2.vllm' | 'cx2.openrouter' | 'cx2.groq'> = {
  lmstudio: 'cx2.lmstudio',
  llamacpp: 'cx2.llamacpp',
  vllm: 'cx2.vllm',
  openrouter: 'cx2.openrouter',
  groq: 'cx2.groq',
};

const HIDE_KEY = (id: string) => `conn.next.hide.${id}`;
const hidden = (id: string): boolean => {
  try {
    return localStorage.getItem(HIDE_KEY(id)) === '1';
  } catch {
    return false;
  }
};

export interface ConnectionsV2Props {
  sources: SourceStatus[] | null;
  error: string | null;
  onReload: () => void;
  agents: Record<string, AgentState>;
  keys: ConnectionInfo[];
  onKeysChanged: () => void;
  failed: { id: string; name: string; reason: string }[];
  connected: (s: SourceStatus) => boolean;
  count: (id: string) => number;
  rescan: { run: () => void; busy: boolean; toast: ReactNode };
  scannedAt: number | null;
  snippet: string;
  curl: string;
  /** POST /api/events on this server */
  eventsUrl: string;
  hookOn: boolean;
  /** the current project can run the harness but hasn't set it up */
  teamReady: boolean;
  onRecheck: () => void;
  rechecking: boolean;
  keyMsg: { text: string; ok: boolean } | null;
  onKeyMsgClose: () => void;
  onAddKey: (preset?: PresetId) => void;
  onHarness: () => void;
  footer?: ReactNode;
}

export function ConnectionsV2(p: ConnectionsV2Props) {
  const narrow = useMedia('(max-width: 720px)');
  const [, setHideTick] = useState(0);
  const [hookOpen, setHookOpen] = useState(false);
  const [code, setCode] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [sheet, setSheet] = useState<string | null>(null);
  const [example, setExample] = useState(false);
  const all = p.sources ?? [];
  const byId = (id: string) => all.find((s) => s.id === id);
  // §41-4 the webhook is "connected" only once it has received an event (it has agents)
  // dev-88 B11: a key whose check failed doesn't count as connected (p.connected knows the failed keys)
  const isOn = (s: SourceStatus) => (s.id === 'webhook' ? p.count('webhook') > 0 : p.connected(s));
  const on = all.filter(isOn);
  const presets = p.sources === null ? [] : unusedPresets(p.keys);

  // ── AVAILABLE groups ──
  type Tile = { key: string; kind: ConnKind; name: string; line: string; tags?: ReactNode; action: ReactNode };
  const linkBtn = (href: string, label: string) => (
    <a className="btn sm" href={href} target="_blank" rel="noopener noreferrer">
      {label} ↗
    </a>
  );
  const agentTiles: Tile[] = AGENT_TOOLS.flatMap((id) => {
    const s = byId(id);
    if (!s || isOn(s)) return [];
    const tags = sourceTags(id).filter((x) => x !== 'harness');
    return [
      {
        key: id,
        kind: sourceStatusKind(id),
        name: TITLE[id]!(),
        line: s.detected && !s.running ? t('cx2.stopped') : t('cx2.notFound'),
        ...(tags.length ? { tags: tags.map((x) => <ConnTagChip key={x} tag={x} />) } : {}),
        action: id === 'herdr' ? linkBtn(HERDR_URL, t('ez.howInstall')) : linkBtn(INSTALL_URL[id]!, t('ez.howInstall')),
      },
    ];
  });
  const ollama = byId('ollama');
  const models = typeof ollama?.info?.models === 'number' ? ollama.info.models : 0;
  const localTiles: Tile[] = [
    ...(ollama && !isOn(ollama)
      ? [{ key: 'ollama', kind: 'local' as const, name: 'Ollama', line: ollama.detected ? t('cx2.ollamaOff', { n: models }) : t('cx2.notFound'), action: linkBtn(INSTALL_URL.ollama!, ollama.detected ? t('cx2.howOn') : t('ez.howInstall')) }]
      : []),
    ...presets
      .filter((x) => x.kind === 'local')
      .map((x) => ({ key: x.id, kind: x.kind, name: x.name, line: t(PRESET_DESC[x.id]), action: <button type="button" className="btn sm" onClick={() => p.onAddKey(x.id)}>{t('ez.presetConnect')}</button> })),
  ];
  const apiKey = byId('api-key');
  const webhook = byId('webhook');
  const cloudTiles: Tile[] = [
    ...(apiKey && !isOn(apiKey) ? [{ key: 'api-key', kind: 'cloud' as const, name: TITLE['api-key']!(), line: t('cx2.apiKeyLine'), action: <button type="button" className="btn sm" onClick={() => p.onAddKey()}>{t('ez.keyAddShort')}</button> }] : []),
    ...presets
      .filter((x) => x.kind === 'cloud')
      .map((x) => ({ key: x.id, kind: x.kind, name: x.name, line: t(PRESET_DESC[x.id]), action: <button type="button" className="btn sm" onClick={() => p.onAddKey(x.id)}>{t('ez.keyAddShort')}</button> })),
    ...(webhook && !isOn(webhook) ? [{ key: 'webhook', kind: 'hook' as const, name: TITLE.webhook!(), line: t('cx2.webhookLine'), action: <CopyButton text={p.eventsUrl} className="btn sm" label={t('cx2.copyAddr')} /> }] : []),
  ];
  const nAvail = agentTiles.length + localTiles.length + cloudTiles.length;

  // ── NEXT (max 3, most important first) ──
  type Next = { id: string; kind: ConnKind; title: string; body: string; action: ReactNode; extra?: ReactNode };
  const next: Next[] = [];
  const claude = byId('claude-code');
  if (claude && p.connected(claude) && !p.hookOn)
    next.push({
      id: 'hook',
      kind: 'cli',
      title: t('cx2.hookTitle'),
      body: t('cx2.hookBody'),
      action: (
        <button type="button" className="btn primary sm" aria-expanded={hookOpen} onClick={() => setHookOpen((v) => !v)}>
          {t('cx2.howOn')}
        </button>
      ),
      ...(hookOpen ? { extra: <HookSteps snippet={p.snippet} code={code} onCode={() => setCode((v) => !v)} /> } : {}),
    });
  if (p.failed.length)
    next.push({
      id: `key-${p.failed[0]!.id}`,
      kind: 'cloud',
      title: t('cx2.keyFailTitle', { name: p.failed[0]!.name }),
      body: p.failed[0]!.reason,
      action: (
        <button type="button" className="btn primary sm" disabled={p.rechecking} onClick={p.onRecheck}>
          {p.rechecking ? t('common.checking') : t('cx2.recheck')}
        </button>
      ),
    });
  if (ollama && ollama.detected && !ollama.running) next.push({ id: 'ollama', kind: 'local', title: t('cx2.ollamaTitle'), body: t('cx2.ollamaBody'), action: linkBtn(INSTALL_URL.ollama!, t('cx2.howOn')) });
  if (p.teamReady)
    next.push({
      id: 'team',
      kind: 'mux',
      title: t('cx2.teamTitle'),
      body: t('cx2.teamBody'),
      action: (
        <button type="button" className="btn primary sm" onClick={p.onHarness}>
          {t('cx2.harnessGo')}
        </button>
      ),
    });
  const todo = next.filter((x) => !hidden(x.id)).slice(0, 3);
  const later = (id: string) => {
    try {
      localStorage.setItem(HIDE_KEY(id), '1');
    } catch {
      // private mode: just this page
    }
    setHideTick((n) => n + 1);
  };

  const badge = (kind: ConnKind, dim = false) => (
    <span className={`cx2-badge${dim ? ' dim' : ''}`}>
      <KindTile kind={kind} size={20} label={kindName(kind)} />
    </span>
  );

  // ── CONNECTED rows ──
  const unitOf = (id: string, n: number): string => {
    const k = id === 'herdr' ? 'cx2.uPanes' : id === 'api-key' ? 'cx2.uKeys' : id === 'ollama' ? 'cx2.uModels' : 'cx2.uAgents';
    return t(n === 1 ? (`${k}1` as `${typeof k}1`) : k);
  };
  const numberOf = (s: SourceStatus): number => {
    if (s.id === 'herdr' && typeof s.info?.panes === 'number') return s.info.panes;
    if (s.id === 'ollama' && typeof s.info?.models === 'number') return s.info.models;
    if (s.id === 'api-key') return p.keys.length;
    return p.count(s.id);
  };
  const rowAction = (s: SourceStatus) => {
    if (s.id === 'herdr')
      return (
        <button type="button" className="link-btn cx2-act" onClick={p.onHarness}>
          {t('cx2.harnessGo')}
        </button>
      );
    if (s.id === 'api-key')
      return (
        <>
          <button type="button" className="link-btn cx2-act" onClick={() => p.onAddKey()}>
            {t('ez.keyAddShort')}
          </button>
          <button type="button" className="icon-btn cx2-caret" aria-expanded={keysOpen} aria-label={t('cx2.keysToggle')} onClick={() => setKeysOpen((v) => !v)}>
            <span aria-hidden>⌄</span>
          </button>
        </>
      );
    return (
      // the link says which card it opens at every width, like the narrow row button (qa-24 C4)
      <button type="button" className="link-btn cx2-act cx2-wide" aria-label={t('cx2.sheetTitle', { name: TITLE[s.id]?.() ?? s.id })} onClick={() => setSheet(s.id)}>
        {t('cx2.settings')}
      </button>
    );
  };

  return (
    <section className="view view-scroll ez-page cx2" tabIndex={0} aria-label={t('tab.connections')}>
      <BackBar title={t('wm.connections')} label={t('tab.connections')} wordmark>
        <a className="link-btn cx2-wide" href={REQUEST_CONNECTOR_URL} target="_blank" rel="noopener noreferrer">
          {t('cx.request')} ↗
        </a>
        <button type="button" className="btn" onClick={p.rescan.run} disabled={p.rescan.busy}>
          {t('ez.findAgain')}
        </button>
      </BackBar>
      {/* §41-2 ② one status line, not a banner */}
      {p.sources !== null && (
        <p className="cx2-status">
          <span className="cx2-sq" aria-hidden />
          <b>{on.length ? t('cx2.status', { n: on.length }) : t('cx2.statusNone')}</b>
          {nAvail > 0 && <span className="cx2-dim">{t('cx2.moreN', { n: nAvail })}</span>}
          {p.scannedAt !== null && <span className="cx2-dim">{t('cx2.scanned', { ago: relTime(p.scannedAt, Date.now()) })}</span>}
        </p>
      )}
      {p.sources === null && !p.error && <p className="muted">{t('common.checking')}</p>}
      {p.error && <Notice tone="err" title={<b>{p.error}</b>} action={<button className="btn sm" onClick={p.onReload}>{t('common.retry')}</button>} />}
      {p.keyMsg && <Notice tone={p.keyMsg.ok ? 'done' : 'wait'} glyph={p.keyMsg.ok ? 'done' : 'err'} title={p.keyMsg.text} action={<button className="btn sm quiet" onClick={p.onKeyMsgClose}>{t('common.close')}</button>} />}

      {/* §41-2 ③ NEXT — gone when there is nothing to do (no empty box) */}
      {todo.length > 0 && (
        <section className="cx2-card cx2-next" aria-labelledby="cx2-next">
          <h2 id="cx2-next" className="cx2-h cx2-h-next">
            {t('cx2.next')} <span className="cx2-n">· {t('cx2.nextN', { n: todo.length })}</span>
          </h2>
          <ul className="cx2-rows">
            {todo.map((x) => (
              <li key={x.id} className="cx2-next-row">
                <div className="cx2-row">
                  {badge(x.kind)}
                  <div className="cx2-main">
                    <b className="cx2-name">{x.title}</b>
                    <span className="cx2-desc">{x.body}</span>
                  </div>
                  <div className="cx2-next-btns">
                    {x.action}
                    <button type="button" className="link-btn" aria-label={t('cx2.laterAria', { title: x.title })} onClick={() => later(x.id)}>
                      {t('cx2.later')}
                    </button>
                  </div>
                </div>
                {x.extra}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* §41-2 ④ CONNECTED — one list, the same columns: badge | name / line | number | action */}
      {on.length > 0 && (
        <section aria-labelledby="cx2-on">
          <div className="cx2-sec-head">
            <h2 id="cx2-on" className="cx2-h">
              {t('cx2.connected')} <span className="cx2-n">{on.length}</span>
            </h2>
            <span className="cx2-note cx2-wide">{t('cx2.autoNote')}</span>
          </div>
          <ul className="cx2-card cx2-list">
            {on.map((s) => {
              const n = numberOf(s);
              const tags = sourceTags(s.id);
              const main = (
                <>
                  {badge(sourceStatusKind(s.id))}
                  <span className="cx2-main">
                    <span className="cx2-name">
                      {TITLE[s.id]?.() ?? s.id}
                      {tags.map((x) => (
                        <ConnTagChip key={x} tag={x} />
                      ))}
                    </span>
                    <span className="cx2-desc">{n === 0 && s.id !== 'api-key' ? t('cx2.zeroHint') : (DESC[s.id]?.() ?? '')}</span>
                  </span>
                  <span className={`cx2-num${n === 0 ? ' zero' : ''}`}>
                    <b className="mono">{n}</b>
                    <span>{unitOf(s.id, n)}</span>
                  </span>
                </>
              );
              const opens = narrow && s.id !== 'api-key' && s.id !== 'herdr';
              return (
                <li key={s.id} className="cx2-on-row">
                  <div className="cx2-row">
                    {/* phone: the row itself opens the settings sheet (§41-6) */}
                    {opens ? (
                      <button type="button" className="cx2-row-btn" aria-label={t('cx2.sheetTitle', { name: TITLE[s.id]?.() ?? s.id })} onClick={() => setSheet(s.id)}>
                        {main}
                      </button>
                    ) : (
                      <div className="cx2-row-btn">{main}</div>
                    )}
                    <div className="cx2-acts">{rowAction(s)}</div>
                  </div>
                  {s.id === 'api-key' && keysOpen && <KeyRows list={p.keys} agents={p.agents} onChanged={p.onKeysChanged} />}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* §41-2 ⑤ AVAILABLE — one step weaker: outline tiles, desaturated badges, three groups */}
      {nAvail > 0 && (
        <section aria-labelledby="cx2-avail">
          <div className="cx2-sec-head">
            <h2 id="cx2-avail" className="cx2-h">
              {t('cx2.available')} <span className="cx2-n">{nAvail}</span>
            </h2>
            <span className="cx2-note cx2-wide">{t('cx2.availNote')}</span>
          </div>
          <div className="cx2-groups">
            {(
              [
                ['cx2.gAgents', 'cx2.gAgentsSub', agentTiles],
                ['cx2.gLocal', 'cx2.gLocalSub', localTiles],
                ['cx2.gCloud', 'cx2.gCloudSub', cloudTiles],
              ] as const
            ).map(([title, sub, tiles]) =>
              tiles.length === 0 ? null : (
                <div key={title} className="cx2-group">
                  <h3 className="cx2-gh">
                    {t(title)} <span className="cx2-dim">· {t(sub)}</span>
                  </h3>
                  <ul className="cx2-tiles">
                    {tiles.map((x) => (
                      <li key={x.key} className="cx2-tile">
                        {badge(x.kind, true)}
                        <span className="cx2-main">
                          <span className="cx2-name">
                            {x.name}
                            {x.tags}
                          </span>
                          <span className="cx2-desc">{x.line}</span>
                          {x.key === 'webhook' && (
                            <button type="button" className="link-btn cx2-example" aria-expanded={example} onClick={() => setExample((v) => !v)}>
                              {t('cx2.example')}
                            </button>
                          )}
                        </span>
                        {x.action}
                      </li>
                    ))}
                  </ul>
                </div>
              ),
            )}
          </div>
          {example && <WebhookDetails curl={p.curl} />}
        </section>
      )}

      {/* §41-2 ⑥ */}
      <div className="cx2-request">
        <div className="ez-grow">
          <b>{t('cx.requestTitle')}</b>
          <div className="cx2-desc">{t('cx.requestBody')}</div>
        </div>
        <a className="btn" href={REQUEST_CONNECTOR_URL} target="_blank" rel="noopener noreferrer">
          {t('cx.request')} ↗
        </a>
      </div>
      {p.footer}

      {sheet && (
        <Modal title={t('cx2.sheetTitle', { name: TITLE[sheet]?.() ?? sheet })} onClose={() => setSheet(null)}>
          <div className="modal-form">
            <p className="ez-sub">{DESC[sheet]?.()}</p>
            {sheet === 'claude-code' && (p.hookOn ? <p className="cx2-ok">✓ {t('ez.hookOn')}</p> : <HookSteps snippet={p.snippet} code={code} onCode={() => setCode((v) => !v)} />)}
            {sheet === 'webhook' && <WebhookDetails curl={p.curl} />}
            {sheet === 'ollama' && INSTALL_URL.ollama && linkBtn(INSTALL_URL.ollama, t('ez.howInstall'))}
          </div>
          <footer className="modal-foot">
            <button type="button" className="btn primary" onClick={() => setSheet(null)}>
              {t('common.close')}
            </button>
          </footer>
        </Modal>
      )}
    </section>
  );
}

/** Claude Code hook: 3 steps + copy settings + show code (the old side card's content, opened in place) */
function HookSteps({ snippet, code, onCode }: { snippet: string; code: boolean; onCode: () => void }) {
  return (
    <div className="cx2-hook">
      <ol className="cx2-steps">
        <li>
          <span className="cx2-step" aria-hidden>
            1
          </span>
          <span>{t('ez.hookStep1')}</span>
        </li>
        <li>
          <span className="cx2-step" aria-hidden>
            2
          </span>
          <span>{tRich('ez.hookStep2')}</span>
        </li>
        <li>
          <span className="cx2-step" aria-hidden>
            3
          </span>
          <span>{t('ez.hookStep3')}</span>
        </li>
      </ol>
      <div className="ez-row">
        <CopyButton text={snippet} className="btn primary sm" label={t('ez.hookCopy')} />
        <button type="button" className="btn sm" aria-expanded={code} onClick={onCode}>
          {code ? t('ez.hideCode') : t('ez.showCode')}
        </button>
      </div>
      {code && (
        <>
          <p className="ez-sub">{tRich('src.hookP')}</p>
          <p className="ez-dim">{tRich('src.hookNote')}</p>
          <div className="code-block">
            <pre>{snippet}</pre>
          </div>
        </>
      )}
    </div>
  );
}

function WebhookDetails({ curl }: { curl: string }) {
  return (
    <div className="cx2-webhook">
      <p className="ez-sub">{tRich('src.webhookP')}</p>
      <div className="code-block">
        <div className="code-actions">
          <CopyButton text={curl} />
        </div>
        <pre>{curl}</pre>
      </div>
      <div className="cx2-table-wrap">
        <table className="fields">
          <thead>
            <tr>
              <th>{t('src.field')}</th>
              <th>{t('src.type')}</th>
              <th>{t('src.required')}</th>
              <th>{t('src.desc')}</th>
            </tr>
          </thead>
          <tbody>
            {agentEventFields().map((f) => (
              <tr key={f.name}>
                <td className="mono">{f.name}</td>
                <td className="mono muted">{f.type}</td>
                <td>{f.required ? t('src.required') : ''}</td>
                <td>{f.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** §41-2 ④ API key, opened: one line per key — name · model · checked when / ✓ connected · ! check failed / check again · delete */
function KeyRows({ list, agents, onChanged }: { list: ConnectionInfo[]; agents: Record<string, AgentState>; onChanged: () => void }) {
  const [deleting, setDeleting] = useState<ConnectionInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const check = async (id: string) => {
    setBusy(id);
    await guardedFetch(`/api/connections/${encodeURIComponent(id)}/check`, { method: 'POST' }).catch(() => undefined);
    setBusy(null);
    onChanged();
  };
  const remove = async (id: string) => {
    await guardedFetch(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
    onChanged();
  };
  return (
    <div className="cx2-keys">
      <ul>
        {list.map((c) => {
          const a = agents[`api:${c.id}`];
          const bad = a?.status === 'error';
          return (
            <li key={c.id} className="cx2-key">
              <span className="cx2-main">
                <b className="cx2-name">{c.name}</b>
                <span className="cx2-desc">
                  <span className="mono">{c.model}</span> · {bad ? (detailText(a.detail) ?? '?') : a ? t('cx2.checkedAgo', { ago: relTime(a.lastTs, Date.now()) }) : t('cx2.unchecked')}
                </span>
              </span>
              <span className={bad ? 'cx2-fail' : 'cx2-ok'}>{bad ? `! ${t('cx2.fail')}` : a ? `✓ ${t('cx2.ok')}` : ''}</span>
              <span className="cx2-key-btns">
                <button type="button" className="link-btn" disabled={busy === c.id} aria-label={`${t('cx2.recheck')} ${c.name}`} onClick={() => void check(c.id)}>
                  {busy === c.id ? t('common.checking') : t('cx2.recheck')}
                </button>
                <button type="button" className="link-btn cx2-del" aria-label={`${t('common.delete')} ${c.name}`} onClick={() => setDeleting(c)}>
                  {t('common.delete')}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="cx2-where">{tRich('ez.keyWhere')}</p>
      {deleting && (
        <ConfirmModal title={t('keys.deleteTitle')} confirmLabel={t('common.delete')} note={t('ez.undoKeyDelete')} onClose={() => setDeleting(null)} onConfirm={() => void remove(deleting.id)}>
          <b>{deleting.name}</b> ({deleting.apiKeyMasked}) {t('keys.deleteBody')}
        </ConfirmModal>
      )}
    </div>
  );
}

