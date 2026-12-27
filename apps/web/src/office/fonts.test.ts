import { describe, expect, it } from 'vitest';
import { nameFont, PIXEL_FONT, truncateName, UI_FONT } from './fonts.ts';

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

describe('truncateName (B9)', () => {
  it('keeps short names and cuts long ones with ASCII dots so the plate keeps the pixel font', () => {
    expect(truncateName('oma-dev', 14)).toBe('oma-dev');
    const cut = truncateName('qa-waiting-user', 14);
    expect(cut).toBe('qa-waiting-...');
    expect(cut).toHaveLength(14);
    expect(nameFont(cut)).toBe(PIXEL_FONT);
  });
});
