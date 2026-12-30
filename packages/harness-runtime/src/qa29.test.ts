import { describe, expect, it } from 'vitest';
import type { GateDetail } from '@oma/shared';
import { gateSummaryMsg } from './runtime.ts';

const detail = (tests: GateDetail['tests']): GateDetail => ({ from: 'oma/integration', to: 'main', commits: [], files: [], tests, reviews: [] });
const codes = (d: GateDetail) => JSON.stringify(gateSummaryMsg(d));

describe('qa-29 N6: gate summary', () => {
  it('a pass with no test command reads "no test command", never "tests 1/1 passed"', () => {
    const none = codes(detail([{ taskId: 'a', ok: true, command: '', tail: '(테스트 명령 없음 — 통과로 봄)' }]));
    expect(none).toContain('gate.summaryNoTests');
    expect(none).not.toContain('gate.summaryTests');
  });
  it('only tests that ran a command are counted', () => {
    const mixed = codes(detail([{ taskId: 'a', ok: true, command: '', tail: '' }, { taskId: 'b', ok: false, command: 'npm test', tail: '' }]));
    expect(mixed).toContain('"gate.summaryTests"');
    expect(mixed).toContain('"ok":0');
    expect(mixed).toContain('"total":1');
    expect(codes(detail([]))).not.toContain('Tests');
  });
});
