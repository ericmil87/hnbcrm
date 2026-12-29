import { Trans } from "@lingui/react/macro";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/Button";

/** Entra no modo Personalizar. No celular é só o ícone, com o nome para leitor de tela. */
export function CustomizeButton({ onClick, autoFocus }: { onClick: () => void; /** Ao sair do modo o foco volta para cá. */ autoFocus?: boolean }) {
  return (
    <Button variant="secondary" className="min-h-11 min-w-11 shrink-0 px-3 print:hidden md:px-4" onClick={onClick} autoFocus={autoFocus}>
      <Settings2 size={18} aria-hidden="true" />
      <span className="sr-only md:not-sr-only">
        <Trans>Personalizar</Trans>
      </span>
    </Button>
  );
}
