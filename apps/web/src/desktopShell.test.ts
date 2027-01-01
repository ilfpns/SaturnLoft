// app-5: desktop-only bits of the shared web app (qa-39 B3/D4)
import { describe, expect, it } from 'vitest';
import { DESKTOP_RESTART_PATH, isDesktopServer, noteServerInfo, OPEN_SETTINGS_EVENT, pageTitle } from './desktopShell.ts';
import { setLang } from './i18n/index.ts';

describe('desktop server flag', () => {
  it('is off unless /api/info says desktop', () => {
    noteServerInfo(null);
    expect(isDesktopServer()).toBe(false);
    noteServerInfo({});
    expect(isDesktopServer()).toBe(false);
    noteServerInfo({ desktop: true });
    expect(isDesktopServer()).toBe(true);
    noteServerInfo({ desktop: false });
    expect(isDesktopServer()).toBe(false);
  });

  it('uses the same restart path and settings event as the desktop shell (lib.rs, menu.rs)', () => {
    expect(DESKTOP_RESTART_PATH).toBe('/__desktop/restart');
    expect(OPEN_SETTINGS_EVENT).toBe('oma:open-settings');
  });
});

describe('pageTitle', () => {
  it('project views carry the project name', () => {
    setLang('ko');
    expect(pageTitle('office', 'shop')).toBe('shop · 우주 · SaturnLoft');
    expect(pageTitle('graph', 'shop')).toBe('shop · 작업 · SaturnLoft');
    setLang('en');
    expect(pageTitle('graph', 'shop')).toBe('shop · Tasks · SaturnLoft');
  });

  it('other views and no project: the view only', () => {
    setLang('ko');
    expect(pageTitle('dashboard', 'shop')).toBe('대시보드 · SaturnLoft');
    expect(pageTitle('office', null)).toBe('우주 · SaturnLoft');
    expect(pageTitle('help')).toBe('도움말 · SaturnLoft');
    expect(pageTitle('home')).toBe('SaturnLoft');
  });

  it('no dash joins in Korean titles', () => {
    setLang('ko');
    for (const v of ['lobby', 'office', 'dashboard', 'graph', 'connections', 'phone', 'help'] as const) expect(pageTitle(v, 'x')).not.toMatch(/—| - /);
  });
});

describe('desktop server state (app-7)', () => {
  it('accepts only the three states the shell sends', async () => {
    const { serverStateOf } = await import('./desktopShell.ts');
    expect(serverStateOf('up')).toBe('up');
    expect(serverStateOf('restarting')).toBe('restarting');
    expect(serverStateOf('stopped')).toBe('stopped');
    expect(serverStateOf('down')).toBeNull();
    expect(serverStateOf(undefined)).toBeNull();
    expect(serverStateOf({ detail: 'up' })).toBeNull();
  });

  it('notifies subscribers on a change only', async () => {
    const { getServerState, setServerState, subscribeServerState } = await import('./desktopShell.ts');
    let n = 0;
    const off = subscribeServerState(() => n++);
    setServerState('restarting');
    setServerState('restarting');
    expect(getServerState()).toBe('restarting');
    setServerState('up');
    off();
    setServerState('stopped');
    expect(n).toBe(2);
    setServerState('up');
  });

  it('the Space level title matches the nav word', () => {
    setLang('en');
    expect(pageTitle('lobby')).toBe('Universe · SaturnLoft');
    setLang('ko');
    expect(pageTitle('lobby')).toBe('우주 · SaturnLoft');
  });
});
