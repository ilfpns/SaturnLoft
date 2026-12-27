import { describe, expect, it } from 'vitest';
import { Bus } from './bus.ts';
import { REDACTED, redactDeep, redactSecrets } from './redact.ts';

// 가짜 값만 쓴다 (실제 키 아님)
const A = 'A'.repeat(24);
describe('redactSecrets (sec-2 F9)', () => {
  it.each([
    [`key sk-ant-api03-${A} end`, `key ${REDACTED} end`],
    [`OPENAI sk-proj-${A}`, `OPENAI ${REDACTED}`],
    [`token ghp_${'a1'.repeat(18)}`, `token ${REDACTED}`],
    [`github_pat_${'B'.repeat(30)}`, REDACTED],
    ['aws AKIAABCDEFGHIJKLMNOP x', `aws ${REDACTED} x`],
    ['slack xoxb-1234567890-abcdef', `slack ${REDACTED}`],
    [`jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4`, `jwt ${REDACTED}`],
    ['-----BEGIN OPENSSH PRIVATE KEY-----\nabc\ndef\n-----END OPENSSH PRIVATE KEY-----\nafter', `${REDACTED}\nafter`],
    ['cut -----BEGIN RSA PRIVATE KEY-----\nabc', `cut ${REDACTED}`],
    ['DB_PASSWORD=hunter2!x next', `DB_PASSWORD=${REDACTED} next`],
    ['{"api_key": "abcd1234efgh"}', `{"api_key": "${REDACTED}"}`],
    ['client_secret: s3cr3tvalue', `client_secret: ${REDACTED}`],
    ['Authorization: Bearer abcdefghijklmnop1234', `Authorization: Bearer ${REDACTED}`],
  ])('%s', (input, out) => expect(redactSecrets(input)).toBe(out));

  it('leaves ordinary text alone', () => {
    for (const s of ['tokens: 1234 in, 56 out', 'Edit src/task-sk-1.ts', 'max_tokens=4096', 'password reset flow', 'see #42', 'git push origin main']) expect(redactSecrets(s)).toBe(s);
  });

  it('redactDeep keeps identity when nothing changes and copies otherwise', () => {
    const t = { id: 't1', test: { tail: 'ok' } };
    expect(redactDeep(t)).toBe(t);
    const u = { id: 't1', test: { tail: `export KEY=sk-ant-${A}` } };
    const r = redactDeep(u);
    expect(r).not.toBe(u);
    expect(r.test.tail).toBe(`export KEY=${REDACTED}`);
    expect(u.test.tail).toContain('sk-ant-'); // input not mutated
  });

  it('bus stores and broadcasts redacted detail and tasks', () => {
    const bus = new Bus();
    const seen: string[] = [];
    bus.on('event', (e) => seen.push(e.detail ?? ''));
    bus.emit({ agentId: 'a', source: 'claude-code', kind: 'tool', detail: `Bash: export ANTHROPIC_API_KEY=sk-ant-${A}`, ts: 1 });
    const a = bus.snapshot().agents[0]!;
    expect(a.detail).not.toContain('sk-ant');
    expect(a.log[0]!.detail).not.toContain('sk-ant');
    expect(seen[0]).not.toContain('sk-ant');
    bus.upsertTask({ id: 'x', title: `use ghp_${'a1'.repeat(18)}`, status: 'pending' } as never);
    expect(JSON.stringify(bus.snapshot().tasks)).not.toContain('ghp_');
  });
});
