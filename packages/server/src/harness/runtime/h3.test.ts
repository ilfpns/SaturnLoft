import { describe, expect, it } from 'vitest';
import { detectClaudeLimit, detectCodexLimit, LIMIT_COOLDOWN_MS, OVERLOADED_COOLDOWN_MS } from '@oma/harness-runtime';
import { parseClaudeLine } from '../../adapters/claudeCode.ts';
import { parseCodexLine } from '../../adapters/codex.ts';

// H3 테스트(배정·재시도·정체·예산·한도·런타임 시나리오)는 packages/harness-runtime/src/h3.test.ts로 옮겼다.
// 여기에는 한도 탐지기를 서버의 트랜스크립트 어댑터와 함께 확인하는 것만 남는다.

describe('rate-limit detectors (D32)', () => {
  const now = new Date(2026, 11, 27, 13, 0).getTime();
  // 실제 Claude Code 트랜스크립트 API 오류 줄 형식 (문구는 Claude Code 바이너리에서 확인)
  const claudeErr = (error: string, text: string) => ({
    type: 'assistant',
    isApiErrorMessage: true,
    error,
    timestamp: new Date(now).toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  });

  it('claude transcript lines', () => {
    expect(detectClaudeLimit(claudeErr('rate_limit', "You've hit your session limit · resets 3pm (Asia/Seoul)"), now)).toEqual({
      until: new Date(2026, 11, 27, 15, 0).getTime(),
      reason: "You've hit your session limit · resets 3pm (Asia/Seoul)",
    });
    expect(detectClaudeLimit(claudeErr('overloaded', 'API Error: 529 overloaded_error'), now)).toMatchObject({ until: now + OVERLOADED_COOLDOWN_MS });
    expect(detectClaudeLimit(claudeErr('billing_error', 'usage limit reached'), now)).not.toBeNull();
    expect(detectClaudeLimit(claudeErr('server_error', "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"), now)).toBeNull();
    expect(detectClaudeLimit(claudeErr('authentication_failed', 'Login expired · Please run /login'), now)).toBeNull();
    expect(detectClaudeLimit(claudeErr('unknown', 'Claude AI usage limit reached|1798400000'), now)).toEqual({ until: 1798400000_000, reason: 'Claude AI usage limit reached|1798400000' });
    // 보통 대화 속 단어는 무시
    expect(detectClaudeLimit({ type: 'assistant', message: { content: [{ type: 'text', text: 'I added a rate limit to the API' }] } }, now)).toBeNull();
    // 어댑터: API 오류 줄은 error 상태
    expect(parseClaudeLine(claudeErr('rate_limit', "You've hit your limit"), now)).toMatchObject({ kind: 'error', detail: "You've hit your limit" });
  });

  it('codex session lines', () => {
    const tc = (used: number, resets?: number) => ({ type: 'event_msg', timestamp: new Date(now).toISOString(), payload: { type: 'token_count', info: null, rate_limits: { primary: { used_percent: used, window_minutes: 300, ...(resets ? { resets_at: resets } : {}) }, secondary: null } } });
    expect(detectCodexLimit(tc(42), now)).toBeNull();
    expect(detectCodexLimit(tc(100, now / 1000 + 3600), now)).toMatchObject({ until: now + 3_600_000, reason: 'Codex primary 한도의 100%를 썼어요', reasonMsg: { code: 'limit.codex' } });
    expect(detectCodexLimit(tc(100), now)).toMatchObject({ until: now + LIMIT_COOLDOWN_MS });
    expect(detectCodexLimit({ type: 'event_msg', payload: { type: 'error', message: "You've hit your usage limit. Try again in 2h 5m." } }, now)).not.toBeNull();
    expect(detectCodexLimit({ type: 'event_msg', payload: { type: 'error', message: 'stream disconnected' } }, now)).toBeNull();
    // 어댑터가 한도만 있는 token_count 줄도 내보낸다
    expect(parseCodexLine(tc(100), now)).toEqual({ ts: now });
    expect(parseCodexLine({ type: 'event_msg', timestamp: new Date(now).toISOString(), payload: { type: 'error', message: 'boom' } }, now)).toMatchObject({ kind: 'error', detail: 'boom' });
  });
});
