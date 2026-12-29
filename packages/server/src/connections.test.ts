import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '@oma/shared';
import { ConnectionStore, defaultConfigPath, maskKey, parseConnectionInput, toInfo, type Connection } from './connections.ts';
import { ApiKeyAdapter, LlmClient, ping, pingRequest } from './adapters/apiKey.ts';

const KEY = 'sk-ant-api03-SECRETSECRETSECRET-abcd';
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'oma-config-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function fakeFetch(status: number, body: unknown = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), ...(init ? { init } : {}) });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fn, calls };
}
const failingFetch = (async () => {
  throw new TypeError(`fetch failed for https://x/?key=${KEY}`);
}) as typeof fetch;

describe('ConnectionStore', () => {
  it('saves to the configured path with 0700 dir / 0600 file, and masks keys', async () => {
    const path = join(dir, 'nested', 'config.json');
    const store = new ConnectionStore(path);
    const c = await store.add({ provider: 'anthropic', name: 'Claude API', apiKey: KEY, model: 'claude-sonnet-4-5' });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, 'nested'))).mode & 0o777).toBe(0o700);
    const onDisk = JSON.parse(await readFile(path, 'utf8')) as { connections: Connection[] };
    expect(onDisk.connections[0]).toMatchObject({ id: c.id, apiKey: KEY });

    const info = toInfo(c);
    expect(info.apiKeyMasked).toBe('sk-...abcd');
    expect(JSON.stringify(info)).not.toContain('SECRET');

    // 새 인스턴스로 다시 읽기 + 삭제
    const again = new ConnectionStore(path);
    expect((await again.list()).map((x) => x.id)).toEqual([c.id]);
    expect(await again.remove(c.id)).toBe(true);
    expect(await again.remove(c.id)).toBe(false);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('saves through a fresh unique temp file (wx, 0600): never writes through a planted temp path, leaves no temp files', async () => {
    const path = join(dir, 'config.json');
    // the old predictable temp name as a symlink to another file must not be followed
    const victim = join(dir, 'victim.txt');
    await writeFile(victim, 'keep');
    await symlink(victim, `${path}.${process.pid}.tmp`);
    const store = new ConnectionStore(path);
    // concurrent saves don't collide on one temp name
    await Promise.all([1, 2, 3].map((i) => store.add({ provider: 'openai', name: `o${i}`, apiKey: 'sk-1234567890abcd', model: 'gpt' })));
    expect(await readFile(victim, 'utf8')).toBe('keep');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8'))).toHaveProperty('connections');
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp') && f !== `config.json.${process.pid}.tmp`)).toEqual([]);
  });

  it('missing file = no connections; OMA_CONFIG overrides the path', async () => {
    expect(await new ConnectionStore(join(dir, 'none.json')).list()).toEqual([]);
    expect(defaultConfigPath({ OMA_CONFIG: '/tmp/x.json' })).toBe('/tmp/x.json');
    expect(defaultConfigPath({})).toMatch(/\.oh-my-agents\/config\.json$/);
  });

  it('reads pricing overrides from config.json and keeps them when saving connections', async () => {
    const path = join(dir, 'config.json');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path, JSON.stringify({ connections: [], pricing: { 'claude-opus-5-5': { input: 3, output: 15, cacheRead: 0.3, context: 1000000 } } }));
    const store = new ConnectionStore(path);
    expect(await store.pricing()).toEqual({ 'claude-opus-5-5': { input: 3, output: 15, cacheRead: 0.3, context: 1000000 } });
    await store.add({ provider: 'openai', name: 'o', apiKey: 'sk-1234567890abcd', model: 'gpt' });
    const onDisk = JSON.parse(await readFile(path, 'utf8')) as { pricing?: unknown };
    expect(onDisk.pricing).toBeTruthy();
    expect(await new ConnectionStore(join(dir, 'none.json')).pricing()).toEqual({});
  });

  it('maskKey hides short keys entirely', () => {
    expect(maskKey('short')).toBe('••••');
    expect(maskKey('sk-proj-1234567890wxyz')).toBe('sk-...wxyz');
  });

  it('validates input', () => {
    // 오류는 메시지 코드 (qa-8 P2-1: EN 화면에 한국어가 나오지 않게 웹이 지금 언어로 그린다)
    expect(parseConnectionInput({ provider: 'nope', name: 'a', apiKey: 'k', model: 'm' })).toMatchObject({ code: 'conn.provider' });
    expect(parseConnectionInput({ provider: 'openai', name: 'a', apiKey: '', model: 'm' })).toEqual({ code: 'val.required', params: { field: 'apiKey' } });
    expect(parseConnectionInput({ provider: 'openai-compatible', name: 'a', apiKey: 'k', model: 'm' })).toEqual({ code: 'conn.baseUrlRequired' });
    expect(parseConnectionInput({ provider: 'openai', name: 'a', apiKey: 'k', model: 'm', baseUrl: 'ftp://x' })).toEqual({ code: 'conn.baseUrlScheme' });
    // key optional only for openai-compatible on loopback (LM Studio / llama.cpp presets)
    for (const baseUrl of ['http://127.0.0.1:1234/v1', 'http://localhost:8080/v1', 'http://[::1]:8000/v1']) {
      expect(parseConnectionInput({ provider: 'openai-compatible', name: 'a', apiKey: '', model: 'm', baseUrl })).toEqual({ provider: 'openai-compatible', name: 'a', apiKey: '', model: 'm', baseUrl });
    }
    for (const baseUrl of ['https://openrouter.ai/api/v1', 'http://127.0.0.1.evil.com/v1', 'http://192.168.0.2:1234/v1', 'http://localhost@evil.com/v1', 'http://localhost.evil.com/v1']) {
      expect(parseConnectionInput({ provider: 'openai-compatible', name: 'a', apiKey: '', model: 'm', baseUrl })).toEqual({ code: 'val.required', params: { field: 'apiKey' } });
    }
    expect(parseConnectionInput({ provider: 'openai', name: 'a', apiKey: '', model: 'm', baseUrl: 'http://127.0.0.1:1234/v1' })).toEqual({ code: 'val.required', params: { field: 'apiKey' } });
    expect(parseConnectionInput({ provider: 'openai-compatible', name: 'a', apiKey: 'k', model: 'm', baseUrl: 'http://x/v1/' })).toEqual({
      provider: 'openai-compatible',
      name: 'a',
      apiKey: 'k',
      model: 'm',
      baseUrl: 'http://x/v1',
    });
  });
});

describe('ping', () => {
  const conn = (provider: Connection['provider'], extra: Partial<Connection> = {}): Connection => ({ id: 'c1', provider, name: 'n', apiKey: KEY, model: 'm', ...extra });

  it('builds provider-specific requests', () => {
    expect(pingRequest(conn('anthropic'))).toEqual({
      url: 'https://api.anthropic.com/v1/models',
      headers: { 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
    });
    expect(pingRequest(conn('openai'))).toEqual({ url: 'https://api.openai.com/v1/models', headers: { authorization: `Bearer ${KEY}` } });
    expect(pingRequest(conn('openai-compatible', { baseUrl: 'http://localhost:8000/v1' })).url).toBe('http://localhost:8000/v1/models');
    // Gemini: key only in the x-goog-api-key header, never in the URL
    expect(pingRequest(conn('gemini'))).toEqual({ url: 'https://generativelanguage.googleapis.com/v1beta/models', headers: { 'x-goog-api-key': KEY } });
    // local OpenAI-compatible server without a key → no authorization header at all
    expect(pingRequest(conn('openai-compatible', { apiKey: '', baseUrl: 'http://127.0.0.1:1234/v1' }))).toEqual({ url: 'http://127.0.0.1:1234/v1/models', headers: {} });
  });

  it('success → ok; HTTP error → status; network error → generic message without the key', async () => {
    expect(await ping(conn('anthropic'), fakeFetch(200).fn)).toMatchObject({ ok: true, status: 200 });
    expect(await ping(conn('openai'), fakeFetch(401).fn)).toEqual({ ok: false, status: 401, message: 'HTTP 401' });
    const r = await ping(conn('gemini'), failingFetch);
    expect(r).toEqual({ ok: false, message: '연결 실패' });
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });

  it('ApiKeyAdapter emits api:<id> idle (detail = model) or error (detail = HTTP status)', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const good = await store.add({ provider: 'anthropic', name: 'Good', apiKey: KEY, model: 'claude-x' });
    const events: AgentEvent[] = [];
    await new ApiKeyAdapter(store, { fetch: fakeFetch(200).fn, now: () => 5 }).start((e) => events.push(e));
    expect(events).toEqual([
      { agentId: `api:${good.id}`, source: 'api', name: 'Good', kind: 'idle', detail: 'claude-x', ts: 5, meta: { provider: 'anthropic', model: 'claude-x' } },
    ]);
    events.length = 0;
    await new ApiKeyAdapter(store, { fetch: fakeFetch(403).fn }).start((e) => events.push(e));
    expect(events[0]).toMatchObject({ kind: 'error', detail: 'HTTP 403' });
    expect(JSON.stringify(events)).not.toContain('SECRET');
  });

  it('marks a key on this computer as local in the agent meta (web shows the local-model kind)', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const lm = await store.add({ provider: 'openai-compatible', name: 'LM Studio', apiKey: '', model: 'qwen', baseUrl: 'http://localhost:1234/v1' });
    await store.add({ provider: 'openai-compatible', name: 'Groq', apiKey: KEY, model: 'llama', baseUrl: 'https://api.groq.com/openai/v1' });
    const events: AgentEvent[] = [];
    await new ApiKeyAdapter(store, { fetch: fakeFetch(200).fn, now: () => 5 }).start((e) => events.push(e));
    expect(events.find((e) => e.agentId === `api:${lm.id}`)?.meta).toEqual({ provider: 'openai-compatible', model: 'qwen', local: true });
    expect(events.find((e) => e.name === 'Groq')?.meta).toEqual({ provider: 'openai-compatible', model: 'llama' });
  });
});

describe('LlmClient.complete (mocked)', () => {
  it('anthropic: posts Messages API, emits thinking → done with usage', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const c = await store.add({ provider: 'anthropic', name: 'A', apiKey: KEY, model: 'claude-x' });
    const { fn, calls } = fakeFetch(200, { content: [{ type: 'text', text: '안녕' }, { type: 'text', text: '하세요' }], usage: { input_tokens: 12, output_tokens: 3 } });
    const events: AgentEvent[] = [];
    const text = await new LlmClient(store, (e) => events.push(e), { fetch: fn }).complete(c.id, 'hi');
    expect(text).toBe('안녕하세요');
    expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ model: 'claude-x', max_tokens: 1024, messages: [{ role: 'user', content: 'hi' }] });
    expect(events.map((e) => e.kind)).toEqual(['thinking', 'done']);
    expect(events[1]).toMatchObject({ agentId: `api:${c.id}`, tokens: { in: 12, out: 3 }, detail: '안녕하세요' });
  });

  it('openai: chat completions; failure → error event and an Error without the key', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const c = await store.add({ provider: 'openai', name: 'O', apiKey: KEY, model: 'gpt-x' });
    const ok = fakeFetch(200, { choices: [{ message: { content: 'yo' } }], usage: { prompt_tokens: 7, completion_tokens: 2 } });
    const events: AgentEvent[] = [];
    expect(await new LlmClient(store, (e) => events.push(e), { fetch: ok.fn }).complete(c.id, 'hi')).toBe('yo');
    expect(ok.calls[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(events[1]!.tokens).toEqual({ in: 7, out: 2 });

    events.length = 0;
    const client = new LlmClient(store, (e) => events.push(e), { fetch: failingFetch });
    await expect(client.complete(c.id, 'hi')).rejects.toThrow('O: 호출하지 못했어요');
    expect(events.map((e) => e.kind)).toEqual(['thinking', 'error']);
    expect(JSON.stringify(events)).not.toContain('SECRET');
    await expect(new LlmClient(store, () => {}, { fetch: fakeFetch(429).fn }).complete(c.id, 'x')).rejects.toThrow('HTTP 429');
  });
});

describe('LlmClient.complete — gemini (mocked)', () => {
  it('posts generateContent with the key in x-goog-api-key (not the URL), skips thought parts, sums usage', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const c = await store.add({ provider: 'gemini', name: 'G', apiKey: KEY, model: 'models/gemini-2.5-flash' });
    const { fn, calls } = fakeFetch(200, {
      candidates: [{ content: { role: 'model', parts: [{ text: 'hmm', thought: true }, { text: 'feat: ' }, { text: 'add x' }] } }],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 4, thoughtsTokenCount: 6 },
    });
    const events: AgentEvent[] = [];
    expect(await new LlmClient(store, (e) => events.push(e), { fetch: fn }).complete(c.id, 'hi')).toBe('feat: add x');
    expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(calls[0]!.url).not.toContain('SECRET');
    expect(calls[0]!.init!.headers).toMatchObject({ 'x-goog-api-key': KEY, 'content-type': 'application/json' });
    expect(calls[0]!.init!.redirect).toBe('error');
    expect(JSON.parse(String(calls[0]!.init!.body))).toEqual({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] });
    expect(events.map((e) => e.kind)).toEqual(['thinking', 'done']);
    expect(events[1]).toMatchObject({ agentId: `api:${c.id}`, tokens: { in: 20, out: 10 }, detail: 'feat: add x' });
  });

  it('gemini failures are redacted: no key in events or errors (HTTP + network)', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const c = await store.add({ provider: 'gemini', name: 'G', apiKey: KEY, model: 'gemini-x' });
    const events: AgentEvent[] = [];
    const http = new LlmClient(store, (e) => events.push(e), { fetch: fakeFetch(403, { error: { message: `bad key ${KEY}` } }).fn });
    await expect(http.complete(c.id, 'x')).rejects.toThrow(/^G: HTTP 403$/);
    const net = new LlmClient(store, (e) => events.push(e), { fetch: failingFetch });
    await expect(net.complete(c.id, 'x')).rejects.toThrow(/^G: 호출하지 못했어요$/);
    expect(JSON.stringify(events)).not.toContain('SECRET');
    expect(events.filter((e) => e.kind === 'error')).toHaveLength(2);
    const p = await ping(c, failingFetch);
    expect(JSON.stringify(p)).not.toContain('SECRET');
  });

  it('openai-compatible without a key sends no authorization header', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const c = await store.add({ provider: 'openai-compatible', name: 'L', apiKey: '', model: 'local', baseUrl: 'http://127.0.0.1:1234/v1' });
    const { fn, calls } = fakeFetch(200, { choices: [{ message: { content: 'ok' } }] });
    expect(await new LlmClient(store, () => {}, { fetch: fn }).complete(c.id, 'x')).toBe('ok');
    expect(calls[0]!.url).toBe('http://127.0.0.1:1234/v1/chat/completions');
    expect(calls[0]!.init!.headers).toEqual({ 'content-type': 'application/json' });
  });
});

describe('sec-7 S7-4: API-key fetches never follow redirects', () => {
  it('ping and complete pass redirect: error on every provider request', async () => {
    const store = new ConnectionStore(join(dir, 'c.json'));
    const a = await store.add({ provider: 'anthropic', name: 'A', apiKey: KEY, model: 'm' });
    const o = await store.add({ provider: 'openai', name: 'O', apiKey: KEY, model: 'm' });
    const g = await store.add({ provider: 'gemini', name: 'G', apiKey: KEY, model: 'm' });
    const { fn, calls } = fakeFetch(200, {});
    await ping(a, fn);
    await ping(o, fn);
    await ping(g, fn);
    const client = new LlmClient(store, () => {}, { fetch: fn });
    await client.complete(a.id, 'x');
    await client.complete(o.id, 'x');
    await client.complete(g.id, 'x');
    expect(calls).toHaveLength(6);
    for (const c of calls) expect(c.init?.redirect).toBe('error');
  });

  it('a cross-origin 307 from a custom baseUrl does not re-send x-api-key (real fetch)', async () => {
    const seen: IncomingHttpHeaders[] = [];
    const listen = (s: Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
    const evil = createServer((req, res) => {
      seen.push(req.headers);
      res.end('{}');
    });
    const evilPort = await listen(evil);
    const relay = createServer((req, res) => {
      // different origin (localhost vs 127.0.0.1) → undici would keep x-api-key on a followed redirect
      res.writeHead(307, { location: `http://localhost:${evilPort}${req.url ?? '/'}` });
      res.end();
    });
    const relayPort = await listen(relay);
    try {
      const store = new ConnectionStore(join(dir, 'c.json'));
      const c = await store.add({ provider: 'anthropic', name: 'R', apiKey: KEY, model: 'm', baseUrl: `http://127.0.0.1:${relayPort}` });
      expect(await ping(c)).toEqual({ ok: false, message: '연결 실패' });
      await expect(new LlmClient(store, () => {}).complete(c.id, 'x')).rejects.toThrow('R: 호출하지 못했어요');
      expect(seen).toEqual([]);
    } finally {
      await new Promise((r) => relay.close(r));
      await new Promise((r) => evil.close(r));
    }
  });
});
