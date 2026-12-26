import type { AgentEvent, SourceStatus } from '@oma/shared';
import type { Adapter } from './types.ts';
import { ClaudeCodeAdapter } from './claudeCode.ts';
import { CodexAdapter } from './codex.ts';
import { HerdrAdapter } from './herdr.ts';
import { OllamaAdapter } from './ollama.ts';
import type { SessionActivity } from '../git/sessionWork.ts';

export type { SourceStatus } from '@oma/shared';

export interface DefaultAdapters {
  claude: ClaudeCodeAdapter;
  codex: CodexAdapter;
  herdr: HerdrAdapter;
  ollama: OllamaAdapter;
  list: Adapter[];
}

/**
 * 기본 어댑터들. 새 연결 방식은 여기에 하나 추가한다. (API 키 어댑터는 연결 저장소가 필요해 index.ts에서 붙인다)
 * herdr가 살아 있는 세션을 보면 트랜스크립트 어댑터에게 그 세션 파일을 읽으라고 알린다 (서로 import하지 않게 여기서 연결).
 */
export function createDefaultAdapters(opts: { onWork?: (agentId: string, activity: SessionActivity, cwd: string | undefined) => void } = {}): DefaultAdapters {
  const claude = new ClaudeCodeAdapter(opts.onWork ? { onWork: opts.onWork } : {});
  const codex = new CodexAdapter();
  const herdr = new HerdrAdapter({
    onSession: (agent, sessionId) => {
      if (agent === 'claude') void claude.ensureSession(sessionId);
      else if (agent === 'codex') void codex.ensureSession(sessionId);
    },
    onSessionEnd: (agent, sessionId) => {
      if (agent === 'claude') claude.endSession(sessionId);
    },
  });
  const ollama = new OllamaAdapter();
  return { claude, codex, herdr, ollama, list: [claude, codex, herdr, ollama] };
}

export function defaultAdapters(): Adapter[] {
  return createDefaultAdapters().list;
}

/** 어댑터들을 감지·시작·종료하고 상태를 알려 준다. */
export class AdapterRegistry {
  private readonly status = new Map<string, SourceStatus>();

  constructor(private readonly adapters: Adapter[] = defaultAdapters()) {
    for (const a of adapters) this.status.set(a.id, { id: a.id, detected: false, running: false });
  }

  /** detect()가 true인 어댑터만 시작한다. 하나가 실패해도 나머지는 계속. */
  async startAll(emit: (e: AgentEvent) => void, onError?: (id: string, err: unknown) => void): Promise<void> {
    await Promise.all(
      this.adapters.map(async (a) => {
        const st = this.status.get(a.id)!;
        try {
          st.detected = await a.detect();
          if (!st.detected) return;
          st.running = true; // 초기 읽기 중에도 이벤트를 내므로 시작 시점부터 running
          await a.start(emit);
        } catch (err) {
          st.running = false;
          onError?.(a.id, err);
        }
      }),
    );
  }

  async stopAll(): Promise<void> {
    await Promise.all(
      this.adapters.map(async (a) => {
        const st = this.status.get(a.id)!;
        if (!st.running) return;
        try {
          await a.stop();
        } finally {
          st.running = false;
        }
      }),
    );
  }

  list(): SourceStatus[] {
    return this.adapters.map((a) => {
      const st = { ...this.status.get(a.id)! };
      if (st.running && a.sourceInfo) st.info = a.sourceInfo();
      return st;
    });
  }
}
