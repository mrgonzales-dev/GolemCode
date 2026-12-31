import { useEffect, useRef } from 'react';

export function ThreadSplashLogo() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const logo = new Image();
    const mask = document.createElement('canvas');
    mask.width = mask.height = 256;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const eyes = [
      { x: 151.5, radius: 10.8 },
      { x: 194, radius: 13.3 },
    ];

    function circle(x, y, radius, color) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    }

    function draw(pointer) {
      ctx.clearRect(0, 0, 256, 256);
      ctx.drawImage(mask, 0, 0, 256, 256);
      if (!pointer || motion.matches) return;
      const bounds = canvas.getBoundingClientRect();
      const dx = ((pointer.clientX - bounds.left) * 256) / bounds.width - 173;
      const dy = ((pointer.clientY - bounds.top) * 256) / bounds.height - 88;
      const distance = Math.max(24, Math.hypot(dx, dy));
      for (const { x, radius } of eyes) {
        ctx.globalCompositeOperation = 'destination-out';
        circle(x, 88, radius + 1.5, '#fff');
        ctx.globalCompositeOperation = 'source-over';
        circle(x + (5 * dx) / distance, 88 + (5 * dy) / distance, radius, '#fff');
      }
    }

    const reset = () => draw();
    logo.onload = () => {
      const maskContext = mask.getContext('2d');
      maskContext.drawImage(logo, 0, 0, 256, 256);
      const pixels = maskContext.getImageData(0, 0, 256, 256);
      for (let i = 0; i < pixels.data.length; i += 4) {
        // Keep the light artwork and turn its antialiased edges into transparency.
        const brightness = Math.min(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]);
        pixels.data[i + 3] *= Math.max(0, Math.min(1, (brightness - 120) / 110));
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255;
      }
      maskContext.putImageData(pixels, 0, 0);
      maskContext.clearRect(0, 0, 256, 35);
      maskContext.clearRect(0, 222, 256, 34);
      maskContext.clearRect(0, 35, 24, 187);
      maskContext.clearRect(227, 35, 29, 187);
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
