// Published package.json for `saturnloft` (qa-22 N5). The source manifest carries the monorepo build wiring
// (devDependencies incl. "@oma/web": "workspace:*" for `pnpm -r build` order, build/test scripts pointing at scripts/ and src/,
// none of which are shipped). pack.mjs packs a staging copy whose package.json is publishManifest(source).

const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/** The manifest that goes into the tarball and the registry: no devDependencies, no scripts. */
export function publishManifest(source) {
  const { devDependencies: _dev, scripts: _scripts, ...rest } = source;
  return rest;
}

/**
 * Problems with a packed manifest (empty = clean): workspace:/link:/file: specs, devDependencies,
 * and scripts that point at files the tarball does not contain. `files` = tarball paths (no "package/" prefix).
 */
export function manifestProblems(manifest, files) {
  const problems = [];
  const shipped = new Set(files);
  for (const field of DEP_FIELDS) {
    for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
      if (typeof spec === 'string' && /^(workspace|link|file|portal):/.test(spec)) problems.push(`${field}.${name} is "${spec}"`);
    }
  }
  if (manifest.devDependencies && Object.keys(manifest.devDependencies).length) problems.push('devDependencies present');
  for (const [name, cmd] of Object.entries(manifest.scripts ?? {})) {
    // relative file arguments (scripts/build.mjs, ./x.js, src/…) must be in the tarball
    for (const tok of String(cmd).split(/\s+/)) {
      const path = tok.replace(/^["']|["']$/g, '').replace(/^\.\//, '');
      if (/^[\w.-]+(\/[\w.-]+)+$|\.(m?js|cjs|ts|sh)$/.test(path) && !shipped.has(path)) problems.push(`scripts.${name} references missing ${path}`);
    }
  }
  for (const [name, rel] of Object.entries(typeof manifest.bin === 'string' ? { [manifest.name]: manifest.bin } : (manifest.bin ?? {}))) {
    const path = String(rel).replace(/^\.\//, '');
    if (!shipped.has(path)) problems.push(`bin.${name} → missing ${path}`);
  }
  return problems;
}
