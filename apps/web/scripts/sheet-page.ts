// 별 요정 확대 시트 (검증용). shot-design.mjs가 Vite 개발 서버에서 이 모듈을 불러 그린다.
// 공급자 규칙 × 세션 시드, 포즈 7개(dock 포함), claude-code 세 세션 + master(토성 고리)를 실제 StarView로 그려 4배로 확대한다.
import { Application, Container, Graphics, Text, TextureStyle } from 'pixi.js';
import type { AgentKind, AgentSource } from '@oma/shared';
import { StarView } from '../src/office/StarView.ts';
import { poseFrame, starColor, isWorking, type StarPose } from '../src/office/star.ts';
import { STATION } from '../src/office/palette.ts';

const SCALE = 4;
const CELL = 46;
const LABEL_W = 150;
const SOURCES: AgentSource[] = ['claude-code', 'codex', 'api', 'ollama', 'webhook'];
const POSES: [StarPose, AgentKind][] = [
  ['type', 'tool'],
  ['type', 'thinking'],
  ['raise', 'waiting-user'],
  ['error', 'error'],
  ['walk', 'idle'],
  ['dock', 'idle'],
  ['sleep', 'idle'],
];

export async function renderSheet(host: HTMLElement): Promise<void> {
  TextureStyle.defaultOptions.scaleMode = 'nearest';
  document.querySelector('#root')?.remove();
  const rows = SOURCES.length + 2;
  const colsN = POSES.length;
  const width = LABEL_W + colsN * CELL * SCALE;
  const height = rows * CELL * SCALE;
  const app = new Application();
  await app.init({ width, height, background: 0x0b0d16, antialias: false, roundPixels: true, preference: 'webgl' });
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
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < colsN; c++) {
      bg.rect(c * CELL + 1, r * CELL + 1, CELL - 2, CELL - 2).fill(r === rows - 1 ? STATION.deckA : 0x121628);
    }
  world.addChild(bg);

  const label = (text: string, row: number) => {
    const t = new Text({ text, style: { fontFamily: 'Silkscreen, monospace', fontSize: 14, fill: 0xf0ebe0 } });
    t.position.set(10, row * CELL * SCALE + (CELL * SCALE) / 2 - 8);
    app.stage.addChild(t);
  };
  const star = (id: string, source: AgentSource, master: boolean, pose: StarPose | 'raw', status: AgentKind, c: number, r: number, t = 1.3) => {
    const v = new StarView(id, source, master, () => {});
    // raw = 포즈를 입히지 않은 위성별 배치 (reduced-motion의 error 포즈는 위치를 바꾸지 않는다)
    const f = pose === 'raw' ? poseFrame(v.base, 'error', 'idle', 0, v.seed, true) : poseFrame(v.base, pose, status, t, v.seed, false, 1);
    v.update(f, starColor(status), isWorking(status));
    v.root.position.set(c * CELL + CELL / 2, r * CELL + CELL / 2 - 2);
    world.addChild(v.root);
  };

  // 공급자 규칙 × 세션 (같은 공급자라도 모양이 다르다)
  SOURCES.forEach((source, r) => {
    label(source, r);
    for (let c = 0; c < colsN; c++) star(`sheet-${source}-${c}`, source, false, 'raw', 'idle', c, r);
  });
  // 포즈 6개 (보조 신호: ? ! z)
  const pr = SOURCES.length;
  label('poses', pr);
  POSES.forEach(([pose, status], c) => star('sheet-pose', 'claude-code', false, pose, status, c, pr, 0.2));
  // claude-code 세 세션 + master
  const mr = SOURCES.length + 1;
  label('cc x3 + master', mr);
  ['session-a1', 'session-b2', 'session-c3'].forEach((id, c) => star(id, 'claude-code', false, 'raw', 'idle', c, mr));
  star('session-master', 'claude-code', true, 'raw', 'idle', 4, mr);
  star('session-master', 'claude-code', true, 'type', 'thinking', 5, mr);
  star('session-master', 'claude-code', true, 'dock', 'idle', 6, mr);
  app.render();
}
