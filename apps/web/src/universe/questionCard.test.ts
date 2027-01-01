import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getLang, setLang, t } from '../i18n/index.ts';
import { QuestionCard, waitOf } from './QuestionCard.tsx';
import { timeline } from './MasterChat.tsx';
import type { PermissionWait, ProgressEvent } from './masterFlow.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const render = (w: PermissionWait, lang: 'en' | 'ko' = 'en') => withLang(lang, () => renderToStaticMarkup(createElement(QuestionCard, { officeId: 'o1', wait: w })));

/** what the server sends for the current Claude layout (dev2-48 fixture) */
const bash: PermissionWait = {
  agent: 'proj-dev',
  role: 'dev',
  kind: 'permission',
  tool: 'Bash',
  question: 'Do you want to proceed?',
  description: 'Inspect worktree state and search for related code',
  command: 'cd /Users/alice/proj.oma-wt/proj-dev && git\nstatus --short && git log --oneline -5 && ls',
  notes: ['Brace expansion'],
  options: [
    { n: 1, label: 'Yes' },
    { n: 3, label: 'No' },
  ],
  writes: false,
  oneTimeAllowed: true,
  fingerprint: 'f1',
};
const choice: PermissionWait = {
  agent: 'proj-dev',
  kind: 'choice',
  tool: 'Question',
  question: 'Which database should the cache use?',
  header: '☐ Database',
  options: [
    { n: 1, label: 'SQLite' },
    { n: 2, label: 'Postgres' },
    { n: 3, label: 'Type something.', text: true },
  ],
  command: '',
  writes: false,
  oneTimeAllowed: false,
  freeText: true,
  fingerprint: 'c1',
};

describe('dev2-48 question card', () => {
  it('permission (current layout): what it wants, the command, the warning note, the question, once / no / terminal — no auto mode', () => {
    const out = render(bash);
    expect(out).toContain('Inspect worktree state and search for related code');
    expect(out).toContain('<pre class="mc-cmd">cd /Users/alice/proj.oma-wt/proj-dev &amp;&amp; git\nstatus');
    expect(out).toContain('Brace expansion');
    expect(out).toContain('Do you want to proceed?');
    expect(out).toContain('Options on screen: 1. Yes');
    expect(out).toContain('3. No</p>');
    expect(out).toContain('Run it this once');
    expect(out).toContain('See it in the terminal');
    expect(out).not.toMatch(/auto mode|don&#x27;t ask again|Always allow<\/button>/i);
    const ko = render({ ...bash, oneTimeAllowed: false, refusal: { code: 'perm.readOnlyBash', params: { role: 'reviewer' } } }, 'ko');
    expect(ko).not.toContain('이번 한 번 실행하기');
    expect(ko).toContain('안 돼요');
    expect(ko).toContain('주의');
  });
  it('choice: one button per option (number + label), a text box for "Type something" only when the server can type it', () => {
    const out = render(choice, 'ko');
    expect(out).toContain('답을 골라 주세요');
    expect(out).toContain('☐ Database');
    expect(out).toContain('Which database should the cache use?');
    expect(out).toContain('>1. SQLite</button>');
    expect(out).toContain('>2. Postgres</button>');
    expect(out).not.toContain('Type something.</button>');
    expect(out).toContain('placeholder="답 적기"');
    expect(out).not.toContain('이번 한 번 실행하기');
    const noText = render({ ...choice, freeText: false });
    expect(noText).not.toContain('<input');
    expect(noText).toContain('To write your own answer, answer in the terminal');
    const codex = render({ ...choice, refusal: { code: 'perm.codex' } });
    expect(codex).not.toContain('SQLite</button>');
  });
  it('waitOf: only the waiting perm line of that agent', () => {
    const ev = (state: string, agent = 'proj-dev'): ProgressEvent => ({ id: `perm:${agent}`, kind: 'pane.waitingPermission', at: 1, firstAt: 1, agent, data: { ...bash, state } as unknown as Record<string, unknown> });
    expect(waitOf([ev('waiting')], 'proj-dev')).toMatchObject({ fingerprint: 'f1', agent: 'proj-dev' });
    expect(waitOf([ev('allowed')], 'proj-dev')).toBeUndefined();
    expect(waitOf([ev('waiting', 'proj-dev-2')], 'proj-dev')).toBeUndefined();
    expect(waitOf(undefined, 'proj-dev')).toBeUndefined();
  });
});

describe('dev2-49: the Master chat stays chat', () => {
  it('a question line of a task the chat does not follow (inChat: false) is not in the chat; the panels still find it', () => {
    const ev = (agent: string, inChat?: boolean): ProgressEvent => ({ id: `perm:${agent}`, kind: 'pane.waitingPermission', at: 1, firstAt: 1, agent, data: { ...bash, agent, state: 'waiting', ...(inChat === undefined ? {} : { inChat }) } as unknown as Record<string, unknown> });
    const events = [ev('a-dev', false), ev('b-dev', true), ev('c-dev')];
    const keys = timeline([], events).map((i) => i.key);
    expect(keys).toEqual(['ev:perm:b-dev', 'ev:perm:c-dev']);
    expect(waitOf(events, 'a-dev')).toMatchObject({ fingerprint: 'f1' });
  });
});

describe('dev2-52: "내가 거절한 명령" card', () => {
  it('the command, the plain hold line and both buttons (KO / EN), no dash; isDenied only for a failed userDenied task', async () => {
    const { DeniedCard, isDenied } = await import('./DeniedCard.tsx');
    const { InboxRow } = await import('../views/InboxRow.tsx');
    const ko = withLang('ko', () => renderToStaticMarkup(createElement(DeniedCard, { officeId: 'o1', taskId: 't1', command: 'npm run deploy' })));
    expect(ko).toContain('내가 거절한 명령');
    expect(ko).toContain('<pre class="mc-cmd">npm run deploy</pre>');
    expect(ko).toContain('저절로 다시 보내지 않아요');
    expect(ko).toContain('다른 방법으로 해 보라고 하기');
    expect(ko).toContain('작업 빼기');
    expect(ko).not.toContain('—');
    const en = withLang('en', () => renderToStaticMarkup(createElement(DeniedCard, { officeId: 'o1', taskId: 't1', command: 'npm run deploy' })));
    expect(en).toContain('Ask for another way');
    expect(en).toContain('Drop the task');
    expect(withLang('ko', () => t('dn.prefill', { command: 'npm run deploy' }))).toBe('이 명령은 하지 말고 다른 방법으로 해 주세요: npm run deploy');
    expect(isDenied({ status: 'failed', reasonMsg: { code: 'task.userDenied' } })).toBe(true);
    expect(isDenied({ status: 'queued', reasonMsg: { code: 'task.userDenied' } })).toBe(false);
    expect(isDenied({ status: 'failed', reasonMsg: { code: 'task.testFailed' } })).toBe(false);
    const row = withLang('ko', () =>
      renderToStaticMarkup(
        createElement(InboxRow, {
          officeId: 'o1',
          now: 2,
          item: { id: 'denied:t1', kind: 'user-denied', risk: 'low', since: 1, what: { code: 'inbox.userDenied', params: { title: 'Deploy' } }, ifIgnored: { code: 'inbox.ignoreGoal' }, denied: { taskId: 't1', command: 'npm run deploy' } },
        }),
      ),
    );
    expect(row).toContain('거절한 작업: Deploy');
    expect(row).toContain('거절함');
    expect(row).toContain('다른 방법으로 해 보라고 하기');
  });
});

describe('dev2-53: the Master chat shows the denied card for a refused chat-goal task', () => {
  it('the task.failed line of a held task renders "내가 거절한 명령" with both buttons, not the failure actions', async () => {
    const { useStore } = await import('../store.ts');
    const { EventCard, cardKind } = await import('./MasterCards.tsx');
    // SSR reads the store's first state: put the held task there for this render only
    const init = useStore.getInitialState();
    const task = { id: 't1', title: 'Deploy', deps: [], status: 'failed', office: 'o1', reasonMsg: { code: 'task.userDenied', params: { command: 'npm run deploy' } }, deniedCommand: 'npm run deploy' } as unknown as (typeof init.tasks)[number];
    const before = init.tasks;
    (init as { tasks: unknown[] }).tasks = [task];
    try {
      const e: ProgressEvent = { id: 'task:t1', kind: 'task.failed', at: 1, firstAt: 1, taskId: 't1', data: { title: 'Deploy', failure: { cause: 'other', reason: { code: 'task.userDenied' }, tried: { attempts: 1, replans: 0 }, nothingMerged: true, projectUnchanged: true, actions: [{ id: 'retry', label: { code: 'fail.btnRetry' }, method: 'PATCH', url: '/api/offices/o1/tasks/t1', body: { status: 'queued' } }] } } };
      const out = withLang('ko', () => renderToStaticMarkup(createElement(EventCard, { kind: cardKind(e)!, officeId: 'o1', e, now: 100 })));
      expect(out).toContain('내가 거절한 명령');
      expect(out).toContain('<pre class="mc-cmd">npm run deploy</pre>');
      expect(out).toContain('다른 방법으로 해 보라고 하기');
      expect(out).toContain('작업 빼기');
      expect(out).not.toContain('다시 해 보기');
    } finally {
      (init as { tasks: unknown[] }).tasks = before;
    }
  });
});

describe('dev2-53 qa-36 cosmetics', () => {
  it('KO "Waiting Agents" is Korean; a refused task header says "내가 거절했어요"', async () => {
    const { ko } = await import('../i18n/ko.ts');
    expect([ko['cp.attention'], ko['shell.needsYou'], ko['u.needsYou']]).toEqual(['나를 기다리는 것', '나를 기다리는 것', '나를 기다리는 것\u00a0· {n}']);
    expect(ko['dn.header']).toBe('내가 거절했어요');
  });
});
