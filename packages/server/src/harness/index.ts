import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Harness } from './types.ts';
import { noopHarness } from './noop.ts';

export type { Harness, HarnessContext } from './types.ts';
export { noopHarness } from './noop.ts';

function isHarness(v: unknown): v is Harness {
  return typeof v === 'object' && v !== null && typeof (v as Harness).plan === 'function' && typeof (v as Harness).id === 'string';
}

/**
 * env OMA_HARNESS(모듈 경로)가 있으면 불러오고, 없으면 noop.
 * 모듈은 Harness 객체를 default 또는 `harness`로 내보내거나, 인자 없이 Harness를 돌려주는 함수를 default로 내보낸다.
 */
export async function loadHarness(spec: string | undefined = process.env.OMA_HARNESS): Promise<Harness> {
  if (!spec) return noopHarness;
  const url = /^[./]|^[A-Za-z]:\\/.test(spec) ? pathToFileURL(resolve(spec)).href : spec;
  const mod = (await import(url)) as { default?: unknown; harness?: unknown };
  let h: unknown = mod.default ?? mod.harness;
  if (typeof h === 'function') h = await (h as () => unknown)();
  if (!isHarness(h)) throw new Error(`OMA_HARNESS (${spec}) does not export a Harness (needs id and plan)`);
  return h;
}
