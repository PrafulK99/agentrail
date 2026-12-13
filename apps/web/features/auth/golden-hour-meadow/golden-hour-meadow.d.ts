interface GoldenHourMeadowScene {
  destroy(): void;
}

interface GoldenHourMeadowOptions {
  src: string;
  mask: string;
  fit?: 'contain' | 'cover';
  controls?: boolean;
  wind?: number;
  clouds?: number;
  autoplay?: boolean;
}

declare const GoldenHourMeadow: {
  mount(
    element: HTMLElement | string,
    options?: GoldenHourMeadowOptions,
  ): GoldenHourMeadowScene;
};

export default GoldenHourMeadow;
