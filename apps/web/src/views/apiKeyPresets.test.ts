import { describe, expect, it } from 'vitest';
import { applyPreset, KEY_PRESETS, keyRequest, presetOf, type KeyForm } from './ApiKeys.tsx';
import { setLang } from '../i18n/index.ts';

const base: KeyForm = { preset: 'openai', provider: 'openai', name: '', nameTouched: false, apiKey: '', baseUrl: '', model: '' };

describe('API key presets (brief-15 §3-5)', () => {
  it('groups: 5 cloud presets, 4 on this computer (incl. custom)', () => {
    expect(KEY_PRESETS.filter((p) => p.group === 'cloud').map((p) => p.id)).toEqual(['openai', 'anthropic', 'gemini', 'openrouter', 'groq']);
    expect(KEY_PRESETS.filter((p) => p.group === 'local').map((p) => p.id)).toEqual(['lmstudio', 'llamacpp', 'vllm', 'custom']);
  });

  it('picking a local preset fills the address and a default name; it saves without a key', () => {
    setLang('en');
    const f = { ...applyPreset(base, 'lmstudio'), model: 'qwen' };
    expect(f.baseUrl).toBe('http://localhost:1234/v1');
    expect(f.name).toBe('LM Studio (this computer)');
    const r = keyRequest(f);
    expect(r.ok).toBe(true);
    expect(r.body).toEqual({ provider: 'openai-compatible', name: 'LM Studio (this computer)', apiKey: '', model: 'qwen', baseUrl: 'http://localhost:1234/v1' });
  });

  it('cloud presets need a key and fall back to the default model', () => {
    const f = applyPreset(base, 'anthropic');
    expect(keyRequest(f).ok).toBe(false);
    const r = keyRequest({ ...f, apiKey: 'sk-ant-x' });
    expect(r.ok).toBe(true);
    expect(r.body).toEqual({ provider: 'anthropic', name: 'Anthropic', apiKey: 'sk-ant-x', model: 'claude-sonnet-4-5' });
    const g = keyRequest({ ...applyPreset(base, 'groq'), apiKey: 'gsk' });
    expect(g.body.baseUrl).toBe('https://api.groq.com/openai/v1');
    expect(g.body.model).toBe(presetOf('groq').model);
  });

  it('a typed name survives switching presets; custom needs an address', () => {
    const typed = { ...applyPreset(base, 'vllm'), name: 'Lab box', nameTouched: true };
    expect(applyPreset(typed, 'llamacpp').name).toBe('Lab box');
    const custom = { ...applyPreset(base, 'custom'), name: 'x', model: 'm' };
    expect(custom.baseUrl).toBe('');
    expect(keyRequest(custom).ok).toBe(false);
    expect(keyRequest({ ...custom, baseUrl: 'http://127.0.0.1:9000/v1' }).ok).toBe(true);
  });
});
