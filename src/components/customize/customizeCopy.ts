import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { ListedBlock, GalleryGroupId } from "@/lib/layoutDraft";
import type { TemplateSegment } from "../../../convex/lib/widgetCatalog";

/** Nome curto de cada pergunta da galeria, para o filtro. */
export const GROUP_LABELS: Record<GalleryGroupId, string> = defineCopy(() => ({
  today: t`Hoje`,
  summary: t`Resumo`,
  result: t`Resultado`,
  service: t`Atendimento`,
  team: t`Equipe`,
  tasks: t`Tarefas`,
  source: t`Origem`,
  custom: t`Seus campos`,
  units: t`Unidades`,
}));

export const SEGMENT_LABELS: Record<TemplateSegment, string> = defineCopy(() => ({
  imobiliaria: t`Imobiliária`,
  clinica: t`Clínica ou terapeuta`,
  hotelaria: t`Pousada ou hotel`,
  servicos: t`Serviços e outros`,
  loja: t`Loja`,
  educacao: t`Escola`,
}));

export const BLOCK_REASONS: Record<ListedBlock, string> = defineCopy(() => ({
  reports_off: t`O módulo Relatórios está desligado nesta conta.`,
  team_only: t`Só para quem vê os números da equipe.`,
  permission: t`Precisa de permissão para ver relatórios.`,
  own_permission: t`O seu acesso não inclui esta informação.`,
  units: t`O módulo Unidades está desligado.`,
  departments: t`O módulo Departamentos está desligado.`,
  attribution: t`O módulo Origem e investimento está desligado.`,
  scheduling: t`A Agenda está desligada.`,
  ai: t`O atendente de IA está desligado.`,
  members: t`Precisa de 2 ou mais pessoas ativas na equipe.`,
  sources: t`Precisa de 2 ou mais origens de leads cadastradas.`,
  numbers: t`Precisa de 2 ou mais números conectados.`,
  custom_field: t`Precisa de um campo de seleção nos leads.`,
  goal: t`Precisa de uma meta cadastrada.`,
}));
