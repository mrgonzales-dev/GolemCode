import { useEffect, useState } from 'react';

// Same rotating braille frames as the old glyph spinner, as individual dots:
// each frame is every dot on except one travelling gap. Dots are numbered
// 1-8 in braille order (down the left column, then the right).
const DOT_ORDER = [1, 4, 2, 5, 3, 6, 7, 8];
const GAP_ORDER = [1, 2, 3, 7, 8, 6, 5, 4];

export function BrailleSpinner() {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame((value) => (value + 1) % GAP_ORDER.length), 85);
    return () => clearInterval(timer);
  }, []);
  const gap = GAP_ORDER[frame];
  const head = GAP_ORDER[(frame + 1) % GAP_ORDER.length];
  return (
    <span className="braille-spinner" aria-hidden="true">
      <span className="braille-spinner-grid">
        {DOT_ORDER.map((dot) => (
          <span
            key={dot}
            className={
              'braille-dot' + (dot === gap ? ' braille-dot-off' : '') + (dot === head ? ' braille-dot-head' : '')
            }
            style={dot === head ? { animationDelay: `${-frame * 85}ms` } : undefined}
          />
        ))}
      </span>
    </span>
  );
}
