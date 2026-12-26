export const PIXEL_FONT = 'Silkscreen, system-ui, sans-serif';
export const UI_FONT = 'system-ui, -apple-system, "Apple SD Gothic Neo", sans-serif';

/** Silkscreen으로 제대로 나오는 글자만. */
const PIXEL_SAFE = /^[A-Za-z0-9 .,:;_\-+/()[\]#!?'"]*$/;

/** 그 밖의 글자(한글, & 등)가 하나라도 있으면 이름표 전체를 system-ui로. */
export function nameFont(name: string): string {
  return PIXEL_SAFE.test(name) ? PIXEL_FONT : UI_FONT;
}
