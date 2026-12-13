import localFont from 'next/font/local';

export const outfit = localFont({
  src: [
    {
      path: './fonts/outfit-latin-400.woff2',
      weight: '400',
      style: 'normal',
    },
    {
      path: './fonts/outfit-latin-500.woff2',
      weight: '500',
      style: 'normal',
    },
    {
      path: './fonts/outfit-latin-600.woff2',
      weight: '600',
      style: 'normal',
    },
    {
      path: './fonts/outfit-latin-700.woff2',
      weight: '700',
      style: 'normal',
    },
  ],
  variable: '--font-outfit',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

export const chakraPetch = localFont({
  src: [
    {
      path: './fonts/chakra-petch-latin-400.woff2',
      weight: '400',
      style: 'normal',
    },
    {
      path: './fonts/chakra-petch-latin-500.woff2',
      weight: '500',
      style: 'normal',
    },
    {
      path: './fonts/chakra-petch-latin-600.woff2',
      weight: '600',
      style: 'normal',
    },
    {
      path: './fonts/chakra-petch-latin-700.woff2',
      weight: '700',
      style: 'normal',
    },
  ],
  variable: '--font-chakra-petch',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});
