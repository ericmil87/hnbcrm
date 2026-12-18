import { t } from "@lingui/core/macro";
import { useEffect, useCallback, useId, useRef } from "react";
import { lockBodyScroll } from "@/lib/scrollLock";
import { isTopLayer, nextLayerOrder, popLayer, pushLayer, registerLayerElement } from "@/lib/layerStack";
import { useKeyboardViewportBox } from "@/hooks/useKeyboardViewportBox";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/utils";
import { X, ArrowLeft } from "lucide-react";

interface SlideOverProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** Optional icon rendered immediately before the title text. */
  titleIcon?: React.ReactNode;
  /** Optional extra actions rendered in the header, before the close button. */
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /**
   * Overrides the body wrapper classes. Defaults to a vertical scroll
   * container. Pass e.g. "flex-1 min-h-0 flex flex-col overflow-hidden" to let
   * the content own its layout (fixed footer + inner scroll).
   */
  bodyClassName?: string;
}

export function SlideOver({
  open,
  onClose,
  title,
  titleIcon,
  headerActions,
  children,
  className,
  bodyClassName,
}: SlideOverProps) {
  // Quem tinha o foco ao abrir (capturado no render: um filho com `autoFocus` toma o foco no commit, antes dos efeitos).
  const triggerRef = useRef<HTMLElement | null>(null);
  if (!open) triggerRef.current = null;
  else if (triggerRef.current === null && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) triggerRef.current = document.activeElement;
  // Esc fecha só a camada do topo (pilha em `lib/layerStack`).
  const layerId = useId();
  // Posição na pilha: tirada na 1ª renderização aberta (pai antes do filho), devolvida ao fechar.
  const orderRef = useRef<number | null>(null);
  if (!open) orderRef.current = null;
  else if (orderRef.current === null) orderRef.current = nextLayerOrder();
  const layerOrder = orderRef.current;
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer(layerId)) onClose();
    },
    [onClose, layerId]
  );

  // Empilha uma vez por abertura (não refaz a cada render: a ordem de abertura é a ordem da pilha).
  useEffect(() => {
    if (!open) return;
    if (layerOrder === null) return;
    pushLayer(layerId, layerOrder);
    // Lido já: o render que FECHA zera o ref antes deste cleanup.
    const trigger = triggerRef.current;
    return () => {
      // Primeiro tira a camada da pilha (a de baixo deixa de ser inerte), depois devolve o foco a quem abriu.
      popLayer(layerId);
      if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open, layerId, layerOrder]);

  useEffect(() => {
    if (!open) return;
    document.addEventListener("keydown", handleKeyDown);
    const unlock = lockBodyScroll();
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      unlock();
    };
  }, [open, handleKeyDown, layerId]);

  if (!open) return null;

  return (
    <SlideOverLayer
      layerId={layerId}
      onClose={onClose}
      title={title}
      titleIcon={titleIcon}
      headerActions={headerActions}
      className={className}
      bodyClassName={bodyClassName}
    >
      {children}
    </SlideOverLayer>
  );
}

/**
 * Camada do SlideOver (montada só aberta). Abaixo de `md` é tela cheia. Abaixo
 * de `md` ou no toque, com o teclado aberto o painel segue a área visível (`useKeyboardViewportBox`), o
 * corpo rola por dentro e um rodapé fixo (composer do Copiloto, comentários)
 * fica logo acima do teclado.
 */
function SlideOverLayer({
  layerId,
  onClose,
  title,
  titleIcon,
  headerActions,
  children,
  className,
  bodyClassName,
}: Omit<SlideOverProps, "open"> & { layerId: string }) {
  const isFullScreen = useMediaQuery("(max-width: 767px)");
  // Toque em tela larga (iPad, iPhone deitado): o painel lateral também encolhe com o teclado.
  const isTouch = useMediaQuery("(pointer: coarse)");
  const panelRef = useRef<HTMLDivElement>(null);
  const { style, keyboardOpen } = useKeyboardViewportBox(isFullScreen || isTouch, panelRef);
  // Raiz da camada: fica `inert` enquanto outra camada (SlideOver ou Modal) está por cima (Tab e leitor de tela não entram).
  const rootRef = useCallback((el: HTMLDivElement | null) => registerLayerElement(layerId, el), [layerId]);
  // Foco para dentro ao abrir (a menos que um filho já o tenha tomado, ex.: `autoFocus`).
  useEffect(() => {
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={rootRef} className="fixed inset-0 z-50">
      {/* Overlay (desktop only) */}
      <div
        className="hidden md:block fixed inset-0 bg-black/60 backdrop-blur-sm animate-fade-in"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={style}
        data-keyboard={keyboardOpen ? "open" : "closed"}
        className={cn(
          "fixed bg-surface-raised border-l border-border flex flex-col outline-none",
          // Mobile: full screen
          "inset-0 animate-fade-in",
          // Desktop: side panel
          "md:left-auto md:w-[480px] md:animate-slide-in-right",
          className
        )}
      >
        {/* Header */}
        <div className="flex items-center gap-3 px-4 py-3 md:px-6 md:py-4 border-b border-border shrink-0">
          {/* Mobile: back arrow */}
          <button
            onClick={onClose}
            // Toque: alvo de 44 px; as margens negativas mantêm a altura do cabeçalho e o ícone no mesmo lugar.
            className="md:hidden inline-flex items-center justify-center p-1.5 -ml-1.5 coarse:-my-1.5 coarse:-ml-3 coarse:min-h-11 coarse:min-w-11 rounded-full text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
            aria-label={t`Voltar`}
          >
            <ArrowLeft size={20} />
          </button>

          {titleIcon}

          {title && (
            <h2 className="text-lg font-semibold text-text-primary flex-1">{title}</h2>
          )}

          {headerActions}

          {/* Desktop: close X */}
          <button
            onClick={onClose}
            className="hidden md:block p-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors ml-auto"
            aria-label={t`Fechar`}
          >
            <X size={20} />
          </button>
        </div>

        {/* Content */}
        <div className={cn("flex-1 overflow-y-auto", bodyClassName)}>{children}</div>
      </div>
    </div>
  );
}
