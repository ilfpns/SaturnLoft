import { afterEach, describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import type { FastifyInstance } from 'fastify';
import type { RepoState } from '@oma/shared';
import { anonymize, buildDiagnostics, ErrorCodeLog, osFamily } from './diagnostics.ts';
import { REDACTED } from './redact.ts';
import { buildApp } from './app.ts';
import { ConnectionStore } from './connections.ts';

// fake values only (not real keys)
const A = 'A'.repeat(24);

describe('anonymize (B38 diagnostics)', () => {
  const opts = {
    home: '/Users/alice',
    repos: [
      { name: 'secret-project', path: '/Users/alice/work/secret-project' },
      { name: 'web', path: '/Users/alice/work/secret-project/web' },
      { name: 'other', path: '/srv/other' },
    ],
  };

  it('repo paths and names → <repo-N> (nested path first), home → ~', () => {
    const out = anonymize('a /Users/alice/work/secret-project/web/src b /Users/alice/work/secret-project/x c secret-project d /srv/other e web', opts);
    expect(out).toBe('a <repo-2>/src b <repo-1>/x c <repo-1> d <repo-3> e <repo-2>');
    expect(out).not.toContain('alice');
  });

  it('home path → ~ but not a longer user name', () => {
    expect(anonymize('/Users/alice/.claude and /Users/alice and /Users/alicex', { home: '/Users/alice/' })).toBe('~/.claude and ~ and /Users/alicex');
  });

  it('repo names only match whole words', () => {
    expect(anonymize('website web-app web', { repos: [{ name: 'web', path: '' }] })).toBe('website web-app <repo-1>');
  });

  it('keys and tokens are redacted', () => {
    const out = anonymize(`key sk-ant-api03-${A} and ghp_${'a1'.repeat(18)} and api_key=hunter2hunter2`, opts);
    expect(out).toBe(`key ${REDACTED} and ${REDACTED} and api_key=${REDACTED}`);
  });
});

describe('ErrorCodeLog / buildDiagnostics', () => {
  it('keeps only the last 20', () => {
    const log = new ErrorCodeLog();
    for (let i = 0; i < 25; i++) log.push(`e${i}`);
    expect(log.list()).toHaveLength(20);
    expect(log.list()[0]).toBe('e5');
  });

  it('lists adapters with agent counts, harness on/off and errors', () => {
    const text = buildDiagnostics({
      version: '1.0.0',
      node: 'v22.0.0',
      platform: 'darwin',
      osRelease: '25.0.0',
      arch: 'arm64',
      sources: [
        { id: 'claude-code', detected: true, running: true },
        { id: 'codex', detected: false, running: false },
        { id: 'api-key', detected: true, running: true },
      ],
      agents: [{ id: 'a', source: 'claude-code' } as never, { id: 'b', source: 'claude-code' } as never],
      harness: 'noop',
      runtimes: 0,
      errors: [],
    });
    expect(text).toContain('OS: macOS (darwin 25.0.0, arm64)');
    expect(text).toContain('Harness: off');
    expect(text).toContain('  claude-code (detected yes, running yes, agents 2)');
    expect(text).toContain('  codex (detected no, running no, agents 0)');
    // the adapter line survives redaction (not read as `api-key: <secret>`)
    expect(anonymize(text)).toContain('  api-key (detected yes, running yes, agents 0)');
    expect(text).toContain('  (none)');
    expect(osFamily('win32')).toBe('Windows');
  });
});

describe('GET /api/diagnostics', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('plain text, anonymized, with recent error codes (route pattern, no raw URL)', async () => {
    const home = homedir();
    const repo = { officeId: 'o1', name: 'my-private-repo', path: `${home}/code/my-private-repo` } as RepoState;
    const built = await buildApp({
      connections: new ConnectionStore(`${home}/.nonexistent-oma-test/c.json`),
      sources: () => [{ id: 'claude-code', detected: true, running: true, info: { path: `${home}/.claude/projects` } }],
      repos: { list: () => [repo], get: () => undefined, diff: async () => ({ error: 'unknown repo', status: 404 }), commit: async () => ({ error: 'unknown repo', status: 404 }) },
      info: { version: '9.9.9+my-private-repo', node: 'v22.0.0' },
      actionRoutes: { sessionToken: 't' },
    });
    app = built.app;
    // an error with a message code (409 harness.none) and one with a repo name in the URL
    await app.inject({ method: 'POST', url: '/api/goals', headers: { origin: 'http://127.0.0.1:5173', 'x-oma-session': 't' }, payload: { goal: 'x' } });
    await app.inject('/api/repos/my-private-repo/diff?path=a&group=unstaged');
    const res = await app.inject('/api/diagnostics');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    const text = res.body;
    expect(text).toContain('Version: 9.9.9+<repo-1>');
    expect(text).toContain('Node: v22.0.0');
    expect(text).toContain('claude-code (detected yes, running yes, agents 0)');
    expect(text).toContain('webhook (detected yes');
    expect(text).toMatch(/ 409 POST \/api\/goals harness\.none\n/);
    expect(text).toMatch(/ 404 GET \/api\/repos\/:officeId\/diff$/);
    expect(text).not.toContain('my-private-repo');
    expect(text).not.toContain(home);
  });
});
