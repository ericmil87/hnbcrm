import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { ownerNamesByChannel, type ScopeMemberRow } from "@/lib/memberScopeUi";

/**
 * Nomes dos responsáveis por número (id do número → nomes), para quem vê a org inteira.
 * `enabled` falso = nenhuma assinatura e mapa vazio. Usado pelo filtro de conta das Conversas e pelo
 * filtro "Número" do Funil.
 */
export function useChannelOwnerNames(
  organizationId: Id<"organizations">,
  enabled: boolean,
  moduleOn: boolean
): Map<string, string[]> {
  const configs = useQuery(
    api.channelConfigs.getChannelConfigs,
    enabled ? { organizationId } : "skip"
  ) as Array<{ _id: string; ownerMemberIds?: string[] }> | undefined;
  const members = useQuery(
    api.teamMembers.getTeamMembers,
    enabled ? { organizationId } : "skip"
  ) as ScopeMemberRow[] | undefined;
  return ownerNamesByChannel(enabled && moduleOn, configs, members);
}
