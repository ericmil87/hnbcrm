import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

/**
 * Chamados do próprio membro com resposta do suporte não lida. Sidebar, folha "Mais" e menu Ajuda
 * assinam a MESMA query com os mesmos argumentos: o Convex mantém uma só assinatura.
 */
export function useSupportUnread(organizationId: Id<"organizations"> | undefined): number {
  return useQuery(api.support.unreadCount, organizationId ? { organizationId } : "skip") ?? 0;
}
