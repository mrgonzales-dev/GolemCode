import { useEffect, useRef } from 'react';

export function ThreadSplashLogo() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const logo = new Image();
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const eyes = [
      { x: 151.5, radius: 10.8, background: '#050505' },
      { x: 194, radius: 13.3, background: '#090909' },
    ];

    function circle(x, y, radius, color) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    }

    function draw(pointer) {
      ctx.clearRect(0, 0, 256, 256);
      ctx.drawImage(logo, 0, 0, 256, 256);
      if (!pointer || motion.matches) return;
      const bounds = canvas.getBoundingClientRect();
      const dx = ((pointer.clientX - bounds.left) * 256) / bounds.width - 173;
      const dy = ((pointer.clientY - bounds.top) * 256) / bounds.height - 88;
      const distance = Math.max(24, Math.hypot(dx, dy));
      for (const { x, radius, background } of eyes) {
        circle(x, 88, radius + 1.5, background);
        circle(x + (5 * dx) / distance, 88 + (5 * dy) / distance, radius, '#fff');
      }
    }

    const reset = () => draw();
    logo.onload = () => {
      draw();
      window.addEventListener('pointermove', draw);
      document.documentElement.addEventListener('pointerleave', reset);
      motion.addEventListener('change', reset);
    };
    logo.src = `${import.meta.env.BASE_URL}golem-logo.png`;
    return () => {
      logo.onload = null;
      window.removeEventListener('pointermove', draw);
      document.documentElement.removeEventListener('pointerleave', reset);
      motion.removeEventListener('change', reset);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      width={512}
      height={512}
      style={{ width: 144, maxWidth: '100%', height: 'auto' }}
      aria-hidden="true"
    />
  );
}
