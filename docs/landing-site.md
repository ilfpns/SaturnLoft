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
- **Text**: English is `site/src/index.html`; Korean / Chinese / Japanese are the dictionaries in `site/src/main.js` (same `data-i18n` keys). The page always starts in English; only a language the visitor picked before (localStorage `lang`) overrides it — the browser language isn't followed.
- **Line breaks**: in the dictionaries, `|` marks a phrase break (in English HTML, the same `<span class="br">` parts). On screens ≥720px each part is its own line; on narrow screens the text reflows naturally. Parts are joined with a space in en/ko and with nothing in zh/ja. Only move the `|` markers — don't reword reviewed copy.
- **Fonts**: self-hosted Space Grotesk and JetBrains Mono (variable woff2, Latin subsets) in `site/src/fonts/` with their `OFL-*.txt` license files (listed in `THIRD_PARTY_NOTICES.md`). CJK text uses system fonts. The CSP allows `font-src 'self'` only.
- **Images**: `site/src/assets/` — hero background `saturn-dither.png` (dotted pixel Saturn, `.art.dots`); hero dock = an office capture of a demo instance via `<picture>`: `station-hero.png` (2806×1110, shown at exactly 1:2 = 1403px at ≥1560px, pixelated downscale below) and `station-hero-mobile.png` (1700×1110, under 720px). `feat-*.png` are real app crops, except `feat-git.png`, a temporary mock until a fixture-repo reshoot, and `feat-nocode.png` (design-made, office + dashboard card).
- **macOS app**: postponed — the hero shows a non-clickable label; no download link.
- **Office loops**: `station-hero`, `station-hero-mobile`, `feat-office` and `feat-harness` each ship as `.webm` (VP9) + `.mp4` (H.264) + `.png` (the loop's first frame = poster/still). Regenerate all of them together with `node scripts/demo/loop.mjs --out <dir>` (demo data, leak check) and copy the 12 files into `site/src/assets/`. Markup: `data-loop="assets/<name>"` (and `data-loop-mobile` for the hero) on the `<picture>`/`<figure>`; `motion.js` lays a muted looping `<video>` over the PNG while it's on screen. Reduced motion, Save-Data or no JS → the PNG only. Keep each file < 25 MiB (Pages limit); today they're 0.03–0.7 MB.

Local preview: `node site/build.mjs`, then any static server on `site/dist` (e.g. `npx serve site/dist -l 5973`; it doesn't apply `_headers`).
