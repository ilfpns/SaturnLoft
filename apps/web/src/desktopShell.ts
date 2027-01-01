import { useSyncExternalStore } from 'react';
import type { ServerInfo } from '@oma/shared';
import type { View } from './store.ts';
import { t } from './i18n/index.ts';
import { fetchServerInfo } from './api.ts';

/**
 * The desktop app (apps/desktop) runs the same web app from its own server (`OMA_DESKTOP=1` → `/api/info.desktop`).
 * Only a few things differ there: the disconnect banner offers "restart" instead of terminal advice, and the window
 * title follows the page title. Feature-detected here; the web app is unchanged when `desktop` is missing.
 */

/** The desktop shell catches a navigation to this path and restarts its server (it never reaches the server) */
export const DESKTOP_RESTART_PATH = '/__desktop/restart';
/** The desktop menu's Settings ⌘, (window event, dispatched by the shell) */
export const OPEN_SETTINGS_EVENT = 'oma:open-settings';

let desktop = false;

/** read once at startup while the server is up; the banner needs it later, when the server may be gone */
export function noteServerInfo(info: Pick<ServerInfo, 'desktop'> | null | undefined): void {
  desktop = info?.desktop === true;
}

export function loadServerKind(): Promise<void> {
  return fetchServerInfo().then(noteServerInfo, () => undefined);
}

/** this page is served by the desktop app's own server */
export function isDesktopServer(): boolean {
  return desktop;
}

const VIEW_LABEL: Partial<Record<View, () => string>> = {
  // app-7 (qa-41 N5): the Space level of the Universe; the nav calls it "Universe" (KO 우주 either way)
  lobby: () => t('u.tab'),
  office: () => t('u.tab'),
  dashboard: () => t('tab.dashboard'),
  graph: () => t('tab.graph'),
  connections: () => t('tab.connections'),
  phone: () => t('tab.mobile'),
  help: () => t('hp.title'),
};

/** `shop · 작업 · SaturnLoft`; views without a project: `대시보드 · SaturnLoft` (also the browser tab title) */
export function pageTitle(view: View, project?: string | null): string {
  const label = VIEW_LABEL[view]?.();
  const withProject = view === 'office' || view === 'graph';
  return [withProject && project ? project : null, label, 'SaturnLoft'].filter(Boolean).join(' · ');
}

/**
 * app-7: the desktop shell tells the page what its server is doing (Rust runs
 * `window.dispatchEvent(new CustomEvent('oma:server-state', { detail }))` in the page; the page never calls the app).
 * restarting = the app is bringing it back by itself (quiet banner, no button) · stopped = it gave up ([다시 켜기]) ·
 * up = back: reconnect now instead of waiting out the backoff.
 */
export const SERVER_STATE_EVENT = 'oma:server-state';
export type ServerState = 'up' | 'restarting' | 'stopped';

export function serverStateOf(detail: unknown): ServerState | null {
  return detail === 'up' || detail === 'restarting' || detail === 'stopped' ? detail : null;
}

let serverState: ServerState = 'up';
const subs = new Set<() => void>();

export function setServerState(s: ServerState): void {
  if (s === serverState) return;
  serverState = s;
  for (const f of subs) f();
}

export function getServerState(): ServerState {
  return serverState;
}

export function subscribeServerState(f: () => void): () => void {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}

export function useServerState(): ServerState {
  return useSyncExternalStore(subscribeServerState, getServerState, getServerState);
}
