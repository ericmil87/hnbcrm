import { useCallback, useLayoutEffect, useState } from "react";

/** Fallback width before the first measurement (and where there is no layout, e.g. jsdom). */
export const FALLBACK_WIDTH = 320;

/**
 * Content width of an element, kept in sync with a ResizeObserver (charts draw in real pixels, no distortion).
 * Returns a CALLBACK ref: the element may mount later than the component (a chart that starts empty and gets its data
 * afterwards), and the observer must attach whenever the element appears, not once at mount.
 */
export function useElementWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  const ref = useCallback((node: T | null) => setEl(node), []);
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [ref, width];
}
