/**
 * Chamados de suporte (Ajuda → /admin/suporte) — parte PURA: validadores, limites,
 * rótulos, saneamento do contexto, transições de status e prévia. Sem `ctx`, sem relógio.
 * O front pode importar daqui (rótulos e limites são a fonte única).
 *
 * Modelo: o chamado pertence à ORGANIZAÇÃO de quem abriu (`supportTickets.organizationId`);
 * o suporte (super-admin da plataforma, `lib/platformAdmin.ts`) responde de fora da org, sem
 * linha em `teamMembers`. Detalhes e decisões: `docs/architecture/support.md`.
 */
import { v, type Infer } from "convex/values";
import { truncateGraphemes } from "./notificationCopy";

// ── Uniões literais ─────────────────────────────────────────────────────────

/** `open` = aguardando o suporte; `waiting_customer` = aguardando o cliente. */
export const SUPPORT_STATUSES = ["open", "waiting_customer", "resolved", "closed"] as const;
export const SUPPORT_CATEGORIES = ["duvida", "problema", "cobranca", "sugestao", "outro"] as const;
export const SUPPORT_PRIORITIES = ["baixa", "normal", "alta", "urgente"] as const;

export const supportTicketStatusValidator = v.union(
  v.literal("open"),
  v.literal("waiting_customer"),
  v.literal("resolved"),
  v.literal("closed"),
);
export const supportTicketCategoryValidator = v.union(
  v.literal("duvida"),
  v.literal("problema"),
  v.literal("cobranca"),
  v.literal("sugestao"),
  v.literal("outro"),
);
export const supportTicketPriorityValidator = v.union(
  v.literal("baixa"),
  v.literal("normal"),
  v.literal("alta"),
  v.literal("urgente"),
);
export const supportAuthorTypeValidator = v.union(v.literal("user"), v.literal("support"), v.literal("system"));
export const supportLastMessageByValidator = v.union(v.literal("user"), v.literal("support"));

export type SupportStatus = Infer<typeof supportTicketStatusValidator>;
export type SupportCategory = Infer<typeof supportTicketCategoryValidator>;
export type SupportPriority = Infer<typeof supportTicketPriorityValidator>;
export type SupportAuthorType = Infer<typeof supportAuthorTypeValidator>;

export const SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = {
  open: "Aguardando suporte",
  waiting_customer: "Aguardando você",
  resolved: "Resolvido",
  closed: "Encerrado",
};
export const SUPPORT_CATEGORY_LABELS: Record<SupportCategory, string> = {
  duvida: "Dúvida",
  problema: "Problema",
  cobranca: "Cobrança",
  sugestao: "Sugestão",
  outro: "Outro",
};
export const SUPPORT_PRIORITY_LABELS: Record<SupportPriority, string> = {
  baixa: "Baixa",
  normal: "Normal",
  alta: "Alta",
  urgente: "Urgente",
};

// ── Contexto capturado pelo cliente (+ resolvido no servidor) ────────────────

/** O que o cliente manda (tudo opcional; cortado no servidor). Nunca URL com query string. */
export const supportClientContextValidator = v.object({
  area: v.optional(v.string()),
  appVersion: v.optional(v.string()),
  userAgent: v.optional(v.string()),
  viewport: v.optional(v.string()),
  theme: v.optional(v.string()),
});
export type SupportClientContext = Infer<typeof supportClientContextValidator>;

/** Gravado no chamado: o do cliente saneado + retrato do plano e nome da org na abertura. */
export const supportTicketContextValidator = v.object({
  area: v.optional(v.string()),
  appVersion: v.optional(v.string()),
  userAgent: v.optional(v.string()),
  viewport: v.optional(v.string()),
  theme: v.optional(v.string()),
  orgName: v.optional(v.string()),
  planKey: v.optional(v.string()),
  planStatus: v.optional(v.string()),
  planGated: v.optional(v.boolean()),
});
export type SupportTicketContext = Infer<typeof supportTicketContextValidator>;

export const CONTEXT_LIMITS = { area: 80, appVersion: 40, userAgent: 300, viewport: 20, theme: 24, orgName: 120 } as const;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/g;

function cleanShort(raw: string | undefined, max: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return s || undefined;
}

/**
 * Chave curta da área do app: nunca URL completa. Tira esquema/host, corta em `?`/`#`,
 * mantém só `[A-Za-z0-9/_.:-]`. "https://x/app/entrada?conversation=1" → "/app/entrada".
 */
export function sanitizeArea(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  let s = raw.trim();
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
  s = s.split(/[?#]/)[0] ?? "";
  s = s.replace(/[^A-Za-z0-9/_.:-]/g, "").slice(0, CONTEXT_LIMITS.area);
  return s || undefined;
}

export function sanitizeClientContext(ctx: SupportClientContext | undefined): SupportClientContext {
  if (!ctx) return {};
  const out: SupportClientContext = {};
  const area = sanitizeArea(ctx.area);
  if (area) out.area = area;
  const appVersion = cleanShort(ctx.appVersion, CONTEXT_LIMITS.appVersion);
  if (appVersion) out.appVersion = appVersion;
  const userAgent = cleanShort(ctx.userAgent, CONTEXT_LIMITS.userAgent);
  if (userAgent) out.userAgent = userAgent;
  const viewport = cleanShort(ctx.viewport, CONTEXT_LIMITS.viewport);
  if (viewport && /^[0-9x× ]+$/i.test(viewport)) out.viewport = viewport.replace(/\s/g, "");
  const theme = cleanShort(ctx.theme, CONTEXT_LIMITS.theme);
  if (theme && /^[a-z0-9_-]+$/i.test(theme)) out.theme = theme;
  return out;
}

// ── Textos e limites ────────────────────────────────────────────────────────

export const SUPPORT_LIMITS = {
  subjectMax: 120,
  bodyMax: 5000,
  previewMax: 120,
  filesPerMessage: 5,
  cannedTitleMax: 80,
  cannedBodyMax: 5000,
  cannedMax: 200,
  /** Mensagens devolvidas pelo detalhe (mais recentes). */
  detailMessages: 200,
} as const;

export const SUPPORT_ERRORS = {
  subjectRequired: "Informe o assunto do chamado.",
  subjectTooLong: `O assunto pode ter até ${SUPPORT_LIMITS.subjectMax} caracteres.`,
  bodyRequired: "Escreva a sua mensagem.",
  bodyTooLong: `A mensagem pode ter até ${SUPPORT_LIMITS.bodyMax} caracteres.`,
  notFound: "Chamado não encontrado.",
  closed: "Este chamado foi encerrado. Abra um novo chamado se precisar de ajuda.",
  tooManyFiles: `Anexe no máximo ${SUPPORT_LIMITS.filesPerMessage} arquivos por mensagem.`,
  invalidFile: "Anexo inválido. Envie o arquivo novamente.",
  fileType: "Tipo de arquivo não aceito no suporte. Envie imagem, PDF ou texto.",
} as const;

/** Texto livre (assunto/corpo): sem caracteres de controle exceto quebra de linha; aparado. */
export function cleanBody(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
}

export function cleanSubject(raw: string): string {
  return raw.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
}

/** Erro de validação (mensagem PT-BR) ou null. */
export function subjectProblem(subject: string): string | null {
  if (!subject) return SUPPORT_ERRORS.subjectRequired;
  if (subject.length > SUPPORT_LIMITS.subjectMax) return SUPPORT_ERRORS.subjectTooLong;
  return null;
}

export function bodyProblem(body: string): string | null {
  if (!body) return SUPPORT_ERRORS.bodyRequired;
  if (body.length > SUPPORT_LIMITS.bodyMax) return SUPPORT_ERRORS.bodyTooLong;
  return null;
}

/** Prévia da lista: uma linha, corte por grafema (nunca parte emoji). */
export function previewOf(body: string): string {
  return truncateGraphemes(body, SUPPORT_LIMITS.previewMax);
}

// ── Transições ──────────────────────────────────────────────────────────────

/** Cliente respondeu: aguardando o cliente / resolvido voltam a aguardar o suporte. Encerrado recusa. */
export function statusAfterCustomerReply(current: SupportStatus): SupportStatus | null {
  if (current === "closed") return null;
  return "open";
}

/**
 * Resposta PÚBLICA do suporte: padrão `waiting_customer` (inclusive num chamado resolvido ou
 * encerrado: quem responde reabre a conversa com o cliente); `setStatus` explícito vence.
 */
export function statusAfterSupportReply(setStatus?: SupportStatus): SupportStatus {
  return setStatus ?? "waiting_customer";
}

/** A abertura marca prioridade: "isso está me impedindo de trabalhar" vira `alta`. */
export function initialPriority(blockingWork: boolean | undefined): SupportPriority {
  return blockingWork ? "alta" : "normal";
}

/** Texto da mensagem de sistema para uma mudança de status (sem dado de cliente). */
export function statusChangeText(to: SupportStatus, by: "support" | "customer"): string {
  if (by === "customer") return to === "closed" ? "Chamado encerrado por você." : `Status: ${SUPPORT_STATUS_LABELS[to]}.`;
  switch (to) {
    case "resolved":
      return "O suporte marcou este chamado como resolvido.";
    case "closed":
      return "O suporte encerrou este chamado.";
    case "open":
      return "O chamado foi reaberto.";
    case "waiting_customer":
      return "O suporte aguarda a sua resposta.";
  }
}

// ── Anexos ──────────────────────────────────────────────────────────────────

/** Tipos aceitos no suporte (subconjunto do upload humano de `lib/fileValidation.ts`). */
export const SUPPORT_ATTACHMENT_MIME_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
];
/** Teto por anexo de suporte (abaixo do teto por tipo do upload humano). */
export const SUPPORT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

// ── Rate limit (janela fixa na tabela `onboardingRateLimits`, prefixo `support:`) ─

export type SupportRateKind = "create" | "reply" | "upload";
export const SUPPORT_RATE_LIMITS: Record<SupportRateKind, Array<{ name: string; windowMs: number; limit: number }>> = {
  create: [
    { name: "1h", windowMs: 60 * 60 * 1000, limit: 5 },
    { name: "1d", windowMs: 24 * 60 * 60 * 1000, limit: 20 },
  ],
  reply: [
    { name: "10m", windowMs: 10 * 60 * 1000, limit: 20 },
    { name: "1d", windowMs: 24 * 60 * 60 * 1000, limit: 200 },
  ],
  upload: [
    { name: "10m", windowMs: 10 * 60 * 1000, limit: 30 },
    { name: "1d", windowMs: 24 * 60 * 60 * 1000, limit: 150 },
  ],
};

export function supportRateKey(kind: SupportRateKind, userId: string, windowName: string): string {
  return `support:${kind}:${userId}:${windowName}`;
}

export function supportRateMessage(kind: SupportRateKind, retryAfterMs: number): string {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  const wait = seconds < 120 ? `${seconds} s` : seconds < 7200 ? `${Math.ceil(seconds / 60)} min` : `${Math.ceil(seconds / 3600)} h`;
  const what = kind === "create" ? "Muitos chamados abertos" : kind === "reply" ? "Muitas mensagens enviadas" : "Muitos anexos enviados";
  return `${what} em pouco tempo. Tente de novo em ${wait}.`;
}

// ── Alerta ao dono (porta `platformAlert`) ───────────────────────────────────

/**
 * Dois kinds GLOBAIS (não por chamado): no máximo 1 e-mail por janela para chamados novos e 1 para
 * respostas de clientes, qualquer que seja o número de contas/chamados. O badge do inbox é o sinal
 * em tempo real; o e-mail só cutuca. Também evita uma linha de `platformAlerts` por chamado.
 */
export const SUPPORT_ALERT_THROTTLE_MS = 15 * 60 * 1000;
export const SUPPORT_ALERT_KINDS = {
  created: "support_new_ticket",
  customer_reply: "support_customer_reply",
} as const;
export type SupportAlertEvent = keyof typeof SUPPORT_ALERT_KINDS;

/** Teto de `paginationOpts.numItems` nas listas de chamados (cliente e suporte). */
export const SUPPORT_PAGE_MAX = 50;

/** Anexo salvo e nunca usado numa mensagem é apagado depois disto (faxina por cron). */
export const SUPPORT_ORPHAN_ATTACHMENT_MS = 24 * 60 * 60 * 1000;
/** Linhas pendentes examinadas por execução da faxina (reagenda se houver mais). */
export const SUPPORT_ORPHAN_SWEEP_BATCH = 100;

/** Chave de agrupamento do aviso `support_reply` do cliente (uma não lida por chamado). */
export function supportReplyCoalesceKey(ticketId: string): string {
  return `support_reply:${ticketId}`;
}

/** Contagens do inbox são lidas com teto (índice + take); acima disso o painel mostra "N+". */
export const SUPPORT_COUNT_CAP = 200;
