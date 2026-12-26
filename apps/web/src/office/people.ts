import { GraphicsContext } from 'pixi.js';
import { lookKey, OFFICE, type Look } from './palette.ts';
import { PixelGrid } from './pixels.ts';

/**
 * 캐릭터 그림 (모두 코드로 찍는 오리지널 픽셀 아트).
 * 격자에 찍고 → 1px 외곽선 → GraphicsContext로 굳혀 외모·포즈별로 캐시한다.
 * 그래서 50명이 타이핑해도 프레임마다 다시 그리지 않고 context만 바꿔 끼운다.
 */

export type Arms = 'rest' | 'typeA' | 'typeB' | 'typeC' | 'chin' | 'raise' | 'wave' | 'stretch' | 'clutch' | 'yawn' | 'coffee';
export type Face = 'neutral' | 'blink' | 'up' | 'worried' | 'happy' | 'yawn';

export interface Pose {
  arms: Arms;
  /** 숨쉬기: 몸 전체가 1px 내려감 */
  bob: 0 | 1;
  face: Face;
}

export function poseKey(p: Pose): string {
  return `${p.arms}.${p.bob}.${p.face}`;
}

/** 색을 어둡게/밝게 (factor < 1 어둡게) */
export function shade(color: number, factor: number): number {
  const ch = (s: number) => Math.max(0, Math.min(255, Math.round(((color >> s) & 0xff) * factor)));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** 두 색 사이 (t=0 → a, t=1 → b) */
export function mixColor(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 0xff) * (1 - t) + ((b >> s) & 0xff) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** 캐릭터 상자: 16×31 (앉은 모습은 24행까지만 책상 위로 보인다). 원점은 상자 왼쪽 위 */
export const CHAR_W = 16;
export const CHAR_H = 31;
/** 서 있을 때 발바닥 줄 (상자 기준) */
export const FEET_Y = 30;

/** 체형별 몸통 x 범위 (양끝 포함) */
const TORSO: Record<Look['body'], readonly [number, number]> = {
  slim: [4, 11],
  regular: [3, 12],
  broad: [2, 13],
};

interface Opts {
  y0: number;
  /** 서 있는 전신 (다리까지) */
  standing: boolean;
  /** 걷기 프레임 0~3 (standing일 때) */
  step: number;
  /** 뒷모습 (위로 걸어갈 때) */
  back: boolean;
}

/** 큰 캐릭터 한 명을 격자에 찍는다 */
function paintPerson(g: PixelGrid, look: Look, pose: Pose, o: Opts): void {
  const { skin, hair, shirt } = look;
  const [tl, tr] = TORSO[look.body];
  const sleeve = shade(shirt, 0.86);
  const shirtDark = shade(shirt, 0.74);
  const skinDark = shade(skin, 0.86);
  const hairLight = mixColor(hair, 0xffffff, 0.28);
  const hairDark = shade(hair, 0.72);
  const P = (x: number, y: number, w: number, h: number, c: number) => g.rect(x, y + o.y0, w, h, c);
  const S = (x: number, y: number, c: number) => g.set(x, y + o.y0, c);
  const arms = pose.arms;
  const lift = (side: 'l' | 'r') => (o.standing && o.step === (side === 'l' ? 1 : 3) ? 1 : 0);

  // ─ 다리 (서 있을 때만): 엉덩이 + 두 다리 + 신발. 걷기 프레임마다 한쪽 발을 든다
  const bottom = o.standing ? 21 : 29;
  if (o.standing) {
    const pants = look.pants;
    const pantsDark = shade(pants, 0.75);
    P(tl, 22, tr - tl + 1, 1, pants);
    const legs: [number, 'l' | 'r'][] = [
      [look.body === 'broad' ? 4 : 5, 'l'],
      [look.body === 'broad' ? 9 : 8, 'r'],
    ];
    for (const [lx, side] of legs) {
      const up = lift(side);
      P(lx, 23, 3, 6 - up, pants);
      P(lx + 2, 23, 1, 6 - up, pantsDark);
      P(lx, 29 - up, 3, 1, OFFICE.shoe);
      if (!o.back) S(lx + (side === 'l' ? 0 : 2), 29 - up, shade(OFFICE.shoe, 1.8));
    }
  }

  // ─ 머리 뒤에 오는 것: 포니테일, 후드 모자
  if (look.hairStyle === 'ponytail' && !o.back) {
    P(12, 3, 2, 8, hair);
    P(13, 5, 1, 6, hairDark);
    S(12, 4, shade(shirt, 1.25)); // 머리끈
  }

  // ─ 머리 위로 든 팔 (머리보다 먼저)
  const upArm = (x: number, out: number) => {
    P(x, 3, 2, 10, sleeve);
    P(x + out, 0, 2, 3, skin);
  };
  if (arms === 'raise') upArm(tr + 1, 0);
  if (arms === 'wave') {
    P(tr + 1, 4, 2, 9, sleeve);
    P(tr + 2, 1, 2, 3, skin);
    S(tr + 2, 3, sleeve);
  }
  if (arms === 'stretch') {
    upArm(tl - 2, -1);
    upArm(tr + 1, 1);
  }

  // ─ 몸통 + 옷
  P(tl + 1, 12, tr - tl - 1, 1, shirt);
  P(tl, 13, tr - tl + 1, bottom - 12, shirt);
  P(tr, 13, 1, bottom - 12, shirtDark); // 오른쪽 그늘
  if (look.outfit === 'stripe') {
    const stripe = mixColor(shirt, OFFICE.shirtWhite, 0.45);
    for (let y = 14; y <= bottom; y += 3) P(tl, y, tr - tl, 1, stripe);
  } else if (look.outfit === 'hoodie' && !o.back) {
    P(5, 11, 6, 1, shirtDark);
    P(tl + 1, 12, tr - tl - 1, 1, shirtDark);
    S(6, 13, OFFICE.shirtWhite);
    S(6, 14, OFFICE.shirtWhite);
    S(9, 13, OFFICE.shirtWhite);
    S(9, 14, OFFICE.shirtWhite);
    if (o.standing) P(tl + 2, 18, tr - tl - 3, 2, shirtDark); // 주머니
  } else if (look.outfit === 'shirt' && !o.back) {
    P(5, 12, 2, 1, OFFICE.shirtWhite);
    P(9, 12, 2, 1, OFFICE.shirtWhite);
    S(6, 13, OFFICE.shirtWhite);
    S(9, 13, OFFICE.shirtWhite);
    P(7, 12, 2, 1, shade(shirt, 0.4));
    P(7, 13, 2, Math.min(7, bottom - 12), shade(shirt, 0.5));
  }
  if (o.back && look.outfit === 'hoodie') P(5, 11, 6, 3, shirtDark); // 후드 모자 (뒤)

  // ─ 목·머리
  P(7, 11, 2, 1, skinDark);
  P(4, 3, 8, 7, skin);
  P(5, 10, 6, 1, skinDark);
  P(11, 4, 1, 6, skinDark);
  S(3, 6, skinDark);
  S(3, 7, skinDark);
  S(12, 6, skinDark);
  S(12, 7, skinDark);

  // ─ 머리카락
  paintHair(g, look, o, hair, hairLight, hairDark);

  // ─ 얼굴
  if (!o.back) paintFace(g, look, pose.face, o.y0);

  // ─ 넥타이 (api 소품): 굵은 빨간 타이 + 금색 핀
  if (look.prop === 'tie' && !o.back) {
    P(6, 12, 1, 1, OFFICE.shirtWhite);
    P(9, 12, 1, 1, OFFICE.shirtWhite);
    P(7, 12, 2, 1, OFFICE.tieRed);
    P(7, 13, 2, 5, OFFICE.tieRed);
    P(6, 18, 4, 2, OFFICE.tieRed);
    P(7, 20, 2, 1, OFFICE.tieDark);
    P(9, 13, 1, 5, OFFICE.tieDark);
    P(6, 15, 4, 1, OFFICE.tieClip);
  }
  if (look.prop === 'badge' && !o.back) {
    S(6, 12, OFFICE.badgeStrap);
    S(7, 13, OFFICE.badgeStrap);
    S(9, 12, OFFICE.badgeStrap);
    S(8, 13, OFFICE.badgeStrap);
    P(7, 14, 3, 4, OFFICE.badgeCard);
    P(7, 14, 3, 1, OFFICE.badgeStrap);
  }

  // ─ 앞쪽 팔
  const restArm = (x: number, side: 'l' | 'r') => {
    const swing = o.standing && o.step % 2 === 1 ? (o.step === (side === 'l' ? 1 : 3) ? -1 : 1) : 0;
    P(x, 13, 2, 8 + swing, sleeve);
    P(x, 21 + swing, 2, 2, skin);
  };
  const typeArm = (side: 'l' | 'r', up: number) => {
    const x = side === 'l' ? tl - 2 : tr + 1;
    const inX = side === 'l' ? tl - 1 : tr - 1;
    const hand = side === 'l' ? tl + 1 : tr - 2;
    P(x, 13, 2, 5, sleeve);
    P(inX, 18, 2, 2, sleeve);
    P(hand, 20 - up, 2, 2, skin);
  };
  const L = tl - 2;
  const R = tr + 1;
  switch (arms) {
    case 'rest':
      restArm(L, 'l');
      restArm(R, 'r');
      break;
    case 'typeA':
    case 'typeB':
    case 'typeC':
      typeArm('l', arms === 'typeA' ? 1 : 0);
      typeArm('r', arms === 'typeB' ? 1 : 0);
      break;
    case 'chin':
    case 'yawn':
      typeArm('l', 0);
      P(R, 13, 2, 6, sleeve);
      P(tr - 1, 18, 3, 2, sleeve); // 팔꿈치
      P(9, 12, 2, 6, sleeve);
      if (arms === 'chin') P(8, 10, 3, 2, skin);
      else P(7, 8, 3, 2, skin); // 하품: 입 가리기
      break;
    case 'raise':
    case 'wave':
      restArm(L, 'l');
      break;
    case 'stretch':
      break;
    case 'clutch':
      // 머리 감싸기: 양손이 귀 옆
      P(L, 13, 2, 2, sleeve);
      P(L, 7, 2, 6, sleeve);
      P(2, 4, 2, 4, skin);
      P(R, 13, 2, 2, sleeve);
      P(R, 7, 2, 6, sleeve);
      P(12, 4, 2, 4, skin);
      break;
    case 'coffee':
      restArm(L, 'l');
      P(R, 13, 2, 4, sleeve);
      P(tr - 1, 17, 3, 1, sleeve);
      P(tr - 2, 16, 2, 2, skin);
      P(tr - 5, 14, 3, 4, OFFICE.shirtWhite); // 머그
      P(tr - 5, 14, 3, 1, OFFICE.coffee);
      break;
  }

  // ─ 머리 위 소품
  if (look.prop === 'headset') {
    P(4, 1, 8, 1, OFFICE.headsetBand);
    S(3, 2, OFFICE.headsetBand);
    S(12, 2, OFFICE.headsetBand);
    P(2, 5, 2, 4, OFFICE.headsetCup);
    P(12, 5, 2, 4, OFFICE.headsetCup);
    S(2, 5, shade(OFFICE.headsetCup, 1.25));
    if (!o.back) {
      S(4, 9, OFFICE.headsetBand);
      P(5, 10, 2, 1, OFFICE.headsetBand);
      S(7, 10, OFFICE.headsetCup); // 마이크
    }
  } else if (look.prop === 'cap') {
    P(5, 0, 6, 1, OFFICE.capTop);
    P(4, 1, 8, 3, OFFICE.capTop);
    S(6, 1, shade(OFFICE.capTop, 1.3));
    if (!o.back) {
      S(7, 2, OFFICE.white); // 로고
      P(3, 4, 11, 1, OFFICE.capBrim);
    } else P(4, 4, 8, 1, OFFICE.capBrim);
  } else if (look.prop === 'glasses' && !o.back) {
    // 굵은 테 안경: 4×4 테 두 개 + 다리
    for (const gx of [4, 8]) {
      P(gx, 5, 4, 1, OFFICE.glassFrame);
      P(gx, 8, 4, 1, OFFICE.glassFrame);
      P(gx, 6, 1, 2, OFFICE.glassFrame);
      P(gx + 3, 6, 1, 2, OFFICE.glassFrame);
      P(gx + 1, 6, 2, 2, OFFICE.glassLens);
      S(gx + 2, 7, pose.face === 'blink' || pose.face === 'happy' || pose.face === 'yawn' ? OFFICE.glassLens : OFFICE.eye);
    }
    S(3, 6, OFFICE.glassFrame);
    S(12, 6, OFFICE.glassFrame);
  }
}

function paintHair(g: PixelGrid, look: Look, o: Opts, hair: number, light: number, dark: number): void {
  const P = (x: number, y: number, w: number, h: number, c: number) => g.rect(x, y + o.y0, w, h, c);
  const S = (x: number, y: number, c: number) => g.set(x, y + o.y0, c);
  const style = look.hairStyle;
  if (style === 'buzz') {
    P(5, 2, 6, 1, dark);
    P(4, 3, 8, 1, dark);
    if (o.back) P(4, 4, 8, 4, mixColor(dark, look.skin, 0.5));
    return;
  }
  if (style === 'curly') {
    P(5, 0, 2, 1, hair);
    P(9, 0, 2, 1, hair);
    P(3, 1, 10, 1, hair);
    P(2, 2, 12, 2, hair);
    P(2, 4, 3, 1, hair);
    P(11, 4, 3, 1, hair);
    P(6, 4, 2, 1, hair);
    P(2, 5, 2, 4, hair);
    P(12, 5, 2, 4, hair);
    S(5, 0, light);
    S(3, 2, light);
    S(9, 1, light);
    P(2, 8, 2, 1, dark);
    P(12, 8, 2, 1, dark);
    if (o.back) P(4, 4, 8, 6, hair);
    return;
  }
  // 공통 정수리
  P(5, 2, 6, 1, hair);
  P(4, 3, 8, 1, hair);
  P(6, 2, 2, 1, light);
  if (o.back) {
    // 뒷모습: 뒤통수 전체
    P(4, 4, 8, 6, hair);
    P(4, 9, 8, 1, dark);
    if (style === 'long') P(3, 4, 10, 10, hair);
    if (style === 'bob') P(3, 4, 10, 7, hair);
    if (style === 'ponytail') {
      P(7, 9, 2, 5, hair);
      S(7, 9, shade(look.shirt, 1.25));
    }
    if (style === 'spiky') {
      S(4, 1, hair);
      S(7, 1, hair);
      S(10, 1, hair);
    }
    return;
  }
  switch (style) {
    case 'crop':
      P(4, 4, 5, 1, hair);
      S(11, 4, hair);
      S(4, 5, dark);
      S(11, 5, dark);
      break;
    case 'long':
      P(4, 4, 4, 1, hair);
      P(11, 4, 1, 1, hair);
      P(3, 4, 1, 11, hair);
      P(12, 4, 1, 11, hair);
      P(4, 5, 1, 5, dark);
      P(11, 5, 1, 5, dark);
      break;
    case 'spiky':
      g.bitmap(4, 0 + o.y0, ['#..#..#', '##.##.##'], hair);
      S(11, 1, hair);
      P(4, 4, 8, 1, hair);
      S(5, 5, dark);
      S(8, 5, dark);
      S(10, 5, dark);
      break;
    case 'bob':
      P(3, 3, 10, 2, hair);
      P(3, 5, 1, 6, hair);
      P(12, 5, 1, 6, hair);
      P(4, 5, 1, 3, dark);
      P(11, 5, 1, 3, dark);
      P(5, 4, 6, 1, dark);
      break;
    case 'ponytail':
      P(4, 4, 3, 1, hair);
      P(9, 4, 3, 1, hair);
      S(4, 5, dark);
      break;
    case 'swept':
      P(4, 4, 6, 1, hair);
      P(4, 5, 3, 1, hair);
      S(9, 5, dark);
      S(11, 4, hair);
      S(11, 5, dark);
      S(4, 6, dark);
      break;
  }
}

function paintFace(g: PixelGrid, look: Look, face: Face, y0: number): void {
  const S = (x: number, y: number, c: number) => g.set(x, y + y0, c);
  const e = OFFICE.eye;
  switch (face) {
    case 'neutral':
      S(6, 6, e);
      S(6, 7, e);
      S(9, 6, e);
      S(9, 7, e);
      S(7, 9, shade(look.skin, 0.72));
      S(8, 9, shade(look.skin, 0.72));
      break;
    case 'blink':
      S(5, 7, e);
      S(6, 7, e);
      S(9, 7, e);
      S(10, 7, e);
      break;
    case 'up':
      S(7, 6, e);
      S(10, 6, e);
      S(6, 5, shade(look.skin, 0.7));
      S(9, 5, shade(look.skin, 0.7));
      break;
    case 'worried':
      S(5, 5, e);
      S(10, 5, e);
      S(6, 7, e);
      S(9, 7, e);
      S(7, 9, OFFICE.mouth);
      S(8, 9, OFFICE.mouth);
      S(7, 8, OFFICE.mouth);
      S(8, 8, OFFICE.mouth);
      break;
    case 'happy':
      S(5, 7, e);
      S(6, 6, e);
      S(9, 6, e);
      S(10, 7, e);
      S(7, 9, OFFICE.mouth);
      S(8, 9, OFFICE.mouth);
      S(5, 8, mixColor(look.skin, 0xe0533f, 0.35));
      S(10, 8, mixColor(look.skin, 0xe0533f, 0.35));
      break;
    case 'yawn':
      S(5, 7, e);
      S(6, 7, e);
      S(9, 7, e);
      S(10, 7, e);
      S(7, 9, OFFICE.mouth);
      S(8, 9, OFFICE.mouth);
      break;
  }
}

/** 작은 캐릭터 (서브에이전트, 보조 의자): 10×14 */
function paintSmall(g: PixelGrid, look: Look, pose: Pose): void {
  const { skin, hair, shirt } = look;
  const sleeve = shade(shirt, 0.86);
  const y0 = pose.bob;
  const P = (x: number, y: number, w: number, h: number, c: number) => g.rect(x, y + y0, w, h, c);
  const S = (x: number, y: number, c: number) => g.set(x, y + y0, c);
  const arms = pose.arms;
  if (arms === 'raise' || arms === 'wave') {
    P(9, 1, 1, 6, sleeve);
    P(arms === 'wave' ? 9 : 8, -1, 2, 2, skin);
  }
  if (arms === 'stretch') {
    P(0, 1, 1, 6, sleeve);
    P(9, 1, 1, 6, sleeve);
    P(-1, -1, 2, 2, skin);
    P(9, -1, 2, 2, skin);
  }
  P(2, 6, 6, 8, shirt);
  P(1, 7, 8, 7, shirt);
  P(8, 7, 1, 7, shade(shirt, 0.74));
  if (look.outfit === 'stripe') {
    P(1, 9, 8, 1, mixColor(shirt, OFFICE.shirtWhite, 0.45));
    P(1, 12, 8, 1, mixColor(shirt, OFFICE.shirtWhite, 0.45));
  }
  P(2, 1, 6, 5, skin);
  P(7, 2, 1, 4, shade(skin, 0.86));
  // 머리카락 (간단히)
  P(2, 0, 6, 1, hair);
  P(1, 1, 8, 1, hair);
  if (look.hairStyle === 'long' || look.hairStyle === 'bob') {
    P(1, 2, 1, look.hairStyle === 'long' ? 6 : 4, hair);
    P(8, 2, 1, look.hairStyle === 'long' ? 6 : 4, hair);
  } else if (look.hairStyle === 'spiky') {
    S(2, -1, hair);
    S(5, -1, hair);
    S(7, -1, hair);
  } else if (look.hairStyle === 'curly') {
    P(0, 0, 10, 2, hair);
    P(0, 2, 1, 3, hair);
    P(9, 2, 1, 3, hair);
  } else if (look.hairStyle !== 'buzz') P(2, 2, 3, 1, hair);
  // 눈
  if (pose.face === 'blink' || pose.face === 'happy' || pose.face === 'yawn') {
    P(3, 3, 1, 1, OFFICE.eye);
    P(6, 3, 1, 1, OFFICE.eye);
  } else {
    P(3, 3, 1, 2, OFFICE.eye);
    P(6, 3, 1, 2, OFFICE.eye);
  }
  if (pose.face === 'yawn' || pose.face === 'worried') P(4, 5, 2, 1, OFFICE.mouth);
  // 팔
  if (arms === 'typeA' || arms === 'typeB' || arms === 'typeC' || arms === 'chin' || arms === 'yawn') {
    P(0, 8, 1, 3, sleeve);
    P(9, 8, 1, 3, sleeve);
    P(arms === 'typeA' ? 1 : 2, 10, 2, 1, skin);
    P(arms === 'typeB' ? 7 : 6, 10, 2, 1, skin);
  } else if (arms === 'clutch') {
    P(0, 3, 1, 6, sleeve);
    P(9, 3, 1, 6, sleeve);
    P(0, 2, 2, 2, skin);
    P(8, 2, 2, 2, skin);
  } else if (arms !== 'stretch') {
    P(0, 8, 1, 4, sleeve);
    if (arms === 'rest' || arms === 'coffee') P(9, 8, 1, 4, sleeve);
  }
  // 소품
  if (look.prop === 'headset') {
    P(1, 0, 8, 1, OFFICE.headsetBand);
    P(0, 2, 1, 3, OFFICE.headsetCup);
    P(9, 2, 1, 3, OFFICE.headsetCup);
  } else if (look.prop === 'cap') {
    P(1, -1, 8, 2, OFFICE.capTop);
    P(1, 1, 9, 1, OFFICE.capBrim);
  } else if (look.prop === 'glasses') {
    P(2, 3, 6, 1, OFFICE.glassFrame);
    S(3, 3, OFFICE.glassLens);
    S(6, 3, OFFICE.glassLens);
  } else if (look.prop === 'tie') {
    P(4, 6, 2, 5, OFFICE.tieRed);
  } else if (look.prop === 'badge') {
    P(6, 8, 2, 2, OFFICE.badgeCard);
  }
}

const cache = new Map<string, GraphicsContext>();

function cached(key: string, build: (ctx: GraphicsContext) => void): GraphicsContext {
  let ctx = cache.get(key);
  if (!ctx) {
    ctx = new GraphicsContext();
    build(ctx);
    cache.set(key, ctx);
  }
  return ctx;
}

/** 격자 하나로 그린 사람 (테스트·시트용으로도 쓴다) */
export function personGrid(look: Look, pose: Pose, o: Partial<Opts> = {}): PixelGrid {
  const g = new PixelGrid(CHAR_W + 8, CHAR_H + 6, 4, 3);
  paintPerson(g, look, pose, { y0: pose.bob, standing: false, step: 0, back: false, ...o });
  g.outline(OFFICE.outline);
  return g;
}

/** 책상 뒤에 앉은 캐릭터 */
export function seatedContext(look: Look, pose: Pose): GraphicsContext {
  return cached(`s|${lookKey(look)}|${poseKey(pose)}`, (ctx) => personGrid(look, pose).flush(ctx));
}

/** 서서 걷는 캐릭터. step 0~3, back = 뒷모습. 원점은 상자 왼쪽 위 (발바닥 = FEET_Y) */
export function walkerContext(look: Look, step: number, back: boolean, carrying: boolean): GraphicsContext {
  const s = step % 4;
  const pose: Pose = { arms: carrying && !back ? 'coffee' : 'rest', bob: 0, face: 'neutral' };
  return cached(`w|${lookKey(look)}|${s}|${back ? 1 : 0}|${carrying ? 1 : 0}`, (ctx) => {
    // 한 발을 든 프레임은 몸이 1px 올라간다
    const y0 = s % 2 === 1 ? -1 : 0;
    personGrid(look, pose, { standing: true, step: s, back, y0 }).flush(ctx);
  });
}

/** 보조 의자의 작은 캐릭터 */
export function smallContext(look: Look, pose: Pose): GraphicsContext {
  return cached(`m|${lookKey(look)}|${poseKey(pose)}`, (ctx) => {
    const g = new PixelGrid(16, 20, 3, 3);
    paintSmall(g, look, pose);
    g.outline(OFFICE.outline);
    g.flush(ctx);
  });
}
