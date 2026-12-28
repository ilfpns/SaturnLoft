import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import type { AgentState, ConnectionInfo, SourceStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { guardedFetch } from '../api.ts';
import { BackBar } from '../components/BackBar.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { HERDR_URL } from '../components/HerdrStatus.tsx';
import { Label, More, Notice, StatusPill } from '../components/ui.tsx';
import { hooksLive } from '../easy.ts';
import { agentEventFields, claudeHookSnippet, pageServerPort, serverOrigin, webhookCurlExample } from './hookSnippet.ts';
import { useServerInfo } from '../hooks.ts';
import { ApiKeyDialog, ApiKeyList, useApiKeys } from './ApiKeys.tsx';
import { License } from './License.tsx';
import { detailText, t } from '../i18n/index.ts';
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

/** 카드에 덧붙일 한 줄 (어댑터별 info) */
function infoLine(s: SourceStatus): string | undefined {
  const info = s.info ?? {};
  if (s.id === 'herdr' && typeof info.panes === 'number') return t('src.panes', { n: info.panes });
  if (s.id === 'ollama' && typeof info.host === 'string') return t('src.ollamaModels', { host: info.host, n: String(info.models ?? 0) });
  return undefined;
}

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

/** API 키 카드가 연결됨인가: 키가 있고, 확인이 실패한 키가 하나도 없을 때만 (qa-8 P1-2) */
export const apiKeysConnected = (list: readonly ConnectionInfo[], agents: Record<string, AgentState>): boolean => list.length > 0 && failedKeys(list, agents).length === 0;

/** 이 source 카드에 해당하는 에이전트 source 값 */
const AGENT_SOURCE_OF: Record<string, string> = { 'api-key': 'api' };

export function Connections() {
  const agents = useStore((s) => s.agents);
  const [sources, setSources] = useState<SourceStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyMsg, setKeyMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [code, setCode] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const keys = useApiKeys();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/sources');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSources((await res.json()) as SourceStatus[]);
      setError(null);
    } catch (e) {
      setError(t('src.loadFailed', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setLoading(false);
    }
  }, []);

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
  const on = all.filter(connected);
  const off = all.filter((s) => !connected(s));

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

  return (
    <section className="view view-scroll ez-page">
      <BackBar title={t('tab.connections')} sub={t('ez.connSub')}>
        <button className="btn" onClick={() => void load()} disabled={loading}>
          {loading ? t('common.checking') : t('ez.findAgain')}
        </button>
      </BackBar>

      {error && <Notice tone="err" title={<b>{error}</b>} action={<button className="btn sm" onClick={() => void load()}>{t('common.retry')}</button>} />}
      {keyMsg && <Notice tone={keyMsg.ok ? 'done' : 'wait'} glyph={keyMsg.ok ? 'done' : 'err'} title={keyMsg.text} action={<button className="btn sm quiet" onClick={() => setKeyMsg(null)}>{t('common.close')}</button>} />}

      <div className="ez-conn">
        <div className="ez-conn-main">
          {sources === null && !error && <p className="muted">{t('common.checking')}</p>}
          {on.length > 0 && (
            <section>
              <Label>{t('ez.connOn', { n: on.length })}</Label>
              <div className="ez-src-grid">
                {on.map((s) => {
                  const info = sourceInfo()[s.id] ?? { title: s.id, desc: '' };
                  const n = s.id === 'api-key' ? keys.list.length : countBySource(s.id);
                  return (
                    <div key={s.id} className="card ez-src" title={info.tip}>
                      <div className="ez-row">
                        <b className="ez-grow">{info.title}</b>
                        <StatusPill tone="done">{t('src.detected')}</StatusPill>
                      </div>
                      <div className="ez-sub">{s.id === 'api-key' ? t('ez.keysN', { n }) : t('ez.agentsN', { n })}</div>
                      {infoLine(s) && <div className="ez-dim">{infoLine(s)}</div>}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {off.length > 0 && (
            <section>
              <Label>{t('ez.connOff', { n: off.length })}</Label>
              <div className="ez-src-grid">
                {off.map((s) => {
                  const info = sourceInfo()[s.id] ?? { title: s.id, desc: '' };
                  const keyFail = s.id === 'api-key' && failed.length > 0;
                  return (
                    <div key={s.id} className="card ez-src" title={info.tip}>
                      <div className="ez-row">
                        <b className="ez-grow">{info.title}</b>
                        {keyFail ? <StatusPill tone="err">{t('ez.keyFailed')}</StatusPill> : <span className="ez-dim">{missingWord(s)}</span>}
                      </div>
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
                      <div>{action(s)}</div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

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
          onClose={() => setKeyOpen(false)}
          onSaved={(m) => {
            setKeyMsg(m);
            void keys.load();
            void load();
          }}
        />
      )}
    </section>
  );
}
