import { AlertTriangle } from "lucide-react";
import { Trans } from "@lingui/react/macro";
import { Checkbox } from "@/components/ui/Checkbox";
import { QR_CONNECT_AI_SENTENCE } from "@/lib/bridgeAiAck";

/**
 * Aviso de risco do WhatsApp por QR code, com o aceite obrigatório antes de "Conectar número".
 * Com `aiAlsoAnswers` (IA da org ligada e sem o aceite da IA no QR code), a MESMA confirmação
 * também libera a IA neste tipo de número: uma frase a mais e o rótulo do aceite dizem isso.
 */
export function QrRiskNotice({
  accepted,
  onAcceptedChange,
  aiAlsoAnswers = false,
}: {
  accepted: boolean;
  onAcceptedChange: (accepted: boolean) => void;
  aiAlsoAnswers?: boolean;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-semantic-warning/40 bg-semantic-warning/10 p-3.5">
      <div className="flex items-center gap-2">
        <AlertTriangle size={16} className="shrink-0 text-semantic-warning" />
        <span className="text-sm font-semibold text-text-primary">
          <Trans>Risco de banimento: por sua conta e risco</Trans>
        </span>
      </div>
      <ul className="list-inside list-disc space-y-1 text-xs text-text-secondary">
        <li><Trans>Esta conexão não é aprovada pela Meta e vai contra os Termos de uso do WhatsApp.</Trans></li>
        <li><Trans>O número pode ser banido permanentemente, sem aviso e sem recurso.</Trans></li>
        <li><Trans>Use um número dedicado e descartável, nunca o principal do seu negócio.</Trans></li>
        <li><Trans>Não envie mensagens para desconhecidos (é o motivo número 1 de banimento).</Trans></li>
        <li><Trans>O HNBCRM não se responsabiliza por banimento ou perda de acesso.</Trans></li>
      </ul>
      {aiAlsoAnswers && <p className="text-xs font-medium text-text-primary">{QR_CONNECT_AI_SENTENCE}</p>}
      <p className="text-xs text-text-secondary">
        <Trans>
          Consulte os <a href="/termos" target="_blank" rel="noopener noreferrer" className="text-brand-500 underline hover:text-brand-400">Termos de uso</a> para os detalhes sobre o WhatsApp por QR code.
        </Trans>
      </p>
      <Checkbox
        containerClassName="pt-1"
        checked={accepted}
        onChange={(e) => onAcceptedChange(e.target.checked)}
        label={
          <span className="text-xs text-text-primary">
            {aiAlsoAnswers
              ? <Trans>Entendo e assumo o risco de banimento do número, também com a IA respondendo nele.</Trans>
              : <Trans>Entendo e assumo o risco de banimento do número.</Trans>}
          </span>
        }
      />
    </div>
  );
}
