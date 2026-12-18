import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";

interface AgendaSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
}

/**
 * Casca das folhas da Agenda sobre o `Modal` (que NÃO muda): com o teclado aberto o título e o "Fechar" do `Modal`
 * rolavam para fora. Aqui o cabeçalho do `Modal` fica escondido (continua dando o nome acessível ao diálogo) e o
 * corpo começa com um cabeçalho próprio `sticky top-0` (56 px, fundo opaco, "Fechar" de 44 px) que cancela o respiro
 * do corpo (`p-4 md:p-6`). O que vier abaixo e também for fixo (indicador de passos) usa `top-14`.
 */
export function AgendaSheet({ open, onClose, title, children, className }: AgendaSheetProps) {
  return (
    <Modal open={open} onClose={onClose} title={title} className={cn("[&>div:first-child]:hidden", className)}>
      <div className="sticky top-0 z-20 -mx-4 -mt-4 flex h-14 items-center justify-between gap-2 border-b border-border bg-surface-overlay px-4 md:-mx-6 md:-mt-6 md:px-6">
        <h2 className="min-w-0 truncate text-lg font-semibold text-text-primary">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label={t`Fechar`}
          className="-mr-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="pt-4">{children}</div>
    </Modal>
  );
}
