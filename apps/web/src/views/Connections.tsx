import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../store.ts';
import { BackBar } from '../components/BackBar.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { AGENT_EVENT_FIELDS, claudeHookSnippet, webhookCurlExample } from './hookSnippet.ts';

interface SourceStatus {
  id: string;
  detected: boolean;
  running: boolean;
}

const REFRESH_MS = 10_000;

const SOURCE_INFO: Record<string, { title: string; desc: string }> = {
  'claude-code': { title: 'Claude Code', desc: '~/.claude/projects 트랜스크립트를 읽어 세션마다 캐릭터를 만듭니다.' },
  codex: { title: 'Codex', desc: '~/.codex/sessions 세션 기록을 읽습니다.' },
  webhook: { title: '웹훅', desc: 'POST /api/events · /api/hooks/claude 로 들어오는 이벤트.' },
};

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

  const countBySource = (id: string) => Object.values(agents).filter((a) => a.source === id).length;
  const snippet = claudeHookSnippet();
  const curl = webhookCurlExample();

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

      <div className="conn-section">
        <div className="section-head">
          <h2>API 키 · Ollama</h2>
        </div>
        <div className="source-cards">
          <div className="card source-card disabled">
            <div className="source-title">API 키 (Anthropic · OpenAI …)</div>
            <span className="pill off">다음 단계에서 지원</span>
            <p className="muted small">키를 등록하면 연결을 확인하고 대기 중 캐릭터를 만듭니다. 키는 ~/.oh-my-agents/config.json에만 저장됩니다.</p>
          </div>
          <div className="card source-card disabled">
            <div className="source-title">Ollama</div>
            <span className="pill off">다음 단계에서 지원</span>
            <p className="muted small">localhost:11434에서 실행 중인 모델을 감지합니다.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
