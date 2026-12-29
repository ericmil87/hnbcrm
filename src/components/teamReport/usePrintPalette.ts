import { useEffect } from "react";

/**
 * Papel é claro: durante a impressão os temas escuros dão lugar à paleta clara do app (as cores vêm
 * dos tokens). Vale para o botão e para o Ctrl+P; o tema volta quando a janela de impressão fecha.
 */
export function usePrintPalette(): void {
  useEffect(() => {
    const root = document.documentElement;
    let previous: string | null = null;
    const before = () => {
      const theme = root.getAttribute("data-theme");
      if (theme !== "dark" && theme !== "whatsapp-dark") return;
      previous = theme;
      root.setAttribute("data-theme", "whatsapp");
    };
    const after = () => {
      if (previous !== null) root.setAttribute("data-theme", previous);
      previous = null;
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      after();
    };
  }, []);
}
