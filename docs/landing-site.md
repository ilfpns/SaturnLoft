# Landing site

Static page with a tiny, dependency-free build that fills placeholders. Hosted on Cloudflare Pages via Git integration (auto-deploy on push).

## Cloudflare Pages settings
- Framework preset: None
- Build command: `node site/build.mjs`
- Build output directory: `site/dist`
- Root directory: *(repo root)*
- **Web Analytics: keep OFF** for this project (Pages → project → Metrics / Web Analytics). The page promises "no trackers or cookies"; enabling Cloudflare Web Analytics injects a beacon script and makes that claim false (the strict CSP would also block it and log console errors).

`site/src/_headers` (copied to the output) sets the CSP and security headers. `site/dist/` is git-ignored.

## One place to edit: `site/site.config.json`
| key | used for |
|---|---|
| `name` | product name everywhere (title, meta, copy in all 4 languages via `{{NAME}}`) |
| `wordmark` | header/footer wordmark `[plain, green accent]` |
| `npmPackage` | the `npx …` install command |
| `repoUrl` | GitHub, LICENSE and PRIVACY.md links |
| `siteUrl` | canonical, `og:url`, absolute `og:image`/`twitter:image`, `robots.txt` Sitemap line, generated `sitemap.xml`. Empty → those are omitted (og:image stays relative). |
| `formUrl` | early-bird "Reserve" button. Empty → non-clickable "coming soon". |

URLs must be `https://`; the build fails on invalid values or unresolved `{{TOKENS}}`. Note for a rename: Korean copy uses the particle `는` after `{{NAME}}` — check it still fits the new name.

## Other edit points
- **Text**: English is `site/src/index.html`; Korean / Chinese / Japanese are the dictionaries in `site/src/main.js` (same `data-i18n` keys).
- **macOS app**: postponed — the hero shows a non-clickable label; no download link.
- **Hero video** (optional): see the comment in the hero `<figure>`; keep each file < 25 MiB (Pages limit), muted/loop/playsinline, PNG poster.

Local preview: `node site/build.mjs`, then any static server on `site/dist` (e.g. `npx serve site/dist -l 5973`; it doesn't apply `_headers`).
