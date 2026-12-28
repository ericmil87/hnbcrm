/**
 * Os textos de HOTEL da conversa (tipo de contato "Lead de reserva", "Convertido / Não convertido" com check-in,
 * check-out e hóspedes, e a estadia no painel do lead) aparecem nesta conta? Regra única; o servidor calcula e entrega
 * em `getUserOrganizations` (`hospitalityInbox`).
 *
 * Central ligada E (módulo `units` OU ramo hotelaria OU usava a Central antes da migração OU, preservando o que já
 * acontecia até a estreia, a migração não ligou o módulo e a conta não está em `REPORTS_V2`).
 *
 * PURO e sem import de servidor.
 */
import { HOSPITALITY_SEGMENT } from "./orgLabels";

export type HospitalityInboxOrg = {
  settings: { modules?: { central?: boolean; units?: boolean } };
  onboardingMeta?: { industry?: string };
  reportsCohortNoteFrom?: number;
  reportsEnabledByMigrationAt?: number;
};

export function showsHospitalityInbox(org: HospitalityInboxOrg, reportsV2: boolean): boolean {
  if (org.settings.modules?.central !== true) return false;
  return (
    org.settings.modules.units === true ||
    (org.onboardingMeta?.industry ?? "").trim().toLowerCase() === HOSPITALITY_SEGMENT ||
    org.reportsCohortNoteFrom !== undefined ||
    (org.reportsEnabledByMigrationAt === undefined && !reportsV2)
  );
}
