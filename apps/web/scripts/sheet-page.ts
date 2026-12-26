// 캐릭터 상태별 확대 시트 (검증용). shot-design.mjs가 Vite 개발 서버에서 이 모듈을 불러 그린다.
// 모든 상태 × 여러 명을 실제 책상(DeskView)으로 그리고, 걷기 프레임·보조 의자 줄을 덧붙여 4배로 확대한다.
import { Application, Container, Graphics, Text, TextureStyle } from 'pixi.js';
import type { AgentKind, AgentSource, AgentState } from '@oma/shared';
import { DeskView, SubView } from '../src/office/Character.ts';
import { lookFor } from '../src/office/palette.ts';
import { walkerContext } from '../src/office/people.ts';
import { drawFloor } from '../src/office/sprites.ts';

const SCALE = 4;
const CELL_W = 64;
const CELL_H = 60;
const LABEL_W = 120;
const STATES: AgentKind[] = ['idle', 'online', 'thinking', 'tool', 'writing', 'waiting-user', 'error', 'done', 'offline'];
const PEOPLE: [string, AgentSource][] = [
  ['sheet-a', 'claude-code'],
  ['sheet-b7', 'codex'],
  ['sheet-c', 'api'],
  ['sheet-d3', 'ollama'],
  ['sheet-e', 'webhook'],
  ['sheet-f9', 'claude-code'],
];

function agent(id: string, source: AgentSource, status: AgentKind, now: number): AgentState {
  return { id, name: id, source, status, lastTs: now, statusSince: now, tokens: { in: 0, out: 0 }, log: [] } as unknown as AgentState;
}

export async function renderSheet(host: HTMLElement): Promise<void> {
  TextureStyle.defaultOptions.scaleMode = 'nearest';
  document.querySelector('#root')?.remove();
  const rows = STATES.length + 2;
  const width = LABEL_W + PEOPLE.length * CELL_W * SCALE;
  const height = rows * CELL_H * SCALE;
  const app = new Application();
  await app.init({ width, height, background: 0x121318, antialias: false, roundPixels: true, preference: 'webgl' });
  app.canvas.id = 'oma-sheet';
  app.canvas.style.display = 'block';
  host.style.margin = '0';
  host.appendChild(app.canvas);
  app.ticker.stop();

  const world = new Container();
  world.scale.set(SCALE);
  world.x = LABEL_W;
  app.stage.addChild(world);
  const bg = new Graphics();
  drawFloor(bg, { x: 0, y: 0, w: PEOPLE.length * CELL_W, h: rows * CELL_H });
  world.addChild(bg);

  const label = (text: string, row: number) => {
    const t = new Text({ text, style: { fontFamily: 'Silkscreen, monospace', fontSize: 14, fill: 0xf0ebe0 } });
    t.position.set(10, row * CELL_H * SCALE + (CELL_H * SCALE) / 2 - 8);
    app.stage.addChild(t);
  };

  const now = 100_000;
  STATES.forEach((status, r) => {
    label(status, r);
    PEOPLE.forEach(([id, source], c) => {
      const a = agent(id, source, status, now);
      const v = new DeskView(id, a, () => {}, false);
      v.root.position.set(c * CELL_W + 4, r * CELL_H - 2);
      world.addChild(v.root);
      // 상태가 1초 전에 시작된 것으로 (done 반짝임 안, 전환 프레임 밖). 사람마다 위상이 달라 포즈가 섞인다
      v.update(a, now + c * 137, now - 1000, { reduced: false, trip: null });
    });
  });

  // 걷기: 앞 4프레임, 뒷모습, 커피 들고
  const wr = STATES.length;
  label('walk / coffee', wr);
  PEOPLE.forEach(([id, source], c) => {
    const look = lookFor(id, source);
    const frames: [number, boolean, boolean][] = [
      [0, false, false],
      [1, false, false],
      [2, false, false],
      [3, false, false],
      [1, true, false],
      [2, false, true],
    ];
    const [step, back, carrying] = frames[c]!;
    const g = new Graphics(walkerContext(look, step, back, carrying));
    g.position.set(c * CELL_W + 24, wr * CELL_H + 18);
    world.addChild(g);
  });

  // 보조 의자 (서브에이전트): 상태별로 몇 개
  const sr = STATES.length + 1;
  label('sub seat', sr);
  const subStates: AgentKind[] = ['tool', 'thinking', 'waiting-user', 'error', 'done', 'idle'];
  PEOPLE.forEach(([id, source], c) => {
    const a = agent(id, source, subStates[c]!, now);
    const v = new SubView(id, a, () => {});
    v.root.position.set(c * CELL_W + 26, sr * CELL_H + 26);
    world.addChild(v.root);
    v.update(a, now, now - 1000, { reduced: false, trip: null });
  });

  app.render();
}
