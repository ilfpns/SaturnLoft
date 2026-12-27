import type { ServerInfo } from '@oma/shared';
import { REPO_URL } from './config.ts';

/**
 * "Report a bug" (B38): opens the GitHub issue form prefilled with app version, OS family, Node and browser only.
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

/** Issue form URL (`.github/ISSUE_TEMPLATE/bug.yml` field ids: version, os, node, browser) */
export function bugReportUrl(info: Pick<ServerInfo, 'version' | 'os' | 'node'> | null, browser = ''): string {
  const q = new URLSearchParams({ template: 'bug.yml' });
  if (info?.version) q.set('version', info.version);
  if (info?.os) q.set('os', info.os);
  if (info?.node) q.set('node', info.node);
  if (browser) q.set('browser', browser);
  return `${REPO_URL}/issues/new?${q.toString()}`;
}

/** The browser line for both the issue form and the diagnostics text */
export function currentBrowser(): string {
  return browserName(globalThis.navigator?.userAgent ?? '');
}
