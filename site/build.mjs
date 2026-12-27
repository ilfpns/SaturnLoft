#!/usr/bin/env node
// Landing-site build: copies site/src → site/dist and fills the {{TOKENS}} from site/site.config.json.
// No dependencies (runs on the Cloudflare Pages build image). Usage: node site/build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, 'src');
const OUT = path.join(here, 'dist');
const TEXT = new Set(['.html', '.css', '.js', '.txt', '.xml', '.svg', '']); // '' = _headers

const cfg = JSON.parse(fs.readFileSync(path.join(here, 'site.config.json'), 'utf8'));
const fail = (msg) => { console.error(`site build: ${msg}`); process.exit(1); };

// values land in HTML attributes and JS string literals, so keep them to a safe alphabet
const plain = /^[A-Za-z0-9 ._-]+$/;
if (!plain.test(cfg.name ?? '')) fail('name: letters, digits, space . _ - only');
if (!Array.isArray(cfg.wordmark) || cfg.wordmark.length !== 2 || !cfg.wordmark.every((w) => typeof w === 'string' && /^[A-Za-z0-9 ._-]*$/.test(w))) fail('wordmark: two plain strings [plain, accent]');
if (!/^[a-z0-9@/._-]+$/.test(cfg.npmPackage ?? '')) fail('npmPackage: invalid');
const url = (key, v, { slash = false } = {}) => {
  if (v === '' || v == null) return '';
  let u;
  try { u = new URL(v); } catch { fail(`${key}: not a URL`); }
  if (u.protocol !== 'https:') fail(`${key}: must be https://`);
  if (/["'<>\s\\]/.test(v)) fail(`${key}: unsafe characters`);
  return slash && !v.endsWith('/') ? `${v}/` : v;
};
const repoUrl = url('repoUrl', cfg.repoUrl).replace(/\/$/, '');
if (!repoUrl) fail('repoUrl is required');
const tokens = {
  NAME: cfg.name,
  WORDMARK_A: cfg.wordmark[0],
  WORDMARK_B: cfg.wordmark[1],
  NPM_PACKAGE: cfg.npmPackage,
  REPO_URL: repoUrl,
  SITE_URL: url('siteUrl', cfg.siteUrl, { slash: true }), // '' → relative og:image, no canonical/og:url/sitemap
  FORM_URL: url('formUrl', cfg.formUrl),                  // '' → "coming soon" button
  SPONSOR_URL: url('sponsorUrl', cfg.sponsorUrl),         // '' → no "buy me a coffee" button
};

function render(text, file) {
  // <!--if:SITE_URL-->…<!--/if--> blocks survive only when the value is set
  let out = text.replace(/<!--if:([A-Z_]+)-->([\s\S]*?)<!--\/if-->/g, (_, k, body) => (tokens[k] ? body : ''));
  out = out.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in tokens ? tokens[k] : fail(`${file}: unknown token ${m}`)));
  if (/\{\{|<!--(if:|\/if)/.test(out)) fail(`${file}: unresolved template syntax`);
  return out;
}

fs.rmSync(OUT, { recursive: true, force: true });
let total = 0;
(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const from = path.join(dir, ent.name);
    const to = path.join(OUT, path.relative(SRC, from));
    if (ent.isDirectory()) { walk(from); continue; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (TEXT.has(path.extname(ent.name))) fs.writeFileSync(to, render(fs.readFileSync(from, 'utf8'), path.relative(SRC, from)));
    else fs.copyFileSync(from, to);
    const size = fs.statSync(to).size;
    if (size >= 25 * 1024 * 1024) fail(`${ent.name} is over the 25 MiB Pages limit`);
    total += size;
  }
})(SRC);
if (tokens.SITE_URL) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${tokens.SITE_URL}</loc></url>\n</urlset>\n`;
  fs.writeFileSync(path.join(OUT, 'sitemap.xml'), xml);
  total += xml.length;
}
console.log(`site build: ${path.relative(process.cwd(), OUT) || OUT} (${total} bytes)${tokens.SITE_URL ? '' : ' — siteUrl empty: no canonical/og:url/sitemap'}${tokens.FORM_URL ? '' : ' — formUrl empty: reserve button shows "coming soon"'}${tokens.SPONSOR_URL ? '' : ' — sponsorUrl empty: no coffee button'}`);
