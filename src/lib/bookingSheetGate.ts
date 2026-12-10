/**
 * Estado da folha "Marcar horário" antes do fluxo: as leituras da agenda devolvem `null`/vazio SEM erro para quem não pode,
 * então "sem permissão" se decide pela permissão do membro (já carregada no front), nunca por "lista vazia".
 */
export type BookingSheetGate = "loading" | "no_permission" | "disabled" | "no_services" | "ready";

export interface BookingSheetGateInput {
  /** `usePermissions().isLoading`. */
  permissionsLoading: boolean;
  /** `can("agenda", "edit")`: marcar e remarcar exigem. */
  canEdit: boolean;
  /** `schedulingConfig.getConfig`: `undefined` carregando; `null` sem acesso (ou sem org). */
  config: { enabled?: boolean; services: ReadonlyArray<{ active: boolean }> } | null | undefined;
}

export function bookingSheetGate({ permissionsLoading, canEdit, config }: BookingSheetGateInput): BookingSheetGate {
  if (permissionsLoading) return "loading";
  if (!canEdit || config === null) return "no_permission";
  if (config === undefined) return "loading";
  // Módulo desligado: `getConfig` devolve `{ enabled: false, services: [] }`; não é "sem serviços".
  if (config.enabled === false) return "disabled";
  return config.services.some((s) => s.active) ? "ready" : "no_services";
}
