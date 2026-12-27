import { useCallback, useEffect, useState } from 'react';
import type { SourceStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { AGENT_EVENT_FIELDS, claudeHookSnippet, serverOrigin, webhookCurlExample } from './hookSnippet.ts';
import { useServerInfo } from '../hooks.ts';
import { ApiKeys } from './ApiKeys.tsx';

const REFRESH_MS = 10_000;

const SOURCE_INFO: Record<string, { title: string; desc: string }> = {
  'claude-code': { title: 'Claude Code', desc: '~/.claude/projects 트랜스크립트를 읽어 세션마다 캐릭터를 만듭니다.' },
  codex: { title: 'Codex', desc: '~/.codex/sessions 세션 기록을 읽습니다.' },
  herdr: { title: 'herdr', desc: 'herdr pane의 에이전트 상태(작업 중·승인 대기)와 pane 이름을 3초마다 읽습니다.' },
  ollama: { title: 'Ollama', desc: '로컬 Ollama(/api/ps)에서 로드된 모델을 5초마다 확인합니다.' },
  'api-key': { title: 'API 키', desc: '아래에 등록한 키의 연결 상태. 키는 ~/.oh-my-agents/config.json에만 저장됩니다.' },
  webhook: { title: '웹훅', desc: 'POST /api/events · /api/hooks/claude 로 들어오는 이벤트.' },
};

/** 카드에 덧붙일 한 줄 (어댑터별 info) */
function infoLine(s: SourceStatus): string | undefined {
  const info = s.info ?? {};
  if (s.id === 'herdr' && typeof info.panes === 'number') return `pane ${info.panes}개`;
  if (s.id === 'ollama' && typeof info.host === 'string') return `${info.host} · 모델 ${String(info.models ?? 0)}개`;
  if (s.id === 'ollama' && !s.detected) return 'Ollama가 실행 중이 아닙니다 (서버 시작 때 확인)';
  if (s.id === 'herdr' && !s.detected) return 'herdr를 찾지 못했습니다 (PATH 또는 HERDR_BIN_PATH)';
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
      setError(`감지 결과를 가져오지 못했습니다 (${e instanceof Error ? e.message : String(e)})`);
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
  const server = serverOrigin(useServerInfo()?.port);
  const snippet = claudeHookSnippet(server);
  const curl = webhookCurlExample(server);

  return (
    <section className="view view-scroll">
      <BackBar title="연결" />

      <div className="conn-section">
        <div className="section-head">
          <h2>자동 감지</h2>
          <button className="btn ghost" onClick={() => void load()} disabled={loading}>
            {loading ? '확인 중…' : '새로고침'}
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}
        <div className="source-cards">
          {(sources ?? []).map((s) => {
            const info = SOURCE_INFO[s.id] ?? { title: s.id, desc: '' };
            const n = countBySource(s.id);
            return (
              <div key={s.id} className="card source-card">
                <div className="source-title">{info.title}</div>
                <div className="badges">
                  <span className={`pill ${s.detected ? 'ok' : 'off'}`}>{s.detected ? '감지됨' : '없음'}</span>
                  <span className={`pill ${s.running ? 'ok' : 'off'}`}>{s.running ? '실행 중' : '멈춤'}</span>
                </div>
                <div className="source-count">
                  에이전트 <b>{n}</b>
                </div>
                {infoLine(s) && <div className="small">{infoLine(s)}</div>}
                <p className="muted small">{info.desc}</p>
              </div>
            );
          })}
          {sources === null && !error && <p className="muted">확인 중…</p>}
        </div>
      </div>

      <div className="conn-section">
        <div className="section-head">
          <h2>
            Claude Code 훅 연결 <span className="pill ok">권장</span>
          </h2>
        </div>
        <p>
          트랜스크립트 감시만으로도 보이지만, 훅을 연결하면 상태가 즉시 바뀌고 <b>권한 요청 같은 "사용자 대기"</b>도 잡힙니다.
          아래 내용을 <code>~/.claude/settings.json</code>에 직접 붙여 넣으세요. 이미 <code>"hooks"</code>가 있으면 이벤트별
          배열에 항목을 추가하면 됩니다. <b>앱은 사용자 설정 파일을 고치지 않습니다.</b>
        </p>
        <p className="muted small">
          각 훅은 이벤트를 <code>POST /api/hooks/claude</code>로 보내고, 2초 안에 응답이 없거나 서버가 꺼져 있어도 무시합니다(
          <code>|| true</code>) — Claude Code를 막지 않습니다.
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
          <h2>웹훅 (어떤 AI든)</h2>
        </div>
        <p>
          스크립트·다른 에이전트·MCP 서버 등 무엇이든 <code>POST /api/events</code>로 상태를 보낼 수 있습니다. 이벤트 하나 또는
          배열을 받습니다.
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
              <th>필드</th>
              <th>타입</th>
              <th>필수</th>
              <th>설명</th>
            </tr>
          </thead>
          <tbody>
            {AGENT_EVENT_FIELDS.map((f) => (
              <tr key={f.name}>
                <td className="mono">{f.name}</td>
                <td className="mono muted">{f.type}</td>
                <td>{f.required ? '필수' : ''}</td>
                <td>{f.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ApiKeys />
    </section>
  );
}
