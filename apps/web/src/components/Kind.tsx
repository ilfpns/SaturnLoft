import type { CSSProperties } from 'react';
import { KIND_COLOR, KIND_PIXELS, LOCAL_LINES, LOCAL_SCREEN, type ConnKind, type ConnTag } from '../connectors.ts';
import { t } from '../i18n/index.ts';

/** Kind → readable name (filter, tooltips, aria) */
export const kindName = (k: ConnKind): string => t(`kind.${k}`);

const rects = (px: readonly (readonly number[])[]) => px.map(([x, y, w, h], i) => <rect key={i} x={x} y={y} width={w} height={h} />);

/**
 * Kind tile (brief-15 §3-1): dark tile in the kind colour with a 16-grid pixel glyph.
 * Never in the same spot as a status tile. Decorative unless `label` is given.
 */
export function KindTile({ kind, size = 18, label, className = '' }: { kind: ConnKind; size?: 16 | 18 | 20 | 22 | 28 | 30; label?: string; className?: string }) {
  const style = { '--k': KIND_COLOR[kind], '--s': `${size}px` } as CSSProperties;
  return (
    <span className={`kind-tile ${className}`.trim()} style={style} data-kind={kind} {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}>
      <svg viewBox="0 0 16 16" fill="currentColor" shapeRendering="crispEdges">
        {rects(KIND_PIXELS[kind])}
        {kind === 'local' && (
          <>
            <g fill="#0e1020">{rects(LOCAL_SCREEN)}</g>
            <g opacity=".55">{rects(LOCAL_LINES)}</g>
          </>
        )}
      </svg>
    </span>
  );
}

const TAG_TIP: Partial<Record<ConnTag, 'tag.betaTip' | 'tag.observeTip' | 'tag.soonTip'>> = { beta: 'tag.betaTip', observe: 'tag.observeTip', soon: 'tag.soonTip' };

/** Small tag: BETA (dashed) · Observe only (eye) · Soon · No key · Runs the harness (→) */
export function ConnTagChip({ tag }: { tag: ConnTag }) {
  const tip = TAG_TIP[tag];
  return (
    <span className={`conn-tag conn-tag-${tag}`} title={tip ? t(tip) : undefined}>
      {tag === 'observe' && (
        <svg viewBox="0 0 16 16" fill="currentColor" shapeRendering="crispEdges" aria-hidden>
          {rects(KIND_PIXELS.eye)}
        </svg>
      )}
      {tag === 'harness' && <span aria-hidden>→</span>}
      {t(`tag.${tag}`)}
    </span>
  );
}
