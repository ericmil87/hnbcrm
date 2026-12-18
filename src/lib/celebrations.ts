import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

export type MilestoneId =
  | "first_lead"
  | "first_contact"
  | "first_invite"
  | "first_webhook"
  | "custom_fields"
  | "wizard_complete"
  | "checklist_complete";

export interface MilestoneConfig {
  title: string;
  description: string;
}

export const MILESTONES: Record<MilestoneId, MilestoneConfig> = defineCopy(() => ({
  first_lead: {
    title: t`Primeiro lead`,
    description: t`Você criou seu primeiro lead no CRM.`,
  },
  first_contact: {
    title: t`Primeiro contato`,
    description: t`Seu primeiro contato foi adicionado.`,
  },
  first_invite: {
    title: t`Equipe crescendo`,
    description: t`Você convidou seu primeiro membro.`,
  },
  first_webhook: {
    title: t`Integrado`,
    description: t`Webhook ou chave de integração configurado.`,
  },
  custom_fields: {
    title: t`Personalizado`,
    description: t`Campos personalizados explorados.`,
  },
  wizard_complete: {
    title: t`Tudo pronto`,
    description: t`Seu CRM está configurado e pronto para usar.`,
  },
  checklist_complete: {
    title: t`Missão cumprida`,
    description: t`Todos os passos iniciais foram concluídos.`,
  },
}));

export interface SpotlightConfig {
  id: string;
  title: string;
  description: string;
}

export const SPOTLIGHTS: SpotlightConfig[] = defineCopy(() => [
  {
    id: "board",
    title: t`Funil de vendas`,
    description:
      t`Arraste cards entre etapas para atualizar o status dos seus leads.`,
  },
  {
    id: "contacts",
    title: t`Contatos`,
    description:
      t`Cadastre e organize contatos. Use a busca por nome, e-mail ou empresa.`,
  },
  {
    id: "inbox",
    title: t`Conversas`,
    description:
      t`Todas as conversas em um só lugar — WhatsApp, e-mail e chat do site.`,
  },
  {
    id: "handoffs",
    title: t`Requer atenção`,
    description:
      t`Quando a IA precisar de alguém da equipe, a conversa aparece aqui.`,
  },
  {
    id: "team",
    title: t`Equipe`,
    description:
      t`Gerencie pessoas e agentes de IA como uma só equipe.`,
  },
]);
