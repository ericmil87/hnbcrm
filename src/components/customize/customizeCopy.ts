import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { GalleryGroupId } from "@/lib/layoutDraft";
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
