import { describe, expect, it } from 'vitest';
import { nameFont, PIXEL_FONT, UI_FONT } from './fonts.ts';

describe('nameFont', () => {
  it.each([
    ['Oh-my-Agents', PIXEL_FONT],
    ['demo tool', PIXEL_FONT],
    ['codex:new-chat (2)', PIXEL_FONT],
    ['CUDA&ROS2', UI_FONT],
    ['버스 구현', UI_FONT],
    ['web 앱', UI_FONT],
    ['50% done', UI_FONT],
  ])('%s', (name, font) => expect(nameFont(name)).toBe(font));
});
