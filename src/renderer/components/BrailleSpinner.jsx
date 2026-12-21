import { useEffect, useState } from 'react';

const BRAILLE_FRAMES = ['⣾', '⣽', '⣻', '⢿', '⡿', '⣟', '⣯', '⣷'];

export function BrailleSpinner() {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame((value) => (value + 1) % BRAILLE_FRAMES.length), 85);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="braille-spinner" aria-hidden="true">
      {BRAILLE_FRAMES[frame]}
    </span>
  );
}
