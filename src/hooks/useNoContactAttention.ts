import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { NO_CONTACT_NOW_STEP_MS } from "@/lib/noContactAttention";
import { useRoundedNow } from "./useRoundedNow";

/**
 * Lista "Sem contato" do Requer atenção. `now` é a hora cheia (o servidor recusa outro valor) e muda
 * uma vez por hora, então a assinatura é a mesma na página e no cartão do painel.
 * `undefined` em `data` = carregando (ou sem permissão de leads: a consulta nem sai).
 */
export function useNoContactAttention(organizationId: Id<"organizations">, enabled: boolean) {
  const now = useRoundedNow(NO_CONTACT_NOW_STEP_MS);
  const data = useQuery(api.attentionNoContact.listNoContactAttention, enabled ? { organizationId, now } : "skip");
  return { data, now };
}
