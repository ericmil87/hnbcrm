import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";

export interface OrgModules {
  units: boolean;
  departments: boolean;
  attribution: boolean;
  central: boolean;
  demoMode: boolean;
  /** Instagram e Messenger (Meta Messaging). NÃO acende a Central. */
  metaMessaging: boolean;
  /** Copiloto no Telegram da equipe. */
  telegram: boolean;
  /** Tradução automática das conversas (v0.80). */
  translation: boolean;
  /** Agenda v2: agendamentos por recurso (salas, profissionais). Desligado = a Agenda de hoje. NÃO acende a Central. */
  scheduling: boolean;
  /** Carteira por responsável: membro `agent` só vê as conversas da carteira dele. NÃO acende a Central. */
  memberScope: boolean;
  /** Catálogo de produtos. NÃO acende a Central. */
  catalog: boolean;
  /** Contatos fora do CRM: quem atende tira contatos pessoais do CRM (o CRM deixa de guardá-los). NÃO acende a Central. */
  privateContacts: boolean;
}

/** Módulos ligáveis por org (tudo menos `demoMode`). */
export type OrgModuleKey = keyof Omit<OrgModules, "demoMode">;

const ALL_OFF: OrgModules = {
  units: false,
  departments: false,
  attribution: false,
  central: false,
  demoMode: false,
  metaMessaging: false,
  telegram: false,
  translation: false,
  scheduling: false,
  memberScope: false,
  catalog: false,
  privateContacts: false,
};

/** Gate da Central: `metaMessaging`, `telegram`, `translation`, `scheduling`, `memberScope`, `privateContacts` e `demoMode` ficam de fora de propósito. */
export function computeAnyEnabled(m: OrgModules): boolean {
  return m.units || m.departments || m.attribution || m.central;
}

/**
 * Módulos opcionais da org (MVP "Central"). Enquanto carrega — ou sem org —
 * tudo vem DESLIGADO: org que não ligou nada nunca vê a UI nova, nem por um
 * frame.
 */
export function useOrgModules(organizationId: Id<"organizations"> | undefined | null): {
  modules: OrgModules;
  isLoading: boolean;
  anyEnabled: boolean;
} {
  const data = useQuery(
    api.orgModules.getOrgModules,
    organizationId ? { organizationId } : "skip"
  );
  const modules = data ?? ALL_OFF;
  return {
    modules,
    isLoading: organizationId ? data === undefined : false,
    anyEnabled: computeAnyEnabled(modules),
  };
}
