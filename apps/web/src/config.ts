/** App-wide links. One place to change them (the landing has its own copy in site/site.config.json). */

export const REPO_URL = 'https://github.com/ilfpns/SaturnLoft';

/** "Buy the developer a coffee" link (GitHub Sponsors / Buy Me a Coffee / Ko-fi — not chosen yet). Empty → no coffee link anywhere. */
export const SPONSOR_URL = '';

/** Only plain https:// URLs become links; anything else (empty, typo, other schemes) hides the link. */
export function safeHttpsUrl(url: string): string | undefined {
  const v = url.trim();
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !/[\s"'<>\\]/.test(v) ? u.href : undefined;
  } catch {
    return undefined;
  }
}
