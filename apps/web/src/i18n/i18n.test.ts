import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { SRV_KO } from '@oma/shared';
import { en, enSrv } from './en.ts';
import { ko, koSrv } from './ko.ts';
import { getLang, msgText, pickLang, plural, setLang, t } from './index.ts';
import { relTime } from '../time.ts';

const SRC = join(__dirname, '..');
const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힣]/;

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

/** 주석이 아닌 토큰(문자열·템플릿·JSX 텍스트·식별자 …)에 한글이 있는 곳 */
function hangulTokens(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  // 파서로 읽고 잎 노드(토큰)만 본다: 주석은 토큰이 아니라 걸리지 않는다
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: string[] = [];
  const visit = (n: ts.Node) => {
    if (n.kind >= ts.SyntaxKind.FirstJSDocNode && n.kind <= ts.SyntaxKind.LastJSDocNode) return; // JSDoc 주석
    if (n.getChildCount(sf) === 0) {
      const tok = n.getText(sf);
      if (HANGUL.test(tok)) hits.push(`${relative(SRC, file)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${tok.slice(0, 80)}`);
      return;
    }
    n.getChildren(sf).forEach(visit);
  };
  visit(sf);
  return hits;
}

describe('i18n catalogs', () => {
  it('en and ko have the same UI keys and no empty English strings', () => {
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) if (!v.trim()) throw new Error(`empty en: ${k}`);
  });

  it('server message codes: en covers every SRV_KO code and nothing else', () => {
    expect(Object.keys(enSrv).sort()).toEqual(Object.keys(SRV_KO).sort());
    expect(koSrv).toBe(SRV_KO);
  });

  it('placeholders match between languages', () => {
    const ph = (s: string) => [...new Set([...s.matchAll(/\{(\w+)(?::(?:obj|subj|top|with|dir))?(?:\}|, plural,)/g)].map((m) => m[1]))].sort();
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect(ph(ko[k]), k).toEqual(ph(en[k]));
    for (const k of Object.keys(SRV_KO) as (keyof typeof SRV_KO)[]) expect(ph(enSrv[k]), k).toEqual(ph(SRV_KO[k]));
  });

  it('English catalog has no Hangul', () => {
    for (const [k, v] of [...Object.entries(en), ...Object.entries(enSrv)]) expect(HANGUL.test(v), k).toBe(false);
  });
});

describe('no Hangul in web code outside i18n/ko.ts', () => {
  it('only comments and tests may contain Korean', () => {
    const allow = (f: string) => f.endsWith(join('i18n', 'ko.ts')) || /\.test\.tsx?$/.test(f) || f.endsWith('vitest.setup.ts');
    const hits = sources(SRC)
      .filter((f) => !allow(f))
      .flatMap(hangulTokens);
    expect(hits).toEqual([]);
    // dev2-51: it reads and tokenises every web source file; under a loaded `pnpm -r test` it ran past the 5 s default
  }, 30_000);
});

describe('t / msgText / pickLang', () => {
  it('starts in English unless a language was chosen (no browser-language detection)', () => {
    expect(pickLang(null)).toBe('en');
    expect(pickLang(undefined)).toBe('en');
    expect(pickLang('ko')).toBe('ko');
    expect(pickLang('en')).toBe('en');
    expect(pickLang('ko-KR')).toBe('en');
    expect(pickLang('ja')).toBe('en');
    // onb-3 U10: first launch (nothing saved) follows the browser; a saved choice always wins
    expect(pickLang(null, ['ko-KR', 'en-US'])).toBe('ko');
    expect(pickLang(null, ['ja-JP', 'ko'])).toBe('ko');
    expect(pickLang(null, ['en-GB', 'ko-KR'])).toBe('en');
    expect(pickLang(null, ['ja-JP'])).toBe('en');
    expect(pickLang('en', ['ko-KR'])).toBe('en');
    expect(pickLang('ko', ['en-US'])).toBe('ko');
  });

  it('switches language and interpolates', () => {
    const before = getLang();
    try {
      setLang('en', false);
      expect(t('topbar.waiting', { n: 3 })).toBe('waiting 3');
      expect(relTime(0, 5 * 60_000)).toBe('5 min ago');
      expect(relTime(0, 2000)).toBe('just now');
      expect(msgText({ code: 'task.retrySame', params: { reason: { code: 'task.testTimeout' } } }, 'x')).toBe('Retry queued (same agent): Test timed out');
      expect(msgText(undefined, '한국어 그대로')).toBe('한국어 그대로');
      expect(msgText({ code: 'task.needsHuman', params: { reason: { code: 'task.noResultFile' }, n: 2 } })).toBe('No result file — failed after retries (2), needs a human');
      // 서버 메시지도 영어 복수형을 고른다 (push 확인 창 요약)
      const push = (n: number) => ({ code: 'git.pushSummary' as const, params: { n, branch: 'main', where: { code: 'git.remoteGithub' as const, params: { remote: 'origin' } } } });
      expect(msgText(push(2))).toBe('Sends 2 commits on main to GitHub (origin).');
      expect(msgText(push(1))).toBe('Sends 1 commit on main to GitHub (origin).');
      // 모르는 코드는 키 이름 대신 서버 문장 (qa-8 P2-6)
      expect(msgText({ code: 'tb.fromTheFuture' } as unknown as Parameters<typeof msgText>[0], '서버 문장')).toBe('서버 문장');
      expect(msgText({ code: 'task.roleMissing', params: { role: 'dev', name: 'acme-dev' } })).toBe('No herdr agent named acme-dev is running. Press Start on the role in Team roles.');
      setLang('ko', false);
      expect(msgText(push(2))).toBe('main의 commit 2개를 GitHub(origin)에 push해요.');
      expect(t('topbar.waiting', { n: 3 })).toBe('기다리는 중 3');
      expect(relTime(0, 5 * 60_000)).toBe('5분 전');
      expect(msgText({ code: 'task.retrySame', params: { reason: { code: 'task.testTimeout' } } })).toBe('같은 에이전트로 다시 하려고 기다려요: 테스트 시간이 다 됐어요');
      // qa-10 P2-15: "no result file"도 번역된다
      expect(msgText({ code: 'task.needsHuman', params: { reason: { code: 'task.noResultFile' }, n: 2 } })).toBe('결과 파일이 없어요. 2번 다시 해도 안 돼서 내가 정해야 해요');
    } finally {
      setLang(before, false);
    }
  });
});

describe('plural (EN count strings)', () => {
  it('picks one/other with Intl.PluralRules and replaces #', () => {
    const tpl = '{n, plural, one {# file} other {# files}} touched';
    expect(plural(tpl, { n: 1 }, 'en-US')).toBe('1 file touched');
    expect(plural(tpl, { n: 0 }, 'en-US')).toBe('0 files touched');
    expect(plural(tpl, { n: 2 }, 'en-US')).toBe('2 files touched');
  });
  it('supports exact =N, several blocks, nested {param} and non-numeric values', () => {
    expect(plural('{n, plural, =0 {none} one {# x} other {# xs}}', { n: 0 }, 'en-US')).toBe('none');
    expect(plural('{a, plural, one {# a} other {# as}}, {b, plural, one {# b} other {# bs}}', { a: 1, b: 3 }, 'en-US')).toBe('1 a, 3 bs');
    expect(plural('{n, plural, one {# in {where}} other {# in {where}s}}', { n: 1 }, 'en-US')).toBe('1 in {where}');
    expect(plural('{t, plural, one {# token} other {# tokens}}', { t: '1.2k' }, 'en-US')).toBe('1.2k tokens');
    expect(plural('{t, plural, one {# token} other {# tokens}}', { t: '1' }, 'en-US')).toBe('1 token');
  });
  it('leaves the template alone without params or the selector param', () => {
    const tpl = '{n, plural, one {# a} other {# b}}';
    expect(plural(tpl, undefined, 'en-US')).toBe(tpl);
    expect(plural(tpl, { m: 1 }, 'en-US')).toBe(tpl);
    expect(plural('plain {n}', { n: 1 }, 'en-US')).toBe('plain {n}');
  });

  it('EN catalog strings read naturally for 1 and many; KO unchanged', () => {
    const before = getLang();
    try {
      setLang('en', false);
      expect(t('usage.sessionValue', { d: '1m', n: 1 })).toBe('1m, 1 request');
      expect(t('usage.sessionValue', { d: '1m', n: 3 })).toBe('1m, 3 requests');
      expect(t('work.touched', { n: 1 })).toBe('<b>1</b> file touched');
      expect(t('work.commits', { n: 2 })).toBe('<b>2</b> commits');
      expect(t('table.workTip', { touched: 1, uncommitted: 0, commits: 1, prs: 0 })).toBe('1 file touched, 0 uncommitted, 1 commit, 0 PRs');
      expect(t('lanes.quiet', { n: 1 })).toBe('1 quiet agent hidden.');
      expect(t('rp.expand', { n: 1 })).toBe('Expand 1 unchanged line');
      expect(t('cp.building', { agents: 1, working: 0, tokens: '1', today: '$0', total: '$0' })).toContain('1 agent, 0 working, 1 token,');
      setLang('ko', false);
      expect(t('usage.sessionValue', { d: '1m', n: 1 })).toBe('1m, 요청 1회');
      expect(t('work.touched', { n: 1 })).toBe('건드린 파일 <b>1</b>개');
    } finally {
      setLang(before, false);
    }
  });

  it('every plural block in the EN catalog has an other form', () => {
    for (const [k, v] of Object.entries(en)) {
      const names = [...v.matchAll(/\{(\w+), plural,/g)].map((m) => m[1]!);
      if (!names.length) continue;
      const out = plural(v, Object.fromEntries(names.map((n) => [n, 2.5])), 'en-US');
      expect(out.includes(', plural,'), k).toBe(false);
      expect(out.includes('2.5'), k).toBe(true);
    }
  });

  it('KO says 결과물 for session output, never 개발물 (qa-4 N-11)', () => {
    expect(ko['work.title']).toBe('이 세션의 결과물');
    for (const [k, v] of Object.entries(ko)) expect(v.includes('개발물'), k).toBe(false);
  });
});
