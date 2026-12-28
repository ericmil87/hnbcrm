/**
 * O "i" e a nota quando o número sai da Central (filtro de unidade, ou origem por campanha). Ela conta também
 * o que veio de planilha e o que foi arquivado; a divisão de leads, não.
 */
import { t } from "@lingui/core/macro";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../convex/lib/orgLabels";
import type { WidgetId } from "../../../../convex/lib/widgetCatalog";
import { cardCopy } from "@/components/cards/cardCopy";

export const centralNote = () => t`Inclui o que veio de planilha e o que foi arquivado.`;

/** A Central soma o valor sem separar moeda, e a tela só confere a das vendas que não vieram de planilha. */
const importedCurrencyNote = () => t`Se houver venda importada em outra moeda, ela entra na soma sem conversão.`;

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
    case "ad_spend":
      return `${cardCopy(widgetId, labels).definition} ${t`O valor das vendas inclui o que veio de planilha e o que foi arquivado.`} ${importedCurrencyNote()}`;
    case "sales_value":
    case "avg_sale_value":
    case "daily_sales_value":
    case "source_performance":
    case "unit_sales":
    case "unit_performance":
    case "ad_return":
      return `${cardCopy(widgetId, labels).definition} ${centralNote()} ${importedCurrencyNote()}`;
    default:
      return `${cardCopy(widgetId, labels).definition} ${centralNote()}`;
  }
}
