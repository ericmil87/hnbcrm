import { AlertTriangle, CheckCircle2, FileText, Flag } from "lucide-react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { plainModelText } from "@/lib/onboardingChat";
import { BlockCard } from "./BlockCard";
import type { BlockProps } from "./types";

const SOURCE_LABEL: Record<string, string> = defineCopy(() => ({
  site: t`Site`,
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
  pdf: "PDF",
  imagem: t`Imagem`,
  audio: t`Áudio`,
}));

/**
 * `uploadProgresso`: resultado da leitura de UM material (montado pelo
 * servidor): lido/falhou, itens adicionados à base e itens marcados para
 * revisão. Texto sempre puro. Região `role="status"` (leitor de tela anuncia).
 */
export function UploadProgressoBlock({ block }: BlockProps<"uploadProgresso">) {
  const failed = block.status === "falhou";
  const added = Number.isFinite(block.itemsAdded) ? Math.max(0, block.itemsAdded) : 0;
  const flagged = Number.isFinite(block.flagged) ? Math.max(0, block.flagged) : 0;
  const StatusIcon = failed ? AlertTriangle : CheckCircle2;
  const rotulo = plainModelText(block.label);
  const origem = SOURCE_LABEL[block.sourceKind] ?? t`Material`;
  const resumoAdicao =
    added > 0
      ? added === 1
        ? t`${added} item adicionado à base de conhecimento.`
        : t`${added} itens adicionados à base de conhecimento.`
      : t`Nenhum item novo para a base de conhecimento.`;
  const resumoMarcados =
    flagged === 1
      ? t`${flagged} item marcado para você revisar antes de usar.`
      : t`${flagged} itens marcados para você revisar antes de usar.`;
  return (
    <BlockCard title={t`${origem}: leitura`} icon={FileText} note={block.note}>
      <div role="status" className="space-y-1.5">
        <p className="flex items-start gap-2 text-sm text-text-primary">
          <StatusIcon
            className={failed ? "mt-0.5 size-4 shrink-0 text-semantic-warning" : "mt-0.5 size-4 shrink-0 text-semantic-success"}
            aria-hidden="true"
          />
          <span className="min-w-0 break-words">
            {failed ? (
              <Trans>
                <span className="font-medium">Não consegui ler</span> {rotulo}
              </Trans>
            ) : (
              <Trans>
                <span className="font-medium">Li</span> {rotulo}
              </Trans>
            )}
          </span>
        </p>
        {failed ? (
          block.message && <p className="text-caption text-text-secondary">{plainModelText(block.message)}</p>
        ) : (
          <p className="text-sm text-text-secondary">
            {resumoAdicao}
          </p>
        )}
        {!failed && block.message && <p className="text-caption text-text-secondary">{plainModelText(block.message)}</p>}
        {flagged > 0 && (
          <p className="flex items-start gap-1.5 rounded-field bg-semantic-warning/10 px-2 py-1.5 text-caption text-text-primary">
            <Flag className="mt-0.5 size-3.5 shrink-0 text-semantic-warning" aria-hidden="true" />
            <span>
              {resumoMarcados}
            </span>
          </p>
        )}
      </div>
    </BlockCard>
  );
}
