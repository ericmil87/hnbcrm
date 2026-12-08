import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { resolveOrgTimezone, zonedToday } from "@/lib/agendaZone";
import { useOrgTimezoneOrNull } from "./useOrgTimezone";
import { useRoundedNow } from "./useRoundedNow";

export type AgendaConfig = NonNullable<FunctionReturnType<typeof api.schedulingConfig.getConfig>>;

/**
 * Configuração da Agenda (`getConfig`): serviços, recursos, ajustes e fechamentos a partir de hoje no fuso da
 * org. `config === undefined` carrega; `null` = sem acesso. `enabled=false` não assina.
 */
export function useAgendaConfig(organizationId: Id<"organizations">, enabled = true) {
  const zone = useOrgTimezoneOrNull(organizationId);
  const timezone = zone ?? resolveOrgTimezone(undefined);
  const now = useRoundedNow(60 * 60_000);
  // A data usa o relógio por minuto (fuso de meia hora atrasaria na hora cheia); a string só muda na virada do dia.
  const minuteNow = useRoundedNow(60_000);
  const today = zonedToday(minuteNow, timezone);
  // Sem o fuso da org ainda, `today` seria o do fuso padrão: espera.
  const config = useQuery(api.schedulingConfig.getConfig, enabled && zone !== null ? { organizationId, closuresFrom: today } : "skip");
  return { config, timezone, today, now };
}
