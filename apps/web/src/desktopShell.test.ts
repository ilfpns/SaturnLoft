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
