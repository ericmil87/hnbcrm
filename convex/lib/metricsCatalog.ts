/**
 * Painel v2: catálogo das métricas de `metricsDaily` e das definições mostradas no "i" de cada
 * cartão. Fonte única do que cada número significa (o mesmo texto serve o painel, os filtros das
 * listas e a op de conferência).
 *
 * PURO e sem import de servidor: o front importa este arquivo direto (como `plans.ts`).
 * Chave nova de métrica = entrada aqui + gancho em `lib/metricsHooks.ts` + (se tiver origem
 * recontável) a família em `lib/metricsSource.ts`. Ver docs/architecture/dashboard.md.
 */

export type MetricUnit = "count" | "currency" | "days";

/** De onde a métrica pode ser recontada (backfill/conferência). `null` = só incremento ao vivo. */
export type MetricFamily = "leads_created" | "leads_closed" | "handoffs" | "messages";

export type MetricDef = {
  label: string;
  /** O que conta. */
  definition: string;
  /** O que NÃO conta ("" = nada a dizer). */
  excludes: string;
  unit: MetricUnit;
  /** O que a dimensão (`dim`) carrega. */
  dims: string;
  family: MetricFamily | null;
};

export const METRICS = {
  leads_created: {
    label: "Contatos novos",
    definition: "Lead criado no dia.",
    excludes: "Leads criados por importação ficam na dimensão à parte \"import\" e não entram em \"contato novo\".",
    unit: "count",
    dims: "origem: \"src:<id da origem>\", \"none\" (sem origem) ou \"import\"",
    family: "leads_created",
  },
  stage_moves: {
    label: "Mudanças de etapa",
    definition: "Lead que mudou de etapa no funil (qualquer ator).",
    excludes: "Gravar de novo a mesma etapa não é mudança.",
    unit: "count",
    dims: "\"<id da etapa de origem>><id da etapa de destino>\"",
    family: null,
  },
  leads_won: {
    label: "Ganhos",
    definition: "Lead que entrou em etapa de ganho no período.",
    excludes: "Trocar entre duas etapas de ganho não conta de novo.",
    unit: "count",
    dims: "sem dimensão",
    family: "leads_closed",
  },
  leads_lost: {
    label: "Perdidos",
    definition: "Lead que entrou em etapa de perda no período.",
    excludes: "Trocar entre duas etapas de perda não conta de novo.",
    unit: "count",
    dims: "sem dimensão",
    family: "leads_closed",
  },
  won_value: {
    label: "Valor ganho",
    definition: "Soma do valor dos leads ganhos no período.",
    excludes: "",
    unit: "currency",
    dims: "moeda do lead (ex.: \"BRL\")",
    family: "leads_closed",
  },
  stage_days: {
    label: "Dias na etapa",
    definition: "Soma dos dias que os leads ficaram na etapa de onde saíram (divida por mudanças de etapa com a mesma origem para a média).",
    excludes: "Lead sem data de entrada na etapa.",
    unit: "days",
    dims: "\"s:<id da etapa de origem>\"",
    family: null,
  },
  messages_in: {
    label: "Mensagens recebidas",
    definition: "Mensagem do cliente em conversa 1 a 1.",
    excludes: "Notas internas, grupos (contados à parte) e histórico importado do aparelho.",
    unit: "count",
    dims: "canal (whatsapp, instagram, messenger, telegram, email, webchat, internal)",
    family: "messages",
  },
  messages_out: {
    label: "Mensagens enviadas",
    definition: "Mensagem enviada ao cliente em conversa 1 a 1. Enviada pelo celular conta como humana.",
    excludes: "Notas internas, grupos (contados à parte), histórico importado e avisos da agenda.",
    unit: "count",
    dims: "\"ai\", \"human\", \"auto\" (resposta automática do aparelho, eco de outro app, boas-vindas) ou \"campaign\"",
    family: "messages",
  },
  media_in: {
    label: "Áudios e imagens recebidos",
    definition: "Mensagem recebida em conversa 1 a 1 cujo conteúdo é áudio ou imagem.",
    excludes: "As mesmas exclusões de mensagens recebidas.",
    unit: "count",
    dims: "\"audio\" ou \"image\"",
    family: "messages",
  },
  group_messages_in: {
    label: "Mensagens recebidas em grupos",
    definition: "Mensagem de um membro numa sala de grupo acompanhada.",
    excludes: "Histórico importado.",
    unit: "count",
    dims: "canal",
    family: "messages",
  },
  group_messages_out: {
    label: "Mensagens enviadas em grupos",
    definition: "Mensagem enviada pela conta numa sala de grupo acompanhada.",
    excludes: "Notas internas e histórico importado.",
    unit: "count",
    dims: "\"ai\", \"human\", \"auto\" ou \"campaign\"",
    family: "messages",
  },
  reply_time: {
    label: "Tempo de resposta",
    definition: "Da primeira mensagem do cliente ainda sem resposta até a primeira resposta enviada (IA ou pessoa), por faixa.",
    excludes: "Conversa iniciada pela equipe; mensagens seguidas do cliente contam uma vez; mensagem automática e campanha não são resposta.",
    unit: "count",
    dims: "\"<ai|human>:<faixa>\" (faixas em REPLY_TIME_BUCKETS)",
    family: "messages",
  },
  conv_active: {
    label: "Conversas ativas no dia",
    definition: "Conversa 1 a 1 com pelo menos uma mensagem do cliente no dia.",
    excludes: "Grupos, contatos marcados como \"não é cliente\" e histórico importado do aparelho.",
    unit: "count",
    dims: "sem dimensão",
    family: "messages",
  },
  conv_ai: {
    label: "Conversas com resposta da IA",
    definition: "Conversa ativa no dia (o cliente falou) em que a IA respondeu no mesmo dia.",
    excludes: "As mesmas exclusões de conversas ativas.",
    unit: "count",
    dims: "sem dimensão",
    family: "messages",
  },
  conv_human: {
    label: "Conversas com resposta humana",
    definition: "Conversa ativa no dia (o cliente falou) em que uma pessoa respondeu no mesmo dia, pelo app ou pelo celular.",
    excludes: "Resposta automática do aparelho, campanha e avisos da agenda.",
    unit: "count",
    dims: "sem dimensão",
    family: "messages",
  },
  conv_both: {
    label: "Conversas com IA e pessoa",
    definition: "Conversa ativa no dia em que a IA e uma pessoa responderam no mesmo dia. \"Só a IA respondeu\" = conversas com resposta da IA menos este número.",
    excludes: "",
    unit: "count",
    dims: "sem dimensão",
    family: "messages",
  },
  handoffs: {
    label: "Repasses",
    definition: "Repasse criado no dia (pedido por pessoa, pela IA, por palavra-chave ou por falha).",
    excludes: "Pedido repetido enquanto já existe um repasse aberto.",
    unit: "count",
    dims: "origem do repasse (ex.: \"human\", \"tool\", \"keyword\"); \"unknown\" quando não registrada",
    family: "handoffs",
  },
} as const satisfies Record<string, MetricDef>;

export type MetricKey = keyof typeof METRICS;
export const METRIC_KEYS = Object.keys(METRICS) as MetricKey[];

export function isMetricKey(value: unknown): value is MetricKey {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(METRICS, value);
}

/** Métricas recontadas por cada família (uma leitura da origem recalcula todas juntas). */
export const FAMILY_METRICS: Record<MetricFamily, MetricKey[]> = {
  leads_created: METRIC_KEYS.filter((k) => METRICS[k].family === "leads_created"),
  leads_closed: METRIC_KEYS.filter((k) => METRICS[k].family === "leads_closed"),
  handoffs: METRIC_KEYS.filter((k) => METRICS[k].family === "handoffs"),
  messages: METRIC_KEYS.filter((k) => METRICS[k].family === "messages"),
};
export const METRIC_FAMILIES = Object.keys(FAMILY_METRICS) as MetricFamily[];

// ── Dimensões ───────────────────────────────────────────────────────────────

export const DIM_NONE = "";
export const LEAD_DIM_NO_SOURCE = "none";
export const LEAD_DIM_IMPORT = "import";
export const HANDOFF_DIM_UNKNOWN = "unknown";

export type OutboundDim = "ai" | "human" | "auto" | "campaign";
export const OUTBOUND_DIMS: readonly OutboundDim[] = ["ai", "human", "auto", "campaign"];
export const OUTBOUND_DIM_LABELS: Record<OutboundDim, string> = {
  ai: "IA",
  human: "Pessoa",
  auto: "Automática",
  campaign: "Campanha",
};

export function leadSourceDim(sourceId: string | null | undefined): string {
  return sourceId ? `src:${sourceId}` : LEAD_DIM_NO_SOURCE;
}
export function stageMoveDim(fromStageId: string, toStageId: string): string {
  return `${fromStageId}>${toStageId}`;
}
export function stageDaysDim(fromStageId: string): string {
  return `s:${fromStageId}`;
}

/** Faixas do tempo de resposta (limite superior exclusivo; a última não tem teto). Nunca média. */
export const REPLY_TIME_BUCKETS = [
  { key: "lt1m", label: "até 1 min", maxMs: 60_000 },
  { key: "lt5m", label: "1 a 5 min", maxMs: 5 * 60_000 },
  { key: "lt15m", label: "5 a 15 min", maxMs: 15 * 60_000 },
  { key: "lt1h", label: "15 min a 1 h", maxMs: 60 * 60_000 },
  { key: "lt4h", label: "1 a 4 h", maxMs: 4 * 60 * 60_000 },
  { key: "lt24h", label: "4 a 24 h", maxMs: 24 * 60 * 60_000 },
  { key: "gte24h", label: "mais de 24 h", maxMs: Infinity },
] as const;
export type ReplyTimeBucketKey = (typeof REPLY_TIME_BUCKETS)[number]["key"];

export function replyTimeBucket(elapsedMs: number): ReplyTimeBucketKey {
  for (const bucket of REPLY_TIME_BUCKETS) if (elapsedMs < bucket.maxMs) return bucket.key;
  return "gte24h";
}
export function replyTimeDim(who: "ai" | "human", elapsedMs: number): string {
  return `${who}:${replyTimeBucket(elapsedMs)}`;
}

// ── Tetos das consultas (`convex/metrics.ts`) ───────────────────────────────

export const MAX_SERIES_DAYS = 400;
export const MAX_SERIES_METRICS = 12;
export const MAX_SERIES_ROWS = 6000;
export const MAX_TODAY_DAYS = 3;

// ── Definições que não são contador (calculadas na leitura ou em lista) ─────

export const WAITING_REPLY_WINDOW_HOURS = 48;
export const STALLED_LEAD_DAYS = 7;

export type GlossaryEntry = { label: string; definition: string; excludes: string };

export const METRIC_GLOSSARY = {
  waiting_reply: {
    label: "Esperando resposta",
    definition: `Conversa 1 a 1 em que o cliente falou por último, dentro da janela (padrão ${WAITING_REPLY_WINDOW_HOURS} h), não dispensada.`,
    excludes: "Arquivadas, grupos e contatos marcados como \"não é cliente\".",
  },
  ai_only: {
    label: "Só a IA respondeu (no dia)",
    definition: "Conversa com resposta da IA e nenhuma resposta humana naquele dia. É por dia: não quer dizer que a IA resolveu a conversa.",
    excludes: "",
  },
  off_hours: {
    label: "Fora do horário",
    definition: "Mensagem recebida fora de segunda a sexta, das 8h às 18h, no fuso da conta.",
    excludes: "",
  },
  stalled: {
    label: "Parado",
    definition: `Lead não arquivado, fora de etapa de ganho ou perda, na mesma etapa há mais de ${STALLED_LEAD_DAYS} dias.`,
    excludes: "",
  },
  ai_attendance: {
    label: "Atendimento IA",
    definition: "O mesmo do extrato: contato distinto atendido pela IA no mês.",
    excludes: "",
  },
  auto_reply: {
    label: "Mensagem automática do aparelho",
    definition: "Saudação ou ausência enviada pelo próprio WhatsApp Business. Não é resposta de ninguém: fica numa dimensão própria e não encerra a espera do cliente.",
    excludes: "",
  },
} as const satisfies Record<string, GlossaryEntry>;

/** Horário comercial padrão de "fora do horário" (fuso da conta; configurável depois). */
export const DEFAULT_BUSINESS_HOURS = { weekdays: [1, 2, 3, 4, 5], startHour: 8, endHour: 18 } as const;
