import { useState } from "react";
import { Check, Copy, Eye, EyeOff, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";

export type WebhookSecretMode = "created" | "rotated" | "revealed";

const TITLE: Record<WebhookSecretMode, string> = defineCopy(() => ({
  created: t`Webhook criado`,
  rotated: t`Novo segredo gerado`,
  revealed: t`Segredo do webhook`,
}));

const HINT: Record<WebhookSecretMode, string> = defineCopy(() => ({
  created: t`Guarde este segredo no sistema que recebe os avisos: ele confere a assinatura de cada envio. Ele não aparece de novo na lista.`,
  rotated:
    t`Troque o segredo no sistema que recebe os avisos. Por 24 h o segredo anterior continua assinando junto no cabeçalho X-HNBCRM-Signature; o cabeçalho antigo (X-Webhook-Signature) já usa o novo.`,
  revealed: t`Não compartilhe este segredo. Quem o tiver consegue forjar avisos em nome do HNBCRM.`,
}));

interface WebhookSecretModalProps {
  open: boolean;
  onClose: () => void;
  secret: string;
  mode: WebhookSecretMode;
}

export function WebhookSecretModal({ open, onClose, secret, mode }: WebhookSecretModalProps) {
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const masked = `${secret.slice(0, 6)}${"•".repeat(24)}${secret.slice(-4)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      toast.success(t`Segredo copiado`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t`Não foi possível copiar.`);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={TITLE[mode]}>
      <div className="space-y-5">
        <div className="flex items-center gap-2 bg-surface-sunken border border-border rounded-field p-3">
          <code className="flex-1 text-sm font-mono text-text-primary break-all select-all" data-testid="webhook-secret">
            {revealed ? secret : masked}
          </code>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            onClick={() => setRevealed(!revealed)}
            aria-label={revealed ? t`Ocultar segredo` : t`Mostrar segredo`}
          >
            {revealed ? <EyeOff size={16} /> : <Eye size={16} />}
          </Button>
        </div>

        <Button variant="primary" size="lg" onClick={handleCopy} className="w-full">
          {copied ? <Check size={18} /> : <Copy size={18} />}
          {copied ? <Trans>Copiado</Trans> : <Trans>Copiar segredo</Trans>}
        </Button>

        <div className="flex gap-3 bg-semantic-warning/5 border border-semantic-warning/20 rounded-field p-3">
          <ShieldAlert size={20} className="flex-shrink-0 text-semantic-warning mt-0.5" aria-hidden="true" />
          <p className="text-sm text-text-secondary leading-relaxed">{HINT[mode]}</p>
        </div>

        <Button variant="secondary" size="lg" onClick={onClose} className="w-full">
          <Trans>Fechar</Trans>
        </Button>
      </div>
    </Modal>
  );
}
