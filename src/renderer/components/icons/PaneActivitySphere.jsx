import { useEffect, useRef } from 'react';

const SIZE = 32;
const DOT_COUNT = 100;

export function PaneActivitySphere({ className = '' }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas.getContext('2d');
    if (!context) return;

    const pixels = Math.round(canvas.clientWidth * (window.devicePixelRatio || 1));
    canvas.width = pixels;
    canvas.height = pixels;
    context.scale(pixels / SIZE, pixels / SIZE);

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const points = Array.from({ length: DOT_COUNT }, (_, index) => {
      const y = 1 - (2 * (index + 0.5)) / DOT_COUNT;
      return { y, radius: Math.sqrt(1 - y * y), angle: index * 2.399963 };
    });

    let frame;
    function draw(time) {
      context.clearRect(0, 0, SIZE, SIZE);
      const rotation = time * 0.0005;
      const shimmer = time * 0.003;
      const projected = points.map(({ y, radius, angle }) => ({
        x: radius * Math.cos(angle + rotation),
        y,
        z: radius * Math.sin(angle + rotation),
      }));
      projected.sort((a, b) => a.z - b.z);

      for (const { x, y, z } of projected) {
        const depth = (z + 1) / 2;
        const wave = ((1 + Math.cos(Math.atan2(y, x) - shimmer)) / 2) ** 4;
        const opacity = 0.04 + depth * 0.16 + wave * depth * 0.76;
        context.beginPath();
        context.arc(SIZE / 2 + x * 13, SIZE / 2 + y * 13, 0.45 + depth * 0.65, 0, Math.PI * 2);
        context.fillStyle = `rgba(210,216,225,${opacity})`;
        context.fill();
      }

      if (!motion.matches) frame = requestAnimationFrame(draw);
    }

    function updateMotion() {
      cancelAnimationFrame(frame);
      draw(0);
    }

    updateMotion();
    motion.addEventListener('change', updateMotion);
    return () => {
      cancelAnimationFrame(frame);
      motion.removeEventListener('change', updateMotion);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={'pane-activity-sphere' + (className ? ' ' + className : '')}
      aria-hidden="true"
    />
  );
}
