import type { HarnessContext as CoreHarnessContext } from '@oma/harness-core';
import type { Bus } from '../bus.ts';
import type { LlmClient } from '../adapters/apiKey.ts';

export type { Harness } from '@oma/harness-core';

/** 서버가 하네스에 넘기는 컨텍스트: 코어의 HarnessContext에서 bus·llm을 구체 타입으로 */
export interface HarnessContext extends CoreHarnessContext {
  bus: Bus;
  llm: LlmClient;
}
