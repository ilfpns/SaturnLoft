/** 16×16 pixel coffee cup (original, drawn in code). The steam wisps only rise on hover/focus of the parent (.coffee-cup-host). */
export function CoffeeCup() {
  return (
    <svg className="coffee-cup" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shapeRendering="crispEdges">
      <g className="steam">
        <rect x="4" y="2" width="1" height="2" />
        <rect x="7" y="1" width="1" height="2" />
        <rect x="10" y="2" width="1" height="2" />
      </g>
      <rect x="2" y="6" width="10" height="1" fill="#a3a9bd" />
      <rect x="3" y="7" width="8" height="1" fill="#8a6a4e" />
      <rect x="2" y="7" width="1" height="6" fill="#f4f0e2" />
      <rect x="11" y="7" width="1" height="6" fill="#f4f0e2" />
      <rect x="3" y="8" width="8" height="5" fill="#f4f0e2" />
      <rect x="12" y="8" width="2" height="1" fill="#a3a9bd" />
      <rect x="13" y="9" width="1" height="2" fill="#a3a9bd" />
      <rect x="12" y="11" width="2" height="1" fill="#a3a9bd" />
      <rect x="1" y="14" width="13" height="1" fill="#a3a9bd" />
    </svg>
  );
}
