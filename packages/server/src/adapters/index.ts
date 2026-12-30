import type { AgentEvent, SourceStatus } from '@oma/shared';
import type { Adapter } from './types.ts';
import { ClaudeCodeAdapter } from './claudeCode.ts';
import { CodexAdapter } from './codex.ts';
import { GeminiCliAdapter } from './geminiCli.ts';
import { HerdrAdapter } from './herdr.ts';
import { OllamaAdapter } from './ollama.ts';
import type { SessionActivity } from '../git/sessionWork.ts';

export type { SourceStatus } from '@oma/shared';

export interface DefaultAdapters {
  claude: ClaudeCodeAdapter;
  codex: CodexAdapter;
  gemini: GeminiCliAdapter;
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
  const gemini = new GeminiCliAdapter();
  const ollama = new OllamaAdapter();
  return { claude, codex, gemini, herdr, ollama, list: [claude, codex, gemini, herdr, ollama] };
}

export function defaultAdapters(): Adapter[] {
  return createDefaultAdapters().list;
}

/** 어댑터들을 감지·시작·종료하고 상태를 알려 준다. */
export class AdapterRegistry {
  private readonly status = new Map<string, SourceStatus>();
  private readonly redetectMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private emit: ((e: AgentEvent) => void) | undefined;
  private onError: ((id: string, err: unknown) => void) | undefined;
  private readonly busy = new Set<string>();
  /** 감지·시작 중 예외가 난 어댑터: 같은 오류를 주기마다 다시 찍지 않게 재감지에서 뺀다 */
  private readonly failed = new Set<string>();
  private stopped = false;

  constructor(
    private readonly adapters: Adapter[] = defaultAdapters(),
    opts: { redetectMs?: number } = {},
  ) {
    for (const a of adapters) this.status.set(a.id, { id: a.id, detected: false, running: false });
    this.redetectMs = opts.redetectMs ?? 5000;
  }

  /**
   * detect()가 true인 어댑터만 시작한다. 하나가 실패해도 나머지는 계속.
   * 시작 때 못 찾은 어댑터는 주기적으로 다시 감지한다 (서버 뒤에 Claude Code를 처음 깔아 ~/.claude/projects가 생기는 경우 등).
   */
  async startAll(emit: (e: AgentEvent) => void, onError?: (id: string, err: unknown) => void): Promise<void> {
    this.emit = emit;
    this.onError = onError;
    this.stopped = false;
    await Promise.all(this.adapters.map((a) => this.tryStart(a)));
    if (this.redetectMs > 0 && !this.timer && !this.stopped) {
      this.timer = setInterval(() => void this.redetect(), this.redetectMs);
      this.timer.unref?.();
    }
  }

  /** 아직 감지되지 않은 어댑터만 다시 감지해 시작한다. (시작하다 실패한 어댑터는 다시 시도하지 않는다) */
  async redetect(): Promise<void> {
    if (this.stopped || !this.emit) return;
    await Promise.all(this.adapters.filter((a) => !this.status.get(a.id)!.detected && !this.failed.has(a.id)).map((a) => this.tryStart(a)));
  }

  private async tryStart(a: Adapter): Promise<void> {
    const emit = this.emit;
    if (!emit || this.busy.has(a.id)) return;
    const st = this.status.get(a.id)!;
    this.busy.add(a.id);
    try {
      const found = await a.detect();
      if (!found || this.stopped) return;
      st.detected = true;
      st.running = true; // 초기 읽기 중에도 이벤트를 내므로 시작 시점부터 running
      await a.start(emit);
    } catch (err) {
      st.running = false;
      this.failed.add(a.id);
      this.onError?.(a.id, err);
    } finally {
      this.busy.delete(a.id);
    }
  }

  async stopAll(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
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
      if (st.running && a.healthy && !a.healthy()) st.running = false;
      if (st.running && a.sourceInfo) st.info = a.sourceInfo();
      return st;
    });
  }
}
