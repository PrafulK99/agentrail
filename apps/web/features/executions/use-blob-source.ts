'use client';

import { useEffect, type RefObject } from 'react';

/**
 * Shows a fetched file in the element `ref` holds: a
 * `<video>`, an `<img>` or an SVG `<image>`. The API wants a bearer token,
 * which a `src` cannot send, so the file is read as a blob and shown from
 * memory; its address is revoked when the blob changes or the element goes,
 * so the memory goes with it. Render the element only once the blob is read.
 */
export function useBlobSource<
  Element extends HTMLVideoElement | HTMLImageElement | SVGImageElement,
>(ref: RefObject<Element | null>, blob: Blob | undefined) {
  useEffect(() => {
    const element = ref.current;
    if (element === null || blob === undefined) return;
    const url = URL.createObjectURL(blob);
    if (element instanceof SVGImageElement) element.setAttribute('href', url);
    else element.src = url;
    return () => URL.revokeObjectURL(url);
  }, [ref, blob]);
}
