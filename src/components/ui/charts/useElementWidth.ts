import { useEffect, useRef, useState } from "react";

/** Largura e altura atuais do elemento, para desenhar o SVG em pixels reais (texto sem distorção). */
export function useElementSize<T extends HTMLElement>(): [React.RefObject<T | null>, number, number] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setSize({ width: el.clientWidth, height: el.clientHeight });
    const ro = new ResizeObserver((entries) => {
      for (const { contentRect } of entries) setSize({ width: Math.floor(contentRect.width), height: Math.floor(contentRect.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size.width, size.height];
}

export function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const [ref, width] = useElementSize<T>();
  return [ref, width];
}
