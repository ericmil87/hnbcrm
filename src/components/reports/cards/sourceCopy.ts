/**
 * O "i" e a nota quando o número sai da Central (filtro de unidade, ou origem por campanha). Ela conta também
 * o que veio de planilha e o que foi arquivado; a divisão de leads, não.
 */
import { t } from "@lingui/core/macro";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../convex/lib/orgLabels";
import type { WidgetId } from "../../../../convex/lib/widgetCatalog";
import { cardCopy } from "@/components/cards/cardCopy";

export const centralNote = () => t`Inclui o que veio de planilha e o que foi arquivado.`;

export function centralDefinition(widgetId: WidgetId, labels: ResolvedLabels): string {
  switch (widgetId) {
    // O texto do catálogo diz o contrário: aqui a frase é outra.
    case "new_leads": {
      const contacts = labels.contact.many;
      const created = phraseByGender(labels.contact, {
        m: t`${contacts} criados no período nesta unidade.`,
        f: t`${contacts} criadas no período nesta unidade.`,
      });
      return `${capitalizeLabel(created)} ${centralNote()}`;
    }
    case "response_time":
      return t`Média do tempo até a primeira resposta, nas conversas iniciadas no período. O tempo é corrido, inclui noite e fim de semana.`;
    case "ai_help_requests":
      return t`Pedidos de ajuda criados no período nesta unidade, pela IA ou por pessoas.`;
    default:
      return `${cardCopy(widgetId, labels).definition} ${centralNote()}`;
  }
}
