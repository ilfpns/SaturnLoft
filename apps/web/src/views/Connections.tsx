import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { AgentState, ConnectionInfo, SourceStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { guardedFetch } from '../api.ts';
import { BackBar } from '../components/BackBar.tsx';
import { useRescan } from '../components/RescanToast.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { HERDR_URL } from '../components/HerdrStatus.tsx';
import { Label, More, Notice, Seg, StatusPill } from '../components/ui.tsx';
import { hooksLive } from '../easy.ts';
import { agentEventFields, claudeHookSnippet, pageServerPort, serverOrigin, webhookCurlExample } from './hookSnippet.ts';
import { useServerInfo } from '../hooks.ts';
import { ApiKeyDialog, ApiKeyList, useApiKeys, type PresetId } from './ApiKeys.tsx';
import { ConnectionsV2 } from './ConnectionsV2.tsx';
import { License } from './License.tsx';
import { ConnTagChip, KindTile, kindName } from '../components/Kind.tsx';
import { CONN_KINDS, matchesKind, REQUEST_CONNECTOR_URL, SOON, sourceStatusKind, sourceTags, unusedPresets, type KindFilter, type ReadyPreset } from '../connectors.ts';
import { detailText, t } from '../i18n/index.ts';
import { LucideIcon } from '../universe/icons.tsx';
import { tRich } from '../i18n/rich.tsx';

const REFRESH_MS = 10_000;

/** 아직 없는 소스의 설치 안내 (새 탭) */
const INSTALL_URL: Record<string, string> = {
  'claude-code': 'https://docs.anthropic.com/en/docs/claude-code/overview',
  codex: 'https://github.com/openai/codex',
  'gemini-cli': 'https://github.com/google-gemini/gemini-cli',
  ollama: 'https://ollama.com/download',
  herdr: HERDR_URL,
};

/** desc = 쉬운 한 줄, tip = 개발자용 설명(경로·주기) — 카드 title 툴팁 */
const sourceInfo = (): Record<string, { title: string; desc: string; tip?: string }> => ({
  'claude-code': { title: 'Claude Code', desc: t('src.claudeDesc'), tip: t('src.claudeTip') },
  codex: { title: 'Codex', desc: t('src.codexDesc'), tip: t('src.codexTip') },
  'gemini-cli': { title: t('src.geminiTitle'), desc: t('src.geminiDesc'), tip: t('src.geminiTip') },
  herdr: { title: 'herdr', desc: t('src.herdrDesc'), tip: t('src.herdrTip') },
  ollama: { title: 'Ollama', desc: t('src.ollamaDesc'), tip: t('src.ollamaTip') },
  'api-key': { title: t('keys.apiKey'), desc: t('src.apiDesc'), tip: t('src.apiTip') },
  webhook: { title: t('src.webhook'), desc: t('src.webhookDesc'), tip: t('src.webhookTip') },
});

/** 연결됨 카드의 한 줄 ("에이전트 4명", "모델 2개 실행 중", "pane 3개") */
function connectedLine(s: SourceStatus, n: number): string {
  const info = s.info ?? {};
  if (s.id === 'herdr' && typeof info.panes === 'number') return t('src.panes', { n: info.panes });
  if (s.id === 'ollama' && typeof info.models === 'number') return t('cx.modelsRunning', { n: info.models });
  if (s.id === 'api-key') return t('ez.keysN', { n });
  return t('ez.agentsN', { n });
}

/** 카드에 덧붙일 개발자용 한 줄 (Ollama 주소) */
function infoLine(s: SourceStatus): string | undefined {
  const info = s.info ?? {};
  if (s.id === 'ollama' && typeof info.host === 'string') return t('src.ollamaModels', { host: info.host, n: String(info.models ?? 0) });
  return undefined;
}

/** "연결할 수 있어요" 프리셋 카드의 한 줄 */
const presetDesc = (id: ReadyPreset): string => t(`cx.${id}Desc`);

/** 연결됨 = 찾았고 돌고 있다 (brief-10 §3-15: Detected·Running → 연결됨) */
export const isConnected = (s: SourceStatus): boolean => s.detected && s.running;

/** 아직 없음일 때 한 단어: 실행 중 아님 / 키 없음 / 찾지 못함 */
export function missingWord(s: SourceStatus): string {
  if (s.id === 'api-key') return t('ez.noKey');
  if (s.detected && !s.running) return t('src.stopped');
  if (s.id === 'ollama') return t('src.stopped');
  return t('src.notDetected');
}

/** 등록한 키 중 연결 확인이 실패한 것 (api:<id> 에이전트가 error) — 이유는 지금 언어로 */
export function failedKeys(list: readonly ConnectionInfo[], agents: Record<string, AgentState>): { id: string; name: string; reason: string }[] {
  return list.flatMap((c) => {
    const a = agents[`api:${c.id}`];
    return a?.status === 'error' ? [{ id: c.id, name: c.name, reason: detailText(a.detail) ?? '?' }] : [];
  });
}

/**
 * API 키 카드가 연결됨인가: 확인이 실패하지 않은 키가 하나라도 있을 때 (qa-8 P1-2 — 실패한 키만 있으면 연결됨이 아니다).
 * 실패한 키 하나가 잘 되는 다른 키를 가리지 않는다 (qa-10 P2-1): 연결됨 카드 안에 실패한 키를 따로 보여 준다
 */
export const apiKeysConnected = (list: readonly ConnectionInfo[], agents: Record<string, AgentState>): boolean => list.length > failedKeys(list, agents).length;

/** 이 source 카드에 해당하는 에이전트 source 값 */
const AGENT_SOURCE_OF: Record<string, string> = { 'api-key': 'api' };

export function Connections() {
  // universe mode: planet badges + continuous rounded cards (brief-25 addendum 2, brief-26)
  const classic = useStore((s) => s.classicView);
  const agents = useStore((s) => s.agents);
  const [sources, setSources] = useState<SourceStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 열린 키 추가 창의 처음 프리셋 (null = 닫힘) */
  const [keyOpen, setKeyOpenRaw] = useState<PresetId | null>(null);
  const setKeyOpen = (open: boolean | PresetId) => setKeyOpenRaw(open === true ? 'openai' : open === false ? null : open);
  const [kind, setKind] = useState<KindFilter>('all');
  const setView = useStore((s) => s.setView);
  const setRepoOpen = useStore((s) => s.setRepoOpen);
  const officeId = useStore((s) => s.officeId ?? s.lastOfficeId);
  const [keyMsg, setKeyMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [code, setCode] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const keys = useApiKeys();
  /** last time the sources were scanned (brief-30 §41-2 status line) */
  const [scannedAt, setScannedAt] = useState<number | null>(null);
  const hasHarnessHere = useStore((s) => !!(officeId && s.runtimes[officeId]));

  const fetchSources = useCallback(async () => {
    const res = await fetch('/api/sources');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = (await res.json()) as SourceStatus[];
    setSources(list);
    setError(null);
    setScannedAt(Date.now());
    return list;
  }, []);
  const load = useCallback(async () => {
    try {
      await fetchSources();
    } catch (e) {
      setError(t('src.loadFailed', { error: e instanceof Error ? e.message : String(e) }));
    }
  }, [fetchSources]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const countBySource = (id: string) => {
    if (id === 'herdr') return Object.values(agents).filter((a) => a.meta?.herdr).length;
    const src = AGENT_SOURCE_OF[id] ?? id;
    return Object.values(agents).filter((a) => a.source === src && a.status !== 'offline').length;
  };
  const serverInfo = useServerInfo();
  // 끊겨서 /api/info를 못 받으면 페이지 포트(서버가 서빙한 경우)로
  const server = serverOrigin(serverInfo?.port ?? pageServerPort(window.location, import.meta.env.DEV));
  const snippet = claudeHookSnippet(server);
  const curl = webhookCurlExample(server);
  const live = hooksLive(agents);
  const all = sources ?? [];
  // API 키 어댑터는 늘 켜져 있다 → 등록한 키가 있고 확인이 실패한 키가 없어야 연결됨
  const failed = failedKeys(keys.list, agents);
  const connected = (s: SourceStatus) => isConnected(s) && (s.id !== 'api-key' || apiKeysConnected(keys.list, agents));

  const nOn = all.filter(connected).length;

  /** 실패한 키를 다시 확인 (서버가 api:<id> 상태도 갱신한다) */
  const recheck = async () => {
    setRechecking(true);
    try {
      const results = await Promise.all(
        failed.map(async (k) => {
          const res = await guardedFetch(`/api/connections/${encodeURIComponent(k.id)}/check`, { method: 'POST' });
          const json = (await res.json().catch(() => ({}))) as { ping?: { ok: boolean; message: string } };
          return res.ok ? json.ping : { ok: false, message: `HTTP ${res.status}` };
        }),
      );
      const bad = results.find((r) => !r?.ok);
      setKeyMsg(bad ? { text: t('ez.keyRetryFail', { message: detailText(bad.message) ?? '?' }), ok: false } : { text: t('ez.keyRetryOk'), ok: true });
    } catch {
      setKeyMsg({ text: t('keys.noServer'), ok: false });
    } finally {
      setRechecking(false);
      void keys.load();
      void load();
    }
  };
  // "다시 찾기": 진행 알림 → 같은 알림에서 새로 연결된 도구 수 (brief-30 §8)
  const connectedRef = useRef<(s: SourceStatus) => boolean>(connected);
  connectedRef.current = connected;
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const rescan = useRescan(
    useCallback(async () => {
      const before = new Set((sourcesRef.current ?? []).filter(connectedRef.current).map((s) => s.id));
      const after = await fetchSources();
      return after.filter(connectedRef.current).filter((s) => !before.has(s.id)).length;
    }, [fetchSources]),
  );
  const byKind = (s: SourceStatus) => matchesKind(kind, sourceStatusKind(s.id));
  const on = all.filter(connected).filter(byKind);
  // brief-30 §9: one summary line (all kinds, not the filter); until the first scan, the old explainer
  const connectedCount = all.filter(connected).length;
  const summary = sources === null ? t('ez.connSub') : connectedCount ? t('cx.summary', { n: connectedCount }) : t('cx.summaryNone');
  const off = all.filter((s) => !connected(s)).filter(byKind);
  // 찾기 결과가 오기 전에는 프리셋·곧 지원도 숨긴다 (연결된 것이 아래로 밀려 보이지 않게)
  const presets = sources === null ? [] : unusedPresets(keys.list).filter((p) => matchesKind(kind, p.kind));
  const soon = sources === null ? [] : SOON.filter((x) => matchesKind(kind, x.kind));
  /** 하네스 설정 ① 단계로 (오피스가 있으면 저장소 패널에서 하네스 창을 연다) */
  const openHarness = () => {
    if (!officeId) return setView('lobby');
    useStore.getState().enterOffice(officeId);
    setRepoOpen(true, { tab: 'overview', harness: true });
  };
  const harnessLink = (
    <button type="button" className="btn sm quiet" onClick={openHarness}>
      {t('cx.setupHarness')}
    </button>
  );
  /** 카드 머리: [종류 30] 이름 ··· 오른쪽(상태). 태그는 이름 아래 줄 (좁은 카드에서 겹치지 않게) */
  const nameRow = (id: string, title: string, right?: ReactNode) => {
    const tags = sourceTags(id);
    return (
      <div className="ez-row cx-head">
        <KindTile kind={sourceStatusKind(id)} size={30} label={kindName(sourceStatusKind(id))} />
        <div className="ez-grow cx-name">
          <b>{title}</b>
          {tags.length > 0 && (
            <span className="cx-tags">
              {tags.map((tg) => (
                <ConnTagChip key={tg} tag={tg} />
              ))}
            </span>
          )}
        </div>
        {right}
      </div>
    );
  };
  const action = (s: SourceStatus) => {
    if (s.id === 'api-key' && failed.length)
      return (
        <button type="button" className="btn sm" onClick={() => void recheck()} disabled={rechecking}>
          {rechecking ? t('common.checking') : t('common.retry')}
        </button>
      );
    if (s.id === 'api-key')
      return (
        <button type="button" className="btn sm" onClick={() => setKeyOpen(true)}>
          {t('ez.keyAddShort')}
        </button>
      );
    const url = INSTALL_URL[s.id];
    if (!url) return null;
    return (
      <a className="btn sm" href={url} target="_blank" rel="noopener noreferrer">
        {s.id === 'ollama' ? t('ez.howInstall') : t('ez.install')} ↗
      </a>
    );
  };

  // brief-30 §41: the Universe look gets the redesigned screen; the classic view keeps the old one for its last release
  if (!classic) {
    const herdr = all.find((s) => s.id === 'herdr');
    return (
      <>
        <ConnectionsV2
          sources={sources}
          error={error}
          onReload={() => void load()}
          agents={agents}
          keys={keys.list}
          onKeysChanged={() => (void keys.load(), void load())}
          failed={failed}
          connected={connected}
          count={(id) => (id === 'api-key' ? keys.list.length : countBySource(id))}
          rescan={rescan}
          scannedAt={scannedAt}
          snippet={snippet}
          curl={curl}
          eventsUrl={`${server}/api/events`}
          hookOn={live}
          teamReady={!!herdr && isConnected(herdr) && !!officeId && !hasHarnessHere}
          onRecheck={() => void recheck()}
          rechecking={rechecking}
          keyMsg={keyMsg}
          onKeyMsgClose={() => setKeyMsg(null)}
          onAddKey={(preset) => setKeyOpen(preset ?? true)}
          onHarness={openHarness}
          footer={serverInfo?.ee ? <License /> : undefined}
        />
        {keyOpen && (
          <ApiKeyDialog
            initialPreset={keyOpen}
            onClose={() => setKeyOpen(false)}
            onSaved={(m) => {
              setKeyMsg(m);
              void keys.load();
              void load();
            }}
          />
        )}
        {rescan.toast}
      </>
    );
  }

  return (
    <section className={`view view-scroll ez-page ${classic ? '' : 'cx-v2'}`} tabIndex={0} aria-label={t('tab.connections')}>
      {/* brief-30 §12: CONNECTIONS in the logo style */}
      <BackBar title={t('wm.connections')} label={t('tab.connections')} wordmark>
        {classic && (
          <button className="btn" onClick={rescan.run} disabled={rescan.busy}>
            {t('ez.findAgain')}
          </button>
        )}
      </BackBar>
      {/* brief-30 §9: one summary line — how many tools are connected now */}
      {!classic && sources !== null && (
        <div className="cx-scan">
          <span className="cx-scan-tile" aria-hidden>
            <LucideIcon name="check" size={14} />
          </span>
          <b className="ez-grow">{nOn === 0 ? t('scan.summaryNone') : t('scan.summary', { n: nOn })}</b>
          <button className="btn" onClick={rescan.run} disabled={rescan.busy}>
            {t('ez.findAgain')}
          </button>
        </div>
      )}

      {error && <Notice tone="err" title={<b>{error}</b>} action={<button className="btn sm" onClick={() => void load()}>{t('common.retry')}</button>} />}
      {keyMsg && <Notice tone={keyMsg.ok ? 'done' : 'wait'} glyph={keyMsg.ok ? 'done' : 'err'} title={keyMsg.text} action={<button className="btn sm quiet" onClick={() => setKeyMsg(null)}>{t('common.close')}</button>} />}

      {classic && <p className="cx-summary">{summary}</p>}
      <div className="ez-conn">
        <div className="ez-conn-main">
          {sources === null && !error && <p className="muted">{t('common.checking')}</p>}
          <Seg<KindFilter>
            className="cx-filter"
            label={t('kind.filter')}
            value={kind}
            onChange={setKind}
            items={[{ value: 'all', label: t('kind.all') }, ...CONN_KINDS.map((k) => ({ value: k, label: kindName(k), icon: <KindTile kind={k} size={16} /> }))]}
          />
          {sources !== null && on.length === 0 && off.length === 0 && presets.length === 0 && soon.length === 0 && <p className="ez-sub">{t('cx.empty')}</p>}
          {on.length > 0 && (
            <section>
              <Label>{t('cx.connected', { n: on.length })}</Label>
              <div className="ez-src-grid">
                {on.map((s) => {
                  const info = sourceInfo()[s.id] ?? { title: s.id, desc: '' };
                  const n = s.id === 'api-key' ? keys.list.length : countBySource(s.id);
                  return (
                    <div key={s.id} className={`card ez-src cx-on ${sourceTags(s.id).includes('beta') ? 'cx-beta' : ''}`} title={info.tip}>
                      {nameRow(s.id, info.title, <span className="cx-ok">{t('cx.connectedWord')}</span>)}
                      <div className="ez-sub cx-indent">{connectedLine(s, n)}</div>
                      {infoLine(s) && <div className="ez-dim cx-indent">{infoLine(s)}</div>}
                      {s.id === 'api-key' && failed.length > 0 && (
                        <>
                          {failed.map((k) => (
                            <div key={k.id} className="ez-sub err-text cx-indent">
                              {t('ez.keyFailedWhy', { name: k.name, reason: k.reason })}
                            </div>
                          ))}
                          <div className="ez-row cx-actions cx-indent">{action(s)}</div>
                        </>
                      )}
                      {s.id === 'herdr' && <div className="cx-indent">{harnessLink}</div>}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {off.length + presets.length > 0 && (
            <section>
              <Label>{t('cx.ready', { n: off.length + presets.length })}</Label>
              <div className="ez-src-grid">
                {off.map((s) => {
                  const info = sourceInfo()[s.id] ?? { title: s.id, desc: '' };
                  const keyFail = s.id === 'api-key' && failed.length > 0;
                  return (
                    <div key={s.id} className={`card ez-src ${sourceTags(s.id).includes('beta') ? 'cx-beta' : ''}`} title={info.tip}>
                      {nameRow(s.id, info.title, keyFail ? <StatusPill tone="err">{t('ez.keyFailed')}</StatusPill> : <span className="ez-dim">{missingWord(s)}</span>)}
                      {keyFail ? (
                        <>
                          {failed.map((k) => (
                            <div key={k.id} className="ez-sub err-text">
                              {t('ez.keyFailedWhy', { name: k.name, reason: k.reason })}
                            </div>
                          ))}
                          <div className="ez-dim">{t('ez.keyFailedHint')}</div>
                        </>
                      ) : (
                        <div className="ez-sub">{info.desc}</div>
                      )}
                      <div className="ez-row cx-actions">
                        {action(s)}
                        {s.id === 'herdr' && harnessLink}
                      </div>
                    </div>
                  );
                })}
                {presets.map((p) => (
                  <div key={p.id} className="card ez-src">
                    <div className="ez-row cx-head">
                      <KindTile kind={p.kind} size={30} label={kindName(p.kind)} />
                      <div className="ez-grow cx-name">
                        <b className="ez-ell">{p.name}</b>
                        {p.kind === 'local' && (
                          <span className="cx-tags">
                            <ConnTagChip tag="nokey" />
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="ez-sub">{presetDesc(p.id)}</div>
                    <div>
                      <button type="button" className="btn sm" onClick={() => setKeyOpen(p.id)}>
                        {t(p.kind === 'local' ? 'ez.presetConnect' : 'ez.keyAddShort')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          {soon.length > 0 && (
            <section>
              <Label>{t('cx.soon')}</Label>
              <ul className="cx-soon">
                {soon.map((x) => (
                  <li key={x.name} className="cx-soon-chip" tabIndex={0} title={t('tag.soonTip')}>
                    <KindTile kind={x.kind} size={20} label={kindName(x.kind)} />
                    <span>{x.name}</span>
                    {x.observe && <ConnTagChip tag="observe" />}
                    <ConnTagChip tag="soon" />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="card cx-request">
            <span className="cx-request-plus" aria-hidden>
              +
            </span>
            <div className="ez-grow">
              <b>{t('cx.requestTitle')}</b>
              <div className="ez-sub">{t('cx.requestBody')}</div>
            </div>
            <a className="btn primary" href={REQUEST_CONNECTOR_URL} target="_blank" rel="noopener noreferrer">
              {t('cx.request')} ↗
            </a>
          </div>

          <More screen="connections-keys" title={t('ez.keysMore', { n: keys.list.length })}>
            <ApiKeyList list={keys.list} agents={agents} onChanged={() => void keys.load()} />
            <div>
              <button type="button" className="btn sm" onClick={() => setKeyOpen(true)}>
                {t('ez.keyAddShort')}
              </button>
            </div>
          </More>

          <More screen="connections-webhook" title={t('ez.webhookMore')}>
            <p className="ez-sub">{tRich('src.webhookP')}</p>
            <div className="code-block">
              <div className="code-actions">
                <CopyButton text={curl} />
              </div>
              <pre>{curl}</pre>
            </div>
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
          </More>

          {/* 팀 기능(ee)이 켜졌을 때만 */}
          {serverInfo?.ee && <License />}
        </div>

        <aside className="card ez-hook" aria-labelledby="ez-hook-title">
          {live ? (
            <div className="ez-row">
              <StatusPill tone="done">{t('ez.hookOn')}</StatusPill>
            </div>
          ) : (
            <>
              <div className="ez-row">
                <b id="ez-hook-title" className="ez-grow ez-hook-title">
                  {t('src.hookTitle')}
                </b>
                <span className="ez-chip ez-chip-good">{t('src.recommended')}</span>
              </div>
              <p className="ez-sub">{t('ez.hookWhy')}</p>
              <ol className="ez-steps">
                <li>
                  {/* 단계 번호는 상태 기호가 아니라 글자 그대로 (1번만 지금 단계 색) */}
                  <span className="sdot" style={{ '--c': 'var(--st-work)' } as CSSProperties} aria-hidden>
                    1
                  </span>
                  <span>{t('ez.hookStep1')}</span>
                </li>
                <li>
                  <span className="sdot ez-step-n" aria-hidden>
                    2
                  </span>
                  <span>{tRich('ez.hookStep2')}</span>
                </li>
                <li>
                  <span className="sdot ez-step-n" aria-hidden>
                    3
                  </span>
                  <span>{t('ez.hookStep3')}</span>
                </li>
              </ol>
              <div className="ez-row">
                <CopyButton text={snippet} className="btn primary ez-grow" label={t('ez.hookCopy')} />
                <button type="button" className="btn" aria-expanded={code} onClick={() => setCode((v) => !v)}>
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
            </>
          )}
        </aside>
      </div>

      {keyOpen && (
        <ApiKeyDialog
          initialPreset={keyOpen}
          onClose={() => setKeyOpen(false)}
          onSaved={(m) => {
            setKeyMsg(m);
            void keys.load();
            void load();
          }}
        />
      )}
      {rescan.toast}
    </section>
  );
}
