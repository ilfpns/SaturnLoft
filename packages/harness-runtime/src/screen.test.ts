import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HerdrDispatcher, type HerdrExec } from './dispatcher.ts';
import { HerdrRunner } from './runner.ts';
import { judgeScreen } from './screen.ts';

const READY = '╭────╮\n│ >  │\n╰────╯\n  ? for shortcuts';

describe('judgeScreen (qa-23 M1)', () => {
  it('login, first-run, trust and permission screens need the user', () => {
    expect(judgeScreen(' Select login method:\n ❯ 1. Claude account with subscription')).toMatchObject({ state: 'needs-user', need: 'login' });
    expect(judgeScreen('https://claude.com/cai/oauth/authorize?x\n Paste code here if prompted >')).toMatchObject({ state: 'needs-user', need: 'login' });
    expect(judgeScreen(' Choose the text style that looks best with your terminal')).toMatchObject({ state: 'needs-user', need: 'first-run' });
    expect(judgeScreen(' Do you trust the files in this folder?\n ❯ 1. Yes, proceed')).toMatchObject({ state: 'needs-user', need: 'trust' });
    expect(judgeScreen(' Quick safety check: Is this a project you created or one you trust?')).toMatchObject({ state: 'needs-user', need: 'trust' });
    expect(judgeScreen('> Sign in with ChatGPT\n  Provide your own API key')).toMatchObject({ state: 'needs-user', need: 'login' });
    expect(judgeScreen(' Do you want to proceed?\n ❯ 1. Yes')).toMatchObject({ state: 'needs-user', need: 'permission' });
  });
  it('the input prompt is the positive ready signal; the last one on screen wins (scrollback keeps old menus)', () => {
    expect(judgeScreen(READY)).toEqual({ state: 'ready' });
    // herdr `agent read --source recent-unwrapped` of an idle Claude Code 2.x (captured)
    expect(judgeScreen('────────── developer ─\n❯ \n──────────────────────\n\n  ⏵⏵ auto mode on ·')).toEqual({ state: 'ready' });
    expect(judgeScreen('──────────\n❯ \n──────────\n')).toEqual({ state: 'ready' });
    expect(judgeScreen(' Select login method:\n──────────\n ❯ 1. Claude account with subscription\n──────────')).toMatchObject({ state: 'needs-user' });
    expect(judgeScreen(`Select login method:\n…\nLogin successful. Press Enter to continue\n${READY}`)).toEqual({ state: 'ready' });
    expect(judgeScreen(`${READY}\n Do you want to make this edit to a.ts?`)).toMatchObject({ state: 'needs-user', need: 'permission' });
    expect(judgeScreen('')).toEqual({ state: 'unknown' });
    expect(judgeScreen('Welcome to Claude Code v2.1.311\n.....')).toEqual({ state: 'unknown' });
  });
  it('real screens captured by qa-23 are not ready', () => {
    for (const f of ['real-xi-dev-screen.txt', 'real-xi-master-screen.txt']) {
      let text: string;
      try {
        text = readFileSync(new URL(`../../../.herdr/qa/qa-23/logs/${f}`, import.meta.url), 'utf8');
      } catch {
        continue; // evidence folder is git-ignored
      }
      expect(judgeScreen(text).state).toBe('needs-user');
    }
  });
});

describe('HerdrRunner never types into a screen that needs the user', () => {
  const runner = (screen: string | Error) => {
    const calls: string[][] = [];
    const exec: HerdrExec = async (args) => {
      calls.push(args);
      if (args[1] === 'read') {
        if (screen instanceof Error) throw screen;
        return screen;
      }
      return '{"result":{}}';
    };
    return { calls, r: new HerdrRunner({ dispatcher: new HerdrDispatcher({ prefix: 'app', exec }) }) };
  };
  it('login screen → blocked, no prompt', async () => {
    const { calls, r } = runner(' Select login method:');
    expect(await r.prompt('app-dev', 'Read and do x')).toMatchObject({ ok: false, blocked: true });
    expect(calls.some((c) => c[1] === 'prompt')).toBe(false);
  });
  it('ready or unreadable screen → herdr decides (prompt goes out)', async () => {
    for (const s of [READY, new Error('read failed')]) {
      const { calls, r } = runner(s);
      expect(await r.prompt('app-dev', 'Read and do x')).toEqual({ ok: true });
      expect(calls.filter((c) => c[1] === 'prompt')).toHaveLength(1);
    }
  });
});
