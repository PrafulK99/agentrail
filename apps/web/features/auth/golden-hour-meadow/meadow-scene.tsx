'use client';

import { useEffect, useRef } from 'react';
import GoldenHourMeadow from './golden-hour-meadow.js';
import './golden-hour-meadow.css';

export function MeadowScene() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const wide = window.matchMedia('(min-width: 1024px)');
    let scene: { destroy(): void } | undefined;
    const stop = () => {
      scene?.destroy();
      scene = undefined;
    };
    const sync = () => {
      if (!wide.matches) {
        stop();
        return;
      }
      if (scene) return;
      scene = GoldenHourMeadow.mount(node, {
        src: '/golden-hour-meadow/meadow.jpg',
        mask: '/golden-hour-meadow/meadow-mask.png',
        fit: 'cover',
        controls: false,
        wind: 2,
        clouds: 2,
      });
    };
    sync();
    wide.addEventListener('change', sync);
    return () => {
      wide.removeEventListener('change', sync);
      stop();
    };
  }, []);

  return (
    <div className="absolute inset-0">
      <div ref={ref} className="h-full w-full" />
    </div>
  );
}
