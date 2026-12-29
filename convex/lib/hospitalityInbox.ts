/**
 * Onde a conta vê os textos de HOTEL. Regra única; o servidor calcula e entrega em `getUserOrganizations`, só com o
 * módulo `central` ligado:
 *  - `hotelReports`: a tela Central (menu, atalho do Painel e `/app/central` com `REPORTS_V2` desligada);
 *  - `hospitalityInbox`: a conversa (tipo de contato "Lead de reserva", "Convertido / Não convertido" com check-in,
 *    check-out e hóspedes, e a estadia no painel do lead).
 *
 * Tela Central (só decide com `REPORTS_V2` desligada) = central ligado E a conta JÁ a tinha: a migração não ligou o
 * módulo, ou alguém da conta o ligou ou desligou depois. Ter unidades ou ser hotel não dá a tela a quem nunca a teve.
 * Conversa = central ligado E (`departments` OU `attribution` OU é de hotel): ligar `central` nunca esconde o que outro
 * módulo já mostrava. É de hotel = módulo `units` OU ramo hotelaria OU usava a Central antes da migração OU, até a
 * estreia, a migração não ligou o módulo e a conta não está em `REPORTS_V2`.
 *
 * PURO e sem import de servidor.
 */
import { HOSPITALITY_SEGMENT } from "./orgLabels";

export type HospitalityInboxOrg = {
  settings: { modules?: { central?: boolean; units?: boolean; departments?: boolean; attribution?: boolean } };
  onboardingMeta?: { industry?: string };
  reportsCohortNoteFrom?: number;
  reportsEnabledByMigrationAt?: number;
  reportsModuleChangedByOrgAt?: number;
};

export function showsHotelReports(org: HospitalityInboxOrg): boolean {
  if (org.settings.modules?.central !== true) return false;
  return org.reportsEnabledByMigrationAt === undefined || org.reportsModuleChangedByOrgAt !== undefined;
}

function isHospitalityAccount(org: HospitalityInboxOrg, reportsV2: boolean): boolean {
  return (
    org.settings.modules?.units === true ||
    (org.onboardingMeta?.industry ?? "").trim().toLowerCase() === HOSPITALITY_SEGMENT ||
    org.reportsCohortNoteFrom !== undefined ||
    (org.reportsEnabledByMigrationAt === undefined && !reportsV2)
  );
}

export function showsHospitalityInbox(org: HospitalityInboxOrg, reportsV2: boolean): boolean {
  if (org.settings.modules?.central !== true) return false;
  return (
    org.settings.modules.departments === true ||
    org.settings.modules.attribution === true ||
    isHospitalityAccount(org, reportsV2)
  );
}
