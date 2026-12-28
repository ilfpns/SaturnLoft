/** Big pixel star: amber = waiting (blinks in two frames, still under reduced motion), red = refused/failed, green = approved */
export function PixelStar({ tone, size = 56 }: { tone: 'wait' | 'err' | 'ok'; size?: number }) {
  return (
    <svg className={`pair-star ${tone}`} width={size} height={(size * 7) / 9} viewBox="0 0 9 7" shapeRendering="crispEdges" aria-hidden="true">
      <path className="ps-a" d="M4 0h1v1h-1zM3 1h3v1h-3zM0 2h9v1h-9zM1 3h7v1h-7zM2 4h5v1h-5zM1 5h3v1h-3zM5 5h3v1h-3zM0 6h2v1h-2zM7 6h2v1h-2z" />
      {tone === 'wait' && <path className="ps-b" d="M4 3h1v1h-1z" />}
    </svg>
  );
}
