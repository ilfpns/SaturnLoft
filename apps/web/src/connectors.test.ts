import { describe, expect, it } from 'vitest';
import { agentKind, CONN_KINDS, hostOf, KIND_COLOR, KIND_PIXELS, kindsOf, matchesKind, REQUEST_CONNECTOR_URL, SOON, sourceKind, sourceStatusKind, sourceTags, unusedPresets } from './connectors.ts';
import { AGENT_SOURCES } from '@oma/shared';
import { setLang, t } from './i18n/index.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConnTagChip, KindTile } from './components/Kind.tsx';

describe('connector kinds (brief-15)', () => {
  it('every agent source and /api/sources id maps to one of the 6 kinds', () => {
    for (const s of AGENT_SOURCES) expect(CONN_KINDS).toContain(sourceKind(s));
    expect(sourceKind('claude-code')).toBe('cli');
    expect(sourceKind('codex')).toBe('cli');
    expect(sourceKind('gemini-cli')).toBe('cli');
    expect(sourceKind('ollama')).toBe('local');
    expect(sourceKind('api')).toBe('cloud');
    expect(sourceKind('webhook')).toBe('hook');
    expect(sourceStatusKind('herdr')).toBe('mux');
    expect(sourceStatusKind('api-key')).toBe('cloud');
  });

  it('an API key agent on this computer is a local model', () => {
    expect(agentKind({ source: 'api', meta: { local: true } })).toBe('local');
    expect(agentKind({ source: 'api', meta: { provider: 'openai' } })).toBe('cloud');
    expect(agentKind({ source: 'codex' })).toBe('cli');
  });

  it('kind colours never reuse the status colours and glyphs stay inside the 16 grid', () => {
    const status = ['#6fcf6a', '#5b8cff', '#f2c14e', '#e0533f'];
    for (const k of CONN_KINDS) expect(status).not.toContain(KIND_COLOR[k]);
    for (const px of Object.values(KIND_PIXELS)) for (const [x, y, w, h] of px) expect(x >= 0 && y >= 0 && x + w <= 16 && y + h <= 16).toBe(true);
  });

  it('tags: Gemini CLI is BETA, herdr runs the harness and is not observe-only', () => {
    expect(sourceTags('gemini-cli')).toEqual(['beta']);
    expect(sourceTags('herdr')).toEqual(['harness']);
    expect(sourceTags('herdr')).not.toContain('observe');
    expect(sourceTags('claude-code')).toEqual([]);
  });

  it('presets with a key already saved drop out of "Ready to connect" (localhost = 127.0.0.1)', () => {
    expect(hostOf('http://localhost:1234/v1')).toBe('127.0.0.1:1234');
    expect(hostOf('https://openrouter.ai/api/v1')).toBe('openrouter.ai');
    expect(unusedPresets([]).map((p) => p.id)).toEqual(['lmstudio', 'llamacpp', 'vllm', 'openrouter', 'groq']);
    expect(unusedPresets([{ baseUrl: 'http://localhost:1234/v1' }, { baseUrl: 'https://api.groq.com/openai/v1' }, {}]).map((p) => p.id)).toEqual(['llamacpp', 'vllm', 'openrouter']);
  });

  it('coming soon: multiplexers are observe-only, nothing that works today', () => {
    expect(SOON.filter((x) => x.kind === 'mux').every((x) => x.observe)).toBe(true);
    expect(SOON.map((x) => x.name)).not.toContain('herdr');
    expect(SOON.map((x) => x.name)).not.toContain('Gemini CLI');
  });

  it('kind filter and lobby glyph row (max 4 + "+N")', () => {
    expect(matchesKind('all', 'mux')).toBe(true);
    expect(matchesKind('cli', 'mux')).toBe(false);
    const a = (source: 'claude-code' | 'codex' | 'ollama' | 'api' | 'webhook', local = false) => ({ source, meta: local ? { local: true } : {} });
    expect(kindsOf([a('codex'), a('claude-code'), a('ollama')])).toEqual({ shown: ['cli', 'local'], more: 0 });
    expect(kindsOf([a('webhook'), a('api'), a('codex'), a('ollama')], 2)).toEqual({ shown: ['cli', 'cloud'], more: 2 });
  });

  it('request link opens the connector issue form', () => {
    expect(REQUEST_CONNECTOR_URL).toBe('https://github.com/ilfpns/SaturnLoft/issues/new?template=connector.yml');
  });

  it('kind and tag names exist in both languages', () => {
    setLang('ko');
    expect(t('kind.local')).toBe('로컬 모델');
    expect(t('tag.observe')).toBe('보기 전용');
    setLang('en');
    expect(t('kind.mux')).toBe('Terminal manager'); // brief-27 plain words
    expect(t('tag.harness')).toBe('Runs the harness');
    expect(t('cx.request')).toBe('Request a connector');
  });

  it('renders the kind tile (decorative unless labelled) and tags with tooltips', () => {
    setLang('en');
    const tile = renderToStaticMarkup(createElement(KindTile, { kind: 'local', size: 30 }));
    expect(tile).toContain('aria-hidden="true"');
    expect(tile).toContain('--s:30px');
    expect(tile).toContain('fill="#0e1020"');
    expect(renderToStaticMarkup(createElement(KindTile, { kind: 'cli', label: 'CLI agent' }))).toContain('aria-label="CLI agent"');
    expect(renderToStaticMarkup(createElement(ConnTagChip, { tag: 'beta' }))).toContain('title="New connector. Tell us if something looks off."');
    const obs = renderToStaticMarkup(createElement(ConnTagChip, { tag: 'observe' }));
    expect(obs).toContain('<svg');
    expect(obs).toContain('Observe only');
  });
});
