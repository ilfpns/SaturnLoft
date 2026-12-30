# Release (launch day)

How to publish the `saturnloft` npm package (`npx saturnloft`), deploy the landing site, and make the repo public.
Run everything from the repo root on an up-to-date `main` with a clean working tree. CI (`.github/workflows/ci.yml`) must be green on that commit.

## 1. npm account
```sh
npm login                 # opens the browser; use the account that will own "saturnloft"
npm whoami                # check you are logged in as the right user
npm view saturnloft       # first release: should be "404 Not Found" (name still free)
```
Enable 2FA on the npm account (Account → Two-Factor Authentication, "Authorization and writes"). `npm publish` will then ask for a one-time code.

## 2. Release check
```sh
pnpm install --frozen-lockfile
node scripts/release-check.mjs
```
It builds and packs `packages/cli` (via `packages/cli/scripts/pack.mjs`), installs the tarball into a temp dir, starts it with `--no-open` on a free port, and checks: the page (CSP, `X-Frame-Options`, title `SaturnLoft`), `/api/info`, WS handshake allowed from its own origin and rejected from a foreign Origin, foreign `Host` rejected, `LICENSE` and `THIRD_PARTY_LICENSES.txt` in the tarball (no "no license" entries), a clean packed `package.json` (no `workspace:` specs, no devDependencies, no scripts pointing at files that aren't shipped), and `--version`. It prints the tarball file list and size and ends with `OK: ready to publish …` or `FAILED: …` (non-zero exit).
Warnings (e.g. version vs git tag) don't fail the check — read them before going on.

**Do not publish if it says FAILED.**

## 3. Version
`packages/cli/package.json` → `"version"`. The first release is `0.1.0`. For later releases bump it (`npm version patch --no-git-tag-version` inside `packages/cli`, or edit by hand), commit, and tag the commit `v<version>` (the release check compares the version against `v*` tags and warns on a mismatch). npm can never reuse a published version number.

## 4. Publish
```sh
pnpm --filter saturnloft release:pack                         # → packages/cli/saturnloft-<version>.tgz
tar -xzOf packages/cli/saturnloft-<version>.tgz package/package.json   # optional: look at the published manifest
npm publish packages/cli/saturnloft-<version>.tgz --access public
rm packages/cli/saturnloft-<version>.tgz
```
`release:pack` rebuilds `dist/` (web app + bundled server + licenses) and packs a staging copy whose `package.json` has the monorepo-only parts removed (devDependencies such as `"@oma/web": "workspace:*"`, build/test scripts). Publishing the tarball runs no scripts and sends that clean manifest to the registry. **Don't** run `npm pack` / `npm publish` inside `packages/cli` — its `prepack` refuses, because that would ship the source `package.json`. Enter the 2FA code when asked.
This flow is required from 0.7.1 on (before that, `npm publish` ran inside `packages/cli` and leaked the workspace devDependency into the published manifest).

## 5. Verify
In a new terminal, outside the repo:
```sh
cd "$(mktemp -d)"
npx saturnloft@latest --version      # prints the version you just published
npx saturnloft@latest                # opens http://127.0.0.1:4317 — check the office loads
```
Also check https://www.npmjs.com/package/saturnloft (README, license AGPL-3.0-only, repository/homepage links).
npm's CDN can take a minute or two; if `@latest` still resolves the old version, wait and retry (`npx --yes saturnloft@<version>` pins it).

## 6. Rolling back
- **Do not `npm unpublish`.** After 72 hours it is not allowed for packages others depend on, and a version number can never be reused anyway.
- Mark the bad version and point people to a good one:
  ```sh
  npm deprecate saturnloft@0.1.1 "Broken release — use 0.1.2 or later"
  ```
- Then fix, bump the version, run the release check again, and publish. If the previous version was fine, you can move `latest` back right away:
  ```sh
  npm dist-tag add saturnloft@0.1.0 latest
  ```
- Undo a deprecation with `npm deprecate saturnloft@0.1.1 ""`.

## 7. Landing site (Cloudflare Pages)
Settings, edit points and the "keep Web Analytics off" note: [landing-site.md](landing-site.md).
Before launch, make sure `site/site.config.json` has the final `npmPackage` (`saturnloft`), `repoUrl`, `siteUrl` (`https://saturnloft.pages.dev`) and `formUrl`, and that the Pages deployment of the `main` commit succeeded. Open the live page and check the `npx saturnloft` command, the GitHub/LICENSE/PRIVACY links (they 404 until the repo is public), and the language switcher.

## 8. Make the repository public
Done by the master **after the user approves** — not part of the steps above.
Checklist before flipping (GitHub → Settings → General → Danger Zone → Change visibility):
- [ ] Release check OK and CI green on `main`.
- [ ] No secrets in the history (`git log -p | grep -iE "sk-|api[_-]?key|token"` reviewed; API keys only ever lived in `~/.oh-my-agents/config.json`).
- [ ] No internal-only files tracked (`.herdr/` is git-ignored; check `git ls-files`).
- [ ] README, PRIVACY.md, LICENSE, THIRD_PARTY_NOTICES.md up to date with the SaturnLoft name.
- [ ] Repo description, website (`https://saturnloft.pages.dev/`) and topics set.
- [ ] After flipping: landing-page GitHub/LICENSE/PRIVACY links and the npm page's repository link resolve.

Order on launch day: release check → publish → verify `npx` → repo public (after approval) → landing site links re-checked → announce.
