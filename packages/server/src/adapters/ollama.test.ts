import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@oma/shared';
import { OllamaAdapter, parseOllamaPs, SERVER_AGENT } from './ollama.ts';

/** 차례대로 응답하는 가짜 fetch. null이면 연결 실패. */
function fakeFetch(responses: (unknown | null)[]) {
  const urls: string[] = [];
  let i = 0;
  const fn = (async (url: string | URL | Request) => {
    urls.push(String(url));
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r === null) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, urls };
}

describe('parseOllamaPs', () => {
  it('reads model names', () => {
    expect(parseOllamaPs({ models: [{ name: 'llama3:8b' }, { model: 'qwen2' }, { name: 'llama3:8b' }] })).toEqual(['llama3:8b', 'qwen2']);
    expect(parseOllamaPs({})).toEqual([]);
  });
});

describe('OllamaAdapter', () => {
  it('server with no models → ollama:server; models → one agent each; unreachable → offline', async () => {
    const { fn, urls } = fakeFetch([{ models: [] }, { models: [{ name: 'llama3' }, { name: 'qwen2' }] }, { models: [{ name: 'llama3' }] }, null]);
    const a = new OllamaAdapter({ host: '127.0.0.1:11434', fetch: fn, now: () => 1 });
    const events: AgentEvent[] = [];
    const emit = (e: AgentEvent) => events.push(e);

    await a.poll(emit);
    expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual([`${SERVER_AGENT}:idle`]);
    expect(urls[0]).toBe('http://127.0.0.1:11434/api/ps');

    events.length = 0;
    await a.poll(emit);
    expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual(['ollama:llama3:idle', 'ollama:qwen2:idle', `${SERVER_AGENT}:offline`]);
    expect(events[0]).toMatchObject({ source: 'ollama', name: 'llama3' });

    events.length = 0;
    await a.poll(emit);
    expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual(['ollama:qwen2:offline']);

    events.length = 0;
    await a.poll(emit);
    expect(events.map((e) => `${e.agentId}:${e.kind}`)).toEqual(['ollama:llama3:offline']);
    expect(events[0]!.detail).toBe('Ollama 응답 없음');
  });

  it('does not repeat events while nothing changes', async () => {
    const { fn } = fakeFetch([{ models: [] }]);
    const a = new OllamaAdapter({ fetch: fn });
    const events: AgentEvent[] = [];
    await a.poll((e) => events.push(e));
    await a.poll((e) => events.push(e));
    expect(events).toHaveLength(1);
  });

  it('detect() follows reachability', async () => {
    expect(await new OllamaAdapter({ fetch: fakeFetch([null]).fn }).detect()).toBe(false);
    expect(await new OllamaAdapter({ fetch: fakeFetch([{ models: [] }]).fn }).detect()).toBe(true);
  });
});
