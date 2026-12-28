import type { ServerInfo } from '@oma/shared';
import { REPO_URL } from './config.ts';

/**
 * "Report a bug" (B38): opens the GitHub issue form prefilled with app version, OS family and Node only.
 * The browser is not sent in the link (qa-8 P2-7); it only appears in the diagnostics text the user copies by hand.
 * No telemetry — nothing is sent until the user reviews and submits the form on GitHub.
 */

/** Browser family + major version from a user agent (`Chrome 131`, `Safari 18`, …). Unknown → '' */
export function browserName(ua: string): string {
  const pick = (re: RegExp, name: string) => {
    const m = re.exec(ua);
    return m ? `${name} ${m[1]}` : '';
  };
  return (
    pick(/Edg\/(\d+)/, 'Edge') ||
    pick(/Firefox\/(\d+)/, 'Firefox') ||
    pick(/OPR\/(\d+)/, 'Opera') ||
    pick(/Chrome\/(\d+)/, 'Chrome') ||
    (/Safari\//.test(ua) ? pick(/Version\/(\d+)/, 'Safari') : '')
  );
}

/** Issue form URL (`.github/ISSUE_TEMPLATE/bug.yml` field ids: version, os, node) */
export function bugReportUrl(info: Pick<ServerInfo, 'version' | 'os' | 'node'> | null): string {
  const q = new URLSearchParams({ template: 'bug.yml' });
  if (info?.version) q.set('version', info.version);
  if (info?.os) q.set('os', info.os);
  if (info?.node) q.set('node', info.node);
  return `${REPO_URL}/issues/new?${q.toString()}`;
}

/** The browser line for the diagnostics text */
export function currentBrowser(): string {
  return browserName(globalThis.navigator?.userAgent ?? '');
}
