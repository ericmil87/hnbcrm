import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { isValidAttentionNow } from "../../convex/lib/noContactLeads";
import { NO_CONTACT_NOW_STEP_MS } from "@/lib/noContactAttention";
import { useRoundedNow } from "./useRoundedNow";

/**
 * Lista "Sem contato" do Requer atenção. `now` é a hora cheia (o servidor recusa outro valor) e muda
 * uma vez por hora, então a assinatura é a mesma na página e no cartão do painel.
 * Relógio do aparelho fora da faixa aceita pelo servidor (antes de 2025): a consulta nem sai, para não derrubar a tela.
 * `clockInvalid` avisa a tela (que não pode esperar para sempre por uma consulta que não sai).
 * `undefined` em `data` = carregando (ou sem permissão de leads: a consulta nem sai).
 */
export function useNoContactAttention(organizationId: Id<"organizations">, enabled: boolean) {
  const now = useRoundedNow(NO_CONTACT_NOW_STEP_MS);
  const clockInvalid = !isValidAttentionNow(now);
  const data = useQuery(
    api.attentionNoContact.listNoContactAttention,
    enabled && !clockInvalid ? { organizationId, now } : "skip"
  );
  return { data, now, clockInvalid };
}
