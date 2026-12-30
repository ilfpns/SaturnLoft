// When may build.mjs reuse an existing apps/web/dist instead of running vite build again? (sec-21 S21-1)
// Only inside a plain `pnpm build` / `pnpm -r build` (lifecycle "build"), where @oma/web was just built as a devDependency
// and a second vite build would collide. Packing (scripts/pack.mjs runs build.mjs with no lifecycle) and a direct
// `node scripts/build.mjs` always build fresh, so a stale or planted dist (other branch, mtime-preserving copy,
// leftover files) can never be shipped, and docs/release.md "release:pack rebuilds dist/" stays true.

/** @param {{ lifecycle: string | undefined; indexMtime: number | null; inputsMtime: number }} o */
export function canReuseWebDist({ lifecycle, indexMtime, inputsMtime }) {
  return lifecycle === 'build' && indexMtime !== null && indexMtime >= inputsMtime;
}
