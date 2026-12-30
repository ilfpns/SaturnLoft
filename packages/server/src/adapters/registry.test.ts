import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '@oma/shared';
import { AdapterRegistry } from './index.ts';
import { ClaudeCodeAdapter } from './claudeCode.ts';
import { CodexAdapter } from './codex.ts';
import type { Adapter } from './types.ts';

function fake(id: string, detect: () => Promise<boolean>, start: () => void = () => {}) {
  const a = { id, detect, start: vi.fn(start), stop: vi.fn() };
  return a satisfies Adapter;
}

describe('AdapterRegistry re-detection', () => {
  let home: string | undefined;
  let registry: AdapterRegistry | undefined;
  afterEach(async () => {
    await registry?.stopAll();
    if (home) await rm(home, { recursive: true, force: true });
    registry = undefined;
    home = undefined;
  });

  it('starts an adapter that becomes available after startAll', async () => {
    let present = false;
    const a = fake('late', async () => present);
    registry = new AdapterRegistry([a], { redetectMs: 0 });
    await registry.startAll(() => {});
    expect(a.start).not.toHaveBeenCalled();
    expect(registry.list()).toEqual([{ id: 'late', detected: false, running: false }]);

    present = true;
    await registry.redetect();
    expect(a.start).toHaveBeenCalledTimes(1);
    expect(registry.list()).toEqual([{ id: 'late', detected: true, running: true }]);

    // 이미 도는 어댑터는 다시 시작하지 않는다
    await registry.redetect();
    expect(a.start).toHaveBeenCalledTimes(1);
  });

  it('does not retry an adapter whose start threw', async () => {
    const onError = vi.fn();
    const a = fake('bad', async () => true, () => {
      throw new Error('boom');
    });
    registry = new AdapterRegistry([a], { redetectMs: 0 });
    await registry.startAll(() => {}, onError);
    await registry.redetect();
    expect(a.start).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(registry.list()[0]).toMatchObject({ detected: true, running: false });
  });

  it('re-detects on a timer and stops after stopAll', async () => {
    vi.useFakeTimers();
    try {
      let present = false;
      const a = fake('timer', async () => present);
      registry = new AdapterRegistry([a], { redetectMs: 1000 });
      await registry.startAll(() => {});
      present = true;
      await registry.stopAll();
      await vi.advanceTimersByTimeAsync(3000);
      expect(a.start).not.toHaveBeenCalled();

      registry = new AdapterRegistry([a], { redetectMs: 1000 });
      await registry.startAll(() => {}); // present → 바로 시작
      expect(a.start).toHaveBeenCalledTimes(1);

      let later = false;
      const b = fake('later', async () => later);
      const r2 = new AdapterRegistry([b], { redetectMs: 1000 });
      await r2.startAll(() => {});
      later = true;
      await vi.advanceTimersByTimeAsync(1000);
      expect(b.start).toHaveBeenCalledTimes(1);
      await r2.stopAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('picks up Claude Code and Codex folders created after server start (temp HOME)', async () => {
    home = await mkdtemp(join(tmpdir(), 'oma-home-'));
    const ccRoot = join(home, '.claude', 'projects');
    const cxRoot = join(home, '.codex', 'sessions');
    const T = Date.now();
    const claude = new ClaudeCodeAdapter({ root: ccRoot, usePolling: true });
    const codex = new CodexAdapter({ root: cxRoot, usePolling: true });
    const events: AgentEvent[] = [];
    registry = new AdapterRegistry([claude, codex], { redetectMs: 0 });
    await registry.startAll((e) => events.push(e));
    expect(registry.list().map((s) => s.running)).toEqual([false, false]);

    // 서버가 뜬 뒤에 Claude Code를 처음 실행 → ~/.claude/projects/<proj>/<id>.jsonl
    const proj = join(ccRoot, '-tmp-demo');
    await mkdir(proj, { recursive: true });
    const line = { type: 'user', timestamp: new Date(T).toISOString(), cwd: '/tmp/demo', sessionId: 's1', message: { role: 'user', content: 'hi' } };
    await writeFile(join(proj, 's1.jsonl'), JSON.stringify(line) + '\n');
    await mkdir(cxRoot, { recursive: true });

    await registry.redetect();
    expect(registry.list().map((s) => s.running)).toEqual([true, true]);
    await vi.waitFor(() => expect(events.some((e) => e.agentId === 'cc:s1')).toBe(true));
  });
});

describe('qa-23 M2: a started adapter that stops answering is not "running"', () => {
  it('herdr server stops → /api/sources herdr running:false; back → true', async () => {
    const { HerdrAdapter } = await import('./herdr.ts');
    let up = true;
    const herdr = new HerdrAdapter({ run: async () => (up ? { result: { agents: [] } } : Promise.reject(new Error('server_not_running'))), intervalMs: 60_000 });
    const registry = new AdapterRegistry([herdr], { redetectMs: 0 });
    await registry.startAll(() => undefined);
    expect(registry.list()[0]).toMatchObject({ id: 'herdr', running: true });
    up = false;
    await herdr.poll(() => undefined);
    expect(registry.list()[0]).toMatchObject({ id: 'herdr', detected: true, running: false });
    up = true;
    await herdr.poll(() => undefined);
    expect(registry.list()[0]).toMatchObject({ running: true });
    await registry.stopAll();
  });
});
