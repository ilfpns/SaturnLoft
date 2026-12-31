import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from '../i18n/index.ts';
import { detailPathIn, isNone, parseSummary, statusOf, valueParts } from './resultSummaryModel.ts';
import { ResultSummary } from './ResultSummary.tsx';

const EN = [
  'status: done — all tests pass',
  'changed: apps/web/src/views/TaskSide.tsx, `packages/shared/src/harness.ts`',
  'verify: `pnpm -r test` 120 passed',
  'risks: none',
  'needs-decision: none',
  'detail: .oma/tasks/app-dev--3-detail.md',
].join('\n');

const KO = ['status: 완료 — 테스트 모두 통과', 'changed: 결과 요약 화면을 목록으로 바꿨어요', 'verify: pnpm -r test 통과', 'risks: 없음', 'detail: 없음'].join('\n');

afterEach(() => setLang('en', false));

describe('parseSummary (dev-70)', () => {
  it('splits the two-layer summary into fields, keys case/markdown tolerant, continuation lines joined', () => {
    expect(parseSummary(EN)!.map((r) => r.key)).toEqual(['status', 'changed', 'verify', 'risks', 'needs-decision', 'detail']);
    const rows = parseSummary('# Result\n- **Status**: done\n- Changed: a.ts\n  b.ts\nneeds_decision: none\nBlocking: none')!;
    expect(rows).toEqual([
      { key: 'status', value: 'done' },
      { key: 'changed', value: 'a.ts\nb.ts' },
      { key: 'needs-decision', value: 'none' },
      { key: 'blocking', value: 'none' },
    ]);
    expect(parseSummary(KO)![0]).toEqual({ key: 'status', value: '완료 — 테스트 모두 통과' });
  });
  it('free-form results fall back (null): prose before the fields, or fewer than two known keys', () => {
    expect(parseSummary('# Summary\nCreated hello.txt.')).toBeNull();
    expect(parseSummary('Did the work.\nstatus: done\nchanged: a.ts')).toBeNull();
    expect(parseSummary('status: done')).toBeNull();
    expect(parseSummary('')).toBeNull();
  });
});

describe('summary values', () => {
  it('status word → chip status (EN and KO), the rest stays as text', () => {
    expect(statusOf('done — all tests pass')).toEqual({ status: 'done', rest: 'all tests pass' });
    expect(statusOf('failed: build broke')).toEqual({ status: 'failed', rest: 'build broke' });
    expect(statusOf('partial')).toEqual({ status: 'partial', rest: '' });
    expect(statusOf('완료 — 테스트 통과')).toEqual({ status: 'done', rest: '테스트 통과' });
    expect(statusOf('실패')).toEqual({ status: 'failed', rest: '' });
    expect(statusOf('완료했어요')).toEqual({ status: 'done', rest: '완료했어요' });
    expect(statusOf('doneish thing')).toEqual({ rest: 'doneish thing' });
    expect(statusOf('in review')).toEqual({ rest: 'in review' });
  });
  it('detail path only when it names a -detail.md file', () => {
    expect(detailPathIn('.oma/tasks/a--1-detail.md')).toBe('.oma/tasks/a--1-detail.md');
    expect(detailPathIn('see `/r/.oma/tasks/a--1-detail.md`')).toBe('/r/.oma/tasks/a--1-detail.md');
    expect(detailPathIn('none')).toBeUndefined();
    expect(detailPathIn('없음')).toBeUndefined();
    expect(isNone('None.')).toBe(true);
    expect(isNone('no tests')).toBe(false);
  });
  it('paths, files and `code` become mono parts; prose stays plain', () => {
    expect(valueParts('edited apps/web/a.tsx, ran `pnpm -r test` ok')).toEqual([
      { text: 'edited ', mono: false },
      { text: 'apps/web/a.tsx', mono: true },
      { text: ', ran ', mono: false },
      { text: 'pnpm -r test', mono: true },
      { text: ' ok', mono: false },
    ]);
    expect(valueParts('결과 화면')).toEqual([{ text: '결과 화면', mono: false }]);
  });
});

describe('ResultSummary view', () => {
  const html = (text: string, onDetail?: () => void) => renderToStaticMarkup(createElement(ResultSummary, { text, ...(onDetail ? { onDetail } : {}) }));

  it('KO screen: localized labels, Korean chip word (dev-85), values as written (old English summary is not translated)', () => {
    setLang('ko', false);
    const out = html(EN, () => undefined);
    for (const l of ['상태', '바뀐 것', '확인', '위험', '결정 필요', '자세히']) expect(out).toContain(`<dt>${l}</dt>`);
    expect(out).toContain('>끝</span>');
    expect(out).toContain('aria-label="끝냈어요"');
    expect(out).toContain('all tests pass');
    expect(out).toContain('class="rs-link"');
    expect(out).toContain('파일 보기');
    expect(out).toContain('<code class="rs-mono">apps/<wbr/>web/');
    expect(out).not.toContain('<pre');
  });
  it('EN screen labels; detail without a handler is plain text; Korean values pass through', () => {
    const out = html(KO.replace('detail: 없음', 'detail: .oma/tasks/x-detail.md'));
    for (const l of ['Status', 'Changed', 'Verified', 'Risks', 'Details']) expect(out).toContain(`<dt>${l}</dt>`);
    expect(out).toContain('>done</span>');
    expect(out).toContain('테스트 모두 통과');
    expect(out).not.toContain('rs-link');
  });
  it('"detail: none" (any language) is hidden, not shown as "Details: none" (qa-24 C3)', () => {
    expect(html(KO)).not.toContain('<dt>Details</dt>');
    expect(html(EN.replace(/detail: .*/, 'detail: none'), () => undefined)).not.toContain('<dt>Details</dt>');
    setLang('ko', false);
    expect(html(KO)).not.toContain('<dt>자세히</dt>');
    expect(html(KO)).toContain('<dt>위험</dt>');
  });
  it('free-form result keeps the old text view', () => {
    expect(html('# Summary\nCreated hello.txt.')).toBe('<pre class="modal-pre"># Summary\nCreated hello.txt.</pre>');
  });
});
