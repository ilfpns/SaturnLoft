import { describe, expect, it } from 'vitest';
import { oneLine, plainLine, stripMarkdown, toolDetail } from './summary.ts';

describe('stripMarkdown / plainLine', () => {
  it.each([
    ['**굵게** 와 __밑줄__', '굵게 와 밑줄'],
    ['`pnpm test` 실행', 'pnpm test 실행'],
    ['앞\n```ts\nconst a = 1\n```\n뒤', '앞 const a = 1 뒤'],
    ['# 제목\n## 소제목\n본문', '제목 소제목 본문'],
    ['- 하나\n* 둘\n+ 셋', '하나 둘 셋'],
    ['> 인용\n>> 이중 인용', '인용 이중 인용'],
    ['  여러   공백\n\n줄바꿈  ', '여러 공백 줄바꿈'],
    ['a - b 는 그대로, 2 * 3 도 그대로', 'a - b 는 그대로, 2 * 3 도 그대로'],
    ['#해시태그 는 그대로', '#해시태그 는 그대로'],
  ])('%j → %j', (input, expected) => {
    expect(plainLine(input, 200)).toBe(expected);
  });

  it('cuts after stripping', () => {
    expect(plainLine(`**${'a'.repeat(100)}**`, 10)).toBe(`${'a'.repeat(9)}…`);
  });

  it('stripMarkdown keeps line structure for the caller', () => {
    expect(stripMarkdown('# a\n- b')).toBe('a\nb');
  });

  it('tool summaries are not markdown-stripped (shell backticks stay)', () => {
    expect(toolDetail('Bash', { command: 'echo `date`' })).toBe('Bash: echo `date`');
    expect(oneLine('a\n  b')).toBe('a b');
  });
});
