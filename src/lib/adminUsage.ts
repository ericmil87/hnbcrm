// Pure rules of "Uso por funcionalidade" (/admin/uso and the org detail card): PT-BR labels, group order,
// share/percent text, ranking and volume text. The catalogue (keys, order, groups) is the backend's single source.
import { FEATURES, FEATURE_BY_KEY, FEATURE_GROUPS, type FeatureGroup } from "../../convex/lib/platformFeatureCatalog";
import { EMPTY, formatCount, formatDateTime, formatRelativeParts } from "./format";

export interface FleetFeatureRow {
  key: string;
  orgs: number;
  volume: number | null;
  volumeUnit: string | null;
}

export interface OrgFeatureRow {
  key: string;
  inUse: boolean;
  volume: number | null;
  capped: boolean;
  lastUsedAt: number | null;
}

export interface FeatureText {
  /** PT-BR name shown on the row. */
  label: string;
  /** One plain sentence: when the feature counts as "in use". */
  definition: string;
  /** [singular, plural] of what the per-org volume counts (only features with `volumeUnit: "items"`). */
  noun?: readonly [string, string];
}

export const GROUP_LABELS: Readonly<Record<FeatureGroup, string>> = {
  channels: "Canais",
  ai: "IA",
  messaging: "Mensagens e campanhas",
  agenda: "Agenda",
  work: "Trabalho do dia a dia",
  integrations: "Integrações",
  workspace: "Conta e equipe",
};

export const GROUP_ORDER: ReadonlyArray<FeatureGroup> = FEATURE_GROUPS;

/** Build guard (adminUsage.test.ts): every catalogue key must have an entry here. */
export const FEATURE_TEXT: Readonly<Record<string, FeatureText>> = {
  whatsapp_connected: { label: "WhatsApp conectado", definition: "Tem ao menos um número de WhatsApp conectado agora.", noun: ["número", "números"] },
  whatsapp_bridge: { label: "WhatsApp por QR code", definition: "Tem ao menos um WhatsApp conectado por QR code (não oficial).", noun: ["número", "números"] },
  whatsapp_official_api: { label: "WhatsApp oficial (Meta)", definition: "Tem ao menos um WhatsApp ativo pela API oficial da Meta.", noun: ["número", "números"] },
  instagram_connected: { label: "Instagram conectado", definition: "Tem ao menos uma conta de Instagram ativa.", noun: ["conta", "contas"] },
  messenger_connected: { label: "Messenger conectado", definition: "Tem ao menos uma página de Messenger ativa.", noun: ["página", "páginas"] },
  ai_attendant: { label: "Atendente IA", definition: "IA ligada, com aceite da LGPD, e ao menos um atendente IA configurado.", noun: ["atendente", "atendentes"] },
  ai_mode_autopilot: { label: "Atendente IA: responde sozinha", definition: "Tem atendente IA ativo respondendo sozinho.", noun: ["atendente", "atendentes"] },
  ai_mode_suggest: { label: "Atendente IA: sugere respostas", definition: "Tem atendente IA ativo que só sugere e a pessoa envia.", noun: ["atendente", "atendentes"] },
  ai_mode_classify: { label: "Atendente IA: só classifica", definition: "Tem atendente IA ativo que apenas classifica as conversas.", noun: ["atendente", "atendentes"] },
  ai_attendances_month: { label: "Atendimentos da IA no mês", definition: "A IA fez ao menos um atendimento neste mês ou no anterior; o número é o do mês corrente." },
  ai_followups: { label: "Retomadas automáticas da IA", definition: "A IA já executou, ou tem agendada, ao menos uma retomada de conversa.", noun: ["concluída", "concluídas"] },
  ai_vision: { label: "IA lê imagens", definition: "IA ativa com a leitura de imagens ligada." },
  ai_voice_reply: { label: "IA responde em áudio", definition: "IA ativa, com atendente configurado e a resposta em áudio ligada." },
  ai_group_agent: { label: "IA em grupos", definition: "IA ativa com o agente de grupos ligado." },
  ai_copilot: { label: "Copiloto", definition: "O Copiloto já foi usado ao menos uma vez." },
  campaigns: { label: "Campanhas", definition: "Criou ao menos uma campanha, ou enviou campanha neste mês ou no anterior; o número é o do mês corrente." },
  whatsapp_groups: { label: "Grupos de WhatsApp", definition: "Monitora ao menos um grupo de WhatsApp." },
  group_posts: { label: "Publicações em grupos", definition: "Tem ao menos uma publicação programada em grupo ativa." },
  agenda_module: { label: "Agenda ligada", definition: "O módulo Agenda está ligado." },
  agenda_appointments: { label: "Agendamentos", definition: "Existe ao menos um agendamento." },
  agenda_ai_booking_on: { label: "IA marca na Agenda", definition: "Agenda ligada, atendente IA ativo (com atendente configurado) e marcação pela IA não desligada." },
  agenda_ai_booked: { label: "Agendamento feito pela IA", definition: "Existe ao menos um agendamento criado pela IA." },
  tasks: { label: "Tarefas e lembretes", definition: "Tem ao menos uma tarefa ou lembrete (inclui os criados por automação)." },
  task_projects: { label: "Projetos de tarefas", definition: "Tem ao menos um projeto de tarefas." },
  forms_published: { label: "Formulários publicados", definition: "Tem ao menos um formulário publicado." },
  forms_submissions: { label: "Respostas de formulário", definition: "Já recebeu ao menos uma resposta de formulário." },
  import_used: { label: "Importação de dados", definition: "Já concluiu ao menos uma importação." },
  api_keys: { label: "Chaves de integração", definition: "Tem ao menos uma chave de integração ativa.", noun: ["chave", "chaves"] },
  api_used: { label: "Integração em uso", definition: "Alguma chave de integração já foi usada (API ou MCP, que usam as mesmas chaves)." },
  webhooks_outgoing: { label: "Webhooks de saída", definition: "Tem ao menos um webhook de saída ativo.", noun: ["webhook", "webhooks"] },
  telegram_linked: { label: "Telegram vinculado", definition: "Ao menos uma pessoa da equipe vinculou o Telegram.", noun: ["vínculo", "vínculos"] },
  push_subscribed: { label: "Notificações no aparelho", definition: "Ao menos um aparelho recebe notificações push.", noun: ["aparelho", "aparelhos"] },
  translation: { label: "Tradução automática", definition: "O módulo de tradução automática está ligado." },
  member_scope: { label: "Carteira por responsável", definition: "A carteira por responsável está ligada." },
  units: { label: "Unidades", definition: "O módulo Unidades está ligado." },
  departments: { label: "Departamentos", definition: "O módulo Departamentos está ligado." },
  attribution: { label: "Atribuição de anúncios", definition: "O módulo de atribuição (origem do anúncio e retorno) está ligado." },
  central: { label: "Relatórios", definition: "O módulo Relatórios está ligado." },
  team_multi: { label: "Equipe com mais de uma pessoa", definition: "Mais de uma pessoa ativa na equipe.", noun: ["pessoa", "pessoas"] },
  catalog_module: { label: "Catálogo (módulo ligado)", definition: "O módulo Catálogo (produtos e serviços) está ligado." },
};

/** Unit of the FLEET volume (only the exact meters sum across the fleet). */
const FLEET_UNIT_TEXT: Readonly<Record<string, string>> = {
  attendances_month: "atendimentos no mês",
  campaign_sends_month: "envios no mês",
};

/** Variants/refinements of a parent feature: they would crowd the rankings with the same story. */
const RANKING_EXCLUDED: ReadonlySet<string> = new Set(["whatsapp_bridge", "whatsapp_official_api", "ai_mode_autopilot", "ai_mode_suggest", "ai_mode_classify"]);

export const RANKING_SIZE = 5;

export function featureLabel(key: string): string {
  return FEATURE_TEXT[key]?.label ?? key;
}

export function featureDefinition(key: string): string {
  return FEATURE_TEXT[key]?.definition ?? "";
}

/** 0..1, or `null` when there is nothing to divide by (never a fake 0%). */
export function shareOf(orgs: number, total: number): number | null {
  if (!(total > 0)) return null;
  return Math.min(1, Math.max(0, orgs / total));
}

/** "32%", "<1%" for a non-zero share that rounds to 0, the dash without a total. */
export function formatShare(share: number | null): string {
  if (share === null) return EMPTY;
  const pct = Math.round(share * 100);
  if (pct === 0 && share > 0) return "<1%";
  return `${pct}%`;
}

/** "12 de 38" */
export function adoptionText(orgs: number, total: number): string {
  return `${formatCount(orgs)} de ${formatCount(total)}`;
}

/** "1.240 atendimentos no mês", or `null` when the feature has no fleet volume. */
export function fleetVolumeText(row: Pick<FleetFeatureRow, "volume" | "volumeUnit">): string | null {
  if (row.volume === null || row.volumeUnit === null) return null;
  const unit = FLEET_UNIT_TEXT[row.volumeUnit];
  return unit ? `${formatCount(row.volume)} ${unit}` : formatCount(row.volume);
}

/** "25+ tarefas" (capped) / "3 tarefas" / "1 tarefa"; `null` when the feature has no volume. */
export function orgVolumeText(key: string, volume: number | null, capped: boolean): string | null {
  if (volume === null) return null;
  const spec = FEATURE_BY_KEY[key];
  if (!spec || spec.volumeUnit === null) return null;
  const n = `${formatCount(volume)}${capped ? "+" : ""}`;
  if (spec.volumeUnit === "attendances_month") return `${n} atendimentos no mês`;
  if (spec.volumeUnit === "campaign_sends_month") return `${n} envios no mês`;
  const noun = FEATURE_TEXT[key]?.noun;
  if (!noun) return n;
  return `${n} ${volume === 1 && !capped ? noun[0] : noun[1]}`;
}

/** "último uso há 3 dias" / "último uso em 09 de mar. de 2025"; `null` without a date. */
export function lastUsedText(lastUsedAt: number | null, now: number, timeZone?: string): string | null {
  if (lastUsedAt === null) return null;
  const { kind, text: rel } = formatRelativeParts(lastUsedAt, now, { timeZone });
  if (kind === "empty") return null;
  return kind === "ago" || kind === "now" ? `último uso ${rel}` : `último uso em ${rel}`;
}

/** "Medido em 11/12/2026 18:00 · 38 empresas (sem contas de demonstração)" */
export function measuredLine(computedAt: number, totalOrgs: number, timeZone?: string): string {
  const orgs = `${formatCount(totalOrgs)} ${totalOrgs === 1 ? "empresa" : "empresas"}`;
  return `Medido em ${formatDateTime(computedAt, { timeZone })} · ${orgs} (sem contas de demonstração)`;
}

/** A measurement older than this (relative to the page's rounded now) is flagged as stale. */
export const STALE_AFTER_MS = 36 * 3_600_000;

export function isUsageStale(computedAt: number, now: number): boolean {
  return now - computedAt > STALE_AFTER_MS;
}

/** "Medição desatualizada: a última rodada foi em 10/12 07:10" (Brasília time). */
export function staleLine(computedAt: number, timeZone?: string): string {
  const dt = formatDateTime(computedAt, { timeZone }); // DD/MM/AAAA HH:MM
  const short = dt.replace(/^(\d{2}\/\d{2})\/\d{4}/, "$1");
  return `Medição desatualizada: a última rodada foi em ${short}`;
}

/** "3 empresas não puderam ser medidas nesta rodada"; `null` when none failed. */
export function failedOrgsLine(failedOrgs: number | undefined): string | null {
  if (!failedOrgs || failedOrgs <= 0) return null;
  return failedOrgs === 1 ? "1 empresa não pôde ser medida nesta rodada" : `${formatCount(failedOrgs)} empresas não puderam ser medidas nesta rodada`;
}

export type UsageSort = "catalogo" | "adocao";

export interface FleetFeatureView extends FleetFeatureRow {
  label: string;
  definition: string;
  share: number | null;
  /** Nobody uses it: rendered muted. */
  unused: boolean;
}

export interface FleetGroupView {
  group: FeatureGroup;
  label: string;
  features: FleetFeatureView[];
}

/** Groups in catalogue order; inside, catalogue order or most-adopted first (ties keep catalogue order). */
export function buildFleetGroups(rows: ReadonlyArray<FleetFeatureRow>, totalOrgs: number, sort: UsageSort): FleetGroupView[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return GROUP_ORDER.map((group) => {
    const features = FEATURES.filter((f) => f.group === group).map((spec): FleetFeatureView => {
      const row = byKey.get(spec.key) ?? { key: spec.key, orgs: 0, volume: null, volumeUnit: null };
      return { ...row, label: featureLabel(spec.key), definition: featureDefinition(spec.key), share: shareOf(row.orgs, totalOrgs), unused: row.orgs === 0 };
    });
    if (sort === "adocao") features.sort((a, b) => b.orgs - a.orgs); // Array.sort is stable: ties keep catalogue order
    return { group, label: GROUP_LABELS[group], features };
  }).filter((g) => g.features.length > 0);
}

export interface UsageRanking {
  top: FleetFeatureView[];
  bottom: FleetFeatureView[];
  /** How many ranked features have zero companies (the bottom list is usually all zeros). */
  unusedCount: number;
}

/** Top/bottom by share, without the variants of RANKING_EXCLUDED. Top lists only used features; no overlap. */
export function buildRanking(rows: ReadonlyArray<FleetFeatureRow>, totalOrgs: number): UsageRanking {
  const ranked = buildFleetGroups(rows, totalOrgs, "catalogo")
    .flatMap((g) => g.features)
    .filter((f) => !RANKING_EXCLUDED.has(f.key));
  const top = [...ranked].filter((f) => f.orgs > 0).sort((a, b) => b.orgs - a.orgs).slice(0, RANKING_SIZE);
  const topKeys = new Set(top.map((f) => f.key));
  const bottom = [...ranked].filter((f) => !topKeys.has(f.key)).sort((a, b) => a.orgs - b.orgs).slice(0, RANKING_SIZE);
  return { top, bottom, unusedCount: ranked.filter((f) => f.orgs === 0).length };
}

export interface OrgFeatureItem extends OrgFeatureRow {
  label: string;
  definition: string;
  volumeText: string | null;
  lastUsed: string | null;
}

export interface OrgGroupView {
  group: FeatureGroup;
  label: string;
  features: OrgFeatureItem[];
  inUseCount: number;
}

/** Org detail: catalogue order, grouped. Empty input (never computed) = no groups. */
export function buildOrgGroups(rows: ReadonlyArray<OrgFeatureRow>, now: number, timeZone?: string): OrgGroupView[] {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return GROUP_ORDER.map((group) => {
    const features = FEATURES.filter((f) => f.group === group && byKey.has(f.key)).map((spec): OrgFeatureItem => {
      const r = byKey.get(spec.key) as OrgFeatureRow;
      return {
        ...r,
        label: featureLabel(spec.key),
        definition: featureDefinition(spec.key),
        volumeText: r.inUse ? orgVolumeText(spec.key, r.volume, r.capped) : null,
        lastUsed: r.inUse ? lastUsedText(r.lastUsedAt, now, timeZone) : null,
      };
    });
    return { group, label: GROUP_LABELS[group], features, inUseCount: features.filter((f) => f.inUse).length };
  }).filter((g) => g.features.length > 0);
}
