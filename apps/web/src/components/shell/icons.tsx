import saturn32 from '../../assets/brand/saturn-32.svg?raw';

/** a whole circle as two half arcs around its exact center (dev3-58: no "start at the node, almost-closed arc" shortcut) */
const ring = (cx: number, cy: number, r: number): string => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const n2 = (v: number): string => String(Math.round(v * 100) / 100);
/** a line between two circles (radius r), from edge to edge */
const link = (ax: number, ay: number, bx: number, by: number, r: number): string => {
  const d = Math.hypot(bx - ax, by - ay);
  const ux = ((bx - ax) / d) * r;
  const uy = ((by - ay) / d) * r;
  return `M${n2(ax + ux)} ${n2(ay + uy)}L${n2(bx - ux)} ${n2(by - uy)}`;
};

/** 셸 선 아이콘 (18px, currentColor 선). 직접 그린 단순 도형 */
const PATHS = {
  lobby: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  office: 'M3 6h18v13H3zM3 10h18M8 6V4h8v2',
  dashboard: 'M4 6h16M4 12h16M4 18h10',
  // Tasks: three nodes (6,7) (18,7) (12,18), r 2, joined edge to edge
  graph: ring(6, 7, 2) + ring(18, 7, 2) + ring(12, 18, 2) + link(6, 7, 18, 7, 2) + link(6, 7, 12, 18, 2) + link(18, 7, 12, 18, 2),
  connections: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17.2v.1',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.7 3.6 5.7 3.6 9s-1.1 6.3-3.6 9c-2.5-2.7-3.6-5.7-3.6-9S9.5 5.7 12 3z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1',
  menu: 'M4 7h16M4 12h16M4 17h16',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  chevronUp: 'M6 15l6-6 6 6',
  chevronDown: 'M6 9l6 6 6-6',
  close: 'M6 6l12 12M18 6L6 18',
  // branch: trunk into the circle at (6,18), a branch from the circle at (18,9) that ends on the trunk circle's edge
  git: `M6 3v12${ring(6, 18, 3)}${ring(18, 9, 3)}M18 12c0 3.5-4.5 4-9.32 4.66`,
  home: 'M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-5h4v5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  phone: 'M7.5 3h9v18h-9zM11 18h2',
  eye: 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  // 언어: 왼쪽 위 글자 획 + 오른쪽 아래 A (brief-30 §11)
  language: 'M4 5h8M8 3v2M10.5 5c-.6 3.2-2.8 5.8-6 7M6 8.5c1.2 1.6 2.8 2.8 4.5 3.5M12.5 21l4-10 4 10M14 17.5h5',
  // 펼친 책
  book: 'M12 7c-1.6-1.6-4.2-2.4-8-2.4V18c3.8 0 6.4.8 8 2.4 1.6-1.6 4.2-2.4 8-2.4V4.6c-3.8 0-6.4.8-8 2.4zM12 7v13.4',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className = '' }: { name: IconName; size?: number; className?: string }) {
  // Space (예전 로비) = 우리 픽셀 토성 로고, currentColor (brief-27 사용자 답)
  if (name === 'lobby')
    return (
      <svg className={`sh-icon sh-saturn ${className}`.trim()} width={size} height={size} viewBox="0 0 32 32" fill="currentColor" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
        <path d={LOGO_PATH} />
      </svg>
    );
  return (
    <svg className={`sh-icon ${className}`.trim()} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** 앱 로고 (saturn-32, 디자인 확정 에셋). anim = 위아래로 떠오르며 기울고 색이 은은히 바뀐다 (reduced-motion이면 정지, CSS) */
export function LogoMark({ size = 26, anim = false }: { size?: number; anim?: boolean }) {
  if (!anim) return <span className="logo-mark" style={{ width: size, height: size }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: saturn32 }} />;
  // 색 바뀜은 초록 복사본의 opacity로 (움직임 규칙: transform·opacity만)
  return (
    <span className="logo-mark logo-anim" style={{ width: size, height: size }} aria-hidden="true">
      <span className="logo-base" dangerouslySetInnerHTML={{ __html: saturn32 }} />
      <span className="logo-glint" dangerouslySetInnerHTML={{ __html: saturn32 }} />
    </span>
  );
}

/** saturn-32를 몸통 / 고리로 나눈 path (brief-13 §3-8, 합치면 원본과 같다) */
const LOGO_PLANET = 'M13 7h6v1h-6zM11 8h10v1h-10zM10 9h12v1h-12zM9 10h14v1h-14zM8 11h16v1h-16zM8 12h16v1h-16zM7 13h18v1h-18zM7 14h17v1h-17zM7 15h16v1h-16zM7 16h14v1h-14zM7 17h13v1h-13zM7 18h11v1h-11zM8 19h7v1h-7zM8 20h4v1h-4z';
const LOGO_RING = 'M24 8h4v1h-4zM23 9h7v1h-7zM26 10h4v1h-4zM27 11h3v1h-3zM27 12h2v1h-2zM26 13h3v1h-3zM25 14h3v1h-3zM24 15h2v1h-2zM23 16h2v1h-2zM4 17h2v1h-2zM21 17h3v1h-3zM3 18h3v1h-3zM20 18h2v1h-2zM24 18h1v1h-1zM3 19h2v1h-2zM18 19h2v1h-2zM22 19h2v1h-2zM2 20h3v1h-3zM15 20h3v1h-3zM20 20h4v1h-4zM2 21h4v1h-4zM12 21h4v1h-4zM18 21h5v1h-5zM2 22h11v1h-11zM16 22h6v1h-6zM4 23h4v1h-4zM13 23h8v1h-8zM13 24h6v1h-6z';
/** the whole glyph as one path (the phone QR draws it in one ink, brief-23 option C) */
export const LOGO_PATH = LOGO_PLANET + LOGO_RING;
const RING_MASK = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' shape-rendering='crispEdges'><path d='${LOGO_RING}'/></svg>`)}")`;

/**
 * 왼쪽 메뉴 맨 위 로고: 호버하면 고리가 흐르는 우주 그라데이션으로 바뀌고 로고가 살짝 기울며 빛난다 (§3-8).
 * 그라데이션은 고리 모양 마스크 안에서 transform으로만 흐른다. reduced-motion이면 색만 바뀐다 (CSS)
 */
/** our pixel Saturn logo as a plain menu icon (currentColor, brief-27: the rail "Universe" item) */
export function SaturnIcon({ size = 18 }: { size?: number }) {
  return (
    <svg className="icon saturn-icon" viewBox="0 0 32 32" shapeRendering="crispEdges" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d={LOGO_PLANET} />
      <path d={LOGO_RING} />
    </svg>
  );
}

export function RailLogo({ size = 26 }: { size?: number }) {
  return (
    <span className="rail-logo" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 32 32" shapeRendering="crispEdges" width={size} height={size}>
        <path className="rl-planet" d={LOGO_PLANET} />
        <path className="rl-ring" d={LOGO_RING} />
      </svg>
      <span className="rl-cosmic" style={{ WebkitMaskImage: RING_MASK, maskImage: RING_MASK }}>
        <span className="rl-flow" />
      </span>
    </span>
  );
}
