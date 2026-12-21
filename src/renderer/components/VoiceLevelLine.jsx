import { useEffect, useRef } from 'react';

const BAR_WIDTH = 2;
const BAR_PITCH = 4;
const MIN_BAR_HEIGHT = 2;
const STILL_BAR_HEIGHT = 7;
const LEVEL_CURVE = 0.75;

export function VoiceLevelLine({ levels, className = '' }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext?.('2d');
    if (!canvas || !context) return undefined;

    function draw() {
      const width = canvas.clientWidth || 192;
      const height = canvas.clientHeight || 22;
      const ratio = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(width * ratio));
      const pixelHeight = Math.max(1, Math.round(height * ratio));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      const history = levels.history;
      const bars = 2 * Math.floor(width / (2 * BAR_PITCH)) + 1;
      const barWidth = ratio < 2 ? BAR_WIDTH : 2.15;
      const lift = (level) => Math.min(1, Math.max(0, level)) ** LEVEL_CURVE;
      const current = lift(history[history.length - 1] ?? 0);
      context.fillStyle = getComputedStyle(canvas).color || 'currentColor';
      for (let bar = 0; bar < bars; bar++) {
        const level = lift(history[history.length - bars + bar] ?? 0);
        const position = bars > 1 ? bar / (bars - 1) : 1;
        const center = Math.max(0, 1 - Math.abs(2 * position - 1));
        const barHeight = prefersReducedMotion
          ? STILL_BAR_HEIGHT
          : MIN_BAR_HEIGHT + (height - 3) * level * (0.33 + 0.67 * Math.sqrt(center));
        context.globalAlpha = 0.28 + 0.72 * (prefersReducedMotion ? current : level);
        const x = Math.round(position * (width - barWidth) * ratio) / ratio;
        const y = (height - barHeight) / 2;
        context.beginPath();
        if (typeof context.roundRect === 'function') context.roundRect(x, y, barWidth, barHeight, barWidth / 2);
        else context.rect(x, y, barWidth, barHeight);
        context.fill();
      }
      context.globalAlpha = 1;
    }

    draw();
    const unsubscribe = levels.subscribe(draw);
    return () => unsubscribe?.();
  }, [levels]);

  return <canvas ref={canvasRef} className={'voice-level-line ' + className} aria-hidden="true" />;
}
