import { useCallback, useEffect, useState } from 'react';
import type { SourceStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { agentEventFields, claudeHookSnippet, pageServerPort, serverOrigin, webhookCurlExample } from './hookSnippet.ts';
import { useServerInfo } from '../hooks.ts';
import { ApiKeys } from './ApiKeys.tsx';
import { License } from './License.tsx';
import { t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';

const REFRESH_MS = 10_000;

const sourceInfo = (): Record<string, { title: string; desc: string }> => ({
  'claude-code': { title: 'Claude Code', desc: t('src.claudeDesc') },
  codex: { title: 'Codex', desc: t('src.codexDesc') },
  herdr: { title: 'herdr', desc: t('src.herdrDesc') },
  ollama: { title: 'Ollama', desc: t('src.ollamaDesc') },
  'api-key': { title: t('keys.apiKey'), desc: t('src.apiDesc') },
  webhook: { title: t('src.webhook'), desc: t('src.webhookDesc') },
});

/** 카드에 덧붙일 한 줄 (어댑터별 info) */
function infoLine(s: SourceStatus): string | undefined {
  const info = s.info ?? {};
  if (s.id === 'herdr' && typeof info.panes === 'number') return t('src.panes', { n: info.panes });
  if (s.id === 'ollama' && typeof info.host === 'string') return t('src.ollamaModels', { host: info.host, n: String(info.models ?? 0) });
  if (s.id === 'ollama' && !s.detected) return t('src.ollamaOff');
  if (s.id === 'herdr' && !s.detected) return t('src.herdrMissing');
  return undefined;
}

/** 이 source 카드에 해당하는 에이전트 source 값 */
const AGENT_SOURCE_OF: Record<string, string> = { 'api-key': 'api' };

export function Connections() {
  const agents = useStore((s) => s.agents);
  const [sources, setSources] = useState<SourceStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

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

  return (
    <section className="view view-scroll">
      <BackBar title={t('tab.connections')} />

      <div className="conn-section">
        <div className="section-head">
          <h2>{t('src.autoDetect')}</h2>
          <button className="btn ghost" onClick={() => void load()} disabled={loading}>
            {loading ? t('common.checking') : t('common.reload')}
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}
        <div className="source-cards">
          {(sources ?? []).map((s) => {
            const info = sourceInfo()[s.id] ?? { title: s.id, desc: '' };
            const n = countBySource(s.id);
            return (
              <div key={s.id} className="card source-card">
                <div className="source-title">{info.title}</div>
                <div className="badges">
                  <span className={`pill ${s.detected ? 'ok' : 'off'}`}>{s.detected ? t('src.detected') : t('src.notDetected')}</span>
                  <span className={`pill ${s.running ? 'ok' : 'off'}`}>{s.running ? t('src.running') : t('src.stopped')}</span>
                </div>
                <div className="source-count">
                  {t('dash.kpiAgents')} <b>{n}</b>
                </div>
                {infoLine(s) && <div className="small">{infoLine(s)}</div>}
                <p className="muted small">{info.desc}</p>
              </div>
            );
          })}
          {sources === null && !error && <p className="muted">{t('common.checking')}</p>}
        </div>
      </div>

      <div className="conn-section">
        <div className="section-head">
          <h2>
            {t('src.hookTitle')} <span className="pill ok">{t('src.recommended')}</span>
          </h2>
        </div>
        <p>
          {tRich('src.hookP')}
        </p>
        <p className="muted small">
          {tRich('src.hookNote')}
        </p>
        <div className="code-block">
          <div className="code-actions">
            <CopyButton text={snippet} />
          </div>
          <pre>{snippet}</pre>
        </div>
      </div>

      <div className="conn-section">
        <div className="section-head">
          <h2>{t('src.webhookTitle')}</h2>
        </div>
        <p>
          {tRich('src.webhookP')}
        </p>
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
      </div>

      <ApiKeys />
      {/* 팀 기능(ee)이 켜졌을 때만 */}
      {serverInfo?.ee && <License />}
    </section>
  );
}
