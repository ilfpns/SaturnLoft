import { rename, writeFile } from 'node:fs/promises';
import { configPath, validateConfig } from '@oma/harness-core';
import { isMsg, koText, msg, type HarnessConfig, type Msg } from '@oma/shared';
import { readRegularText } from './safeRead.ts';

/** 없으면 null, 읽거나 검증에 실패하면 { error, errorMsg? } */
export async function readConfig(root: string): Promise<HarnessConfig | null | { error: string; errorMsg?: Msg }> {
  let text: string;
  try {
    text = await readRegularText(configPath(root));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return { error: (e as Error).message };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    const m = msg('val.json', { error: (e as Error).message });
    return { error: koText(m), errorMsg: m };
  }
  const c = validateConfig(json);
  return isMsg(c) ? { error: koText(c), errorMsg: c } : c;
}

/** 임시 파일에 쓰고 이름을 바꾼다 (반쯤 쓴 파일을 남기지 않게) */
export async function writeConfig(root: string, config: HarnessConfig): Promise<void> {
  const path = configPath(root);
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`);
  await rename(tmp, path);
}
