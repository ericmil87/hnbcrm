/**
 * Chamados de suporte (cliente): regras puras da tela. Rótulos, limites e validadores vêm de
 * `convex/lib/supportTickets` (fonte única); aqui só o que é do navegador: contexto técnico,
 * pré-validação de anexo, e-mail de reserva e caminhos.
 */
import {
  SUPPORT_ATTACHMENT_MAX_BYTES,
  SUPPORT_ATTACHMENT_MIME_TYPES,
  SUPPORT_CATEGORIES,
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_ERRORS,
  SUPPORT_LIMITS,
  bodyProblem,
  cleanBody,
  cleanSubject,
  sanitizeArea,
  subjectProblem,
  type SupportCategory,
  type SupportClientContext,
  type SupportStatus,
} from "../../convex/lib/supportTickets";
import { t } from "@lingui/core/macro";

export const SUPPORT_ROUTE = "/app/suporte";
export const SUPPORT_TICKET_PARAM = "ticket";

/** `/app/suporte` ou `/app/suporte?ticket=<id>` (o mesmo destino do sino e do e-mail). */
export function supportTicketPath(ticketId?: string | null): string {
  return ticketId ? `${SUPPORT_ROUTE}?${SUPPORT_TICKET_PARAM}=${encodeURIComponent(ticketId)}` : SUPPORT_ROUTE;
}

/** Id do Convex tem só letras minúsculas e dígitos; outra coisa na URL nem vai para a query. */
export function plausibleTicketId(raw: string | null | undefined): raw is string {
  return typeof raw === "string" && /^[a-z0-9]{20,40}$/.test(raw);
}

export const CATEGORY_OPTIONS = SUPPORT_CATEGORIES.map((value) => ({ value, label: SUPPORT_CATEGORY_LABELS[value] }));

// ── Formulário de abertura ──────────────────────────────────────────────────

export interface TicketDraft {
  subject: string;
  body: string;
  category: SupportCategory | "";
  blockingWork: boolean;
}

export const EMPTY_DRAFT: TicketDraft = { subject: "", body: "", category: "", blockingWork: false };

export type TicketDraftErrors = Partial<Record<"subject" | "body" | "category", string>>;

export function validateTicketDraft(draft: TicketDraft): TicketDraftErrors {
  const errors: TicketDraftErrors = {};
  const subject = subjectProblem(cleanSubject(draft.subject));
  if (subject) errors.subject = subject;
  const body = bodyProblem(cleanBody(draft.body));
  if (body) errors.body = body;
  if (!draft.category) errors.category = t`Escolha uma categoria.`;
  return errors;
}

/** O que sai do navegador no contexto: só campos curtos, nunca URL completa nem conteúdo de conversa. */
export function buildSupportContext(input: {
  pathname?: string;
  appVersion?: string;
  userAgent?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  theme?: string;
}): SupportClientContext {
  const ctx: SupportClientContext = {};
  const area = sanitizeArea(input.pathname);
  if (area) ctx.area = area;
  if (input.appVersion) ctx.appVersion = input.appVersion;
  if (input.userAgent) ctx.userAgent = input.userAgent;
  if (input.viewportWidth && input.viewportHeight) {
    ctx.viewport = `${Math.round(input.viewportWidth)}x${Math.round(input.viewportHeight)}`;
  }
  if (input.theme) ctx.theme = input.theme;
  return ctx;
}

export function buildCreateTicketArgs<OrgId extends string, FileId extends string>(
  organizationId: OrgId,
  draft: TicketDraft,
  fileIds: readonly FileId[],
  context: SupportClientContext,
) {
  return {
    organizationId,
    subject: cleanSubject(draft.subject),
    body: cleanBody(draft.body),
    category: draft.category as SupportCategory,
    blockingWork: draft.blockingWork,
    ...(fileIds.length > 0 ? { fileIds: [...fileIds] } : {}),
    context,
  };
}

// ── Anexos ──────────────────────────────────────────────────────────────────

export const ATTACHMENT_ACCEPT = SUPPORT_ATTACHMENT_MIME_TYPES.join(",");
export const MAX_ATTACHMENTS = SUPPORT_LIMITS.filesPerMessage;

export function formatBytes(bytes: number): string {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  if (bytes < 1024) return `${bytes} B`;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

/** Mensagem PT-BR do motivo de recusa, ou `null` se o arquivo pode subir. */
export function validateAttachment(file: { name: string; type: string; size: number }, currentCount: number): string | null {
  const name = file.name;
  if (currentCount >= MAX_ATTACHMENTS) return SUPPORT_ERRORS.tooManyFiles;
  if (!SUPPORT_ATTACHMENT_MIME_TYPES.includes(file.type)) return `${file.name}: ${SUPPORT_ERRORS.fileType}`;
  if (file.size <= 0) return t`${name} está vazio.`;
  if (file.size > SUPPORT_ATTACHMENT_MAX_BYTES) {
    const limit = formatBytes(SUPPORT_ATTACHMENT_MAX_BYTES);
    return t`${name} passa de ${limit}.`;
  }
  return null;
}

// ── Apresentação ────────────────────────────────────────────────────────────

export type StatusVariant = "info" | "warning" | "success" | "default";

export function statusVariant(status: SupportStatus): StatusVariant {
  switch (status) {
    case "open":
      return "info";
    case "waiting_customer":
      return "warning";
    case "resolved":
      return "success";
    default:
      return "default";
  }
}

/** "Marcar como resolvido" só enquanto o chamado está vivo. */
export function canMarkResolved(status: SupportStatus): boolean {
  return status !== "closed";
}

/** Só o autor zera o "não lido"; um admin que abre o chamado de outro não dispara a leitura. */
export function shouldMarkRead(ticket: { unreadByCustomer: number; isMine: boolean }): boolean {
  return ticket.isMine && ticket.unreadByCustomer > 0;
}

export function unreadBadgeText(count: number): string {
  return count > 9 ? "9+" : String(count);
}

export function unreadAriaLabel(count: number): string {
  return count === 1 ? t`${count} chamado com resposta` : t`${count} chamados com resposta`;
}

// ── E-mail de reserva (Ajuda) ───────────────────────────────────────────────

/** `VITE_SUPPORT_EMAIL` válido (um endereço simples, sem espaço nem vírgula) ou `null`. */
export function supportEmail(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  if (value.length > 120) return null;
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(value) ? value : null;
}
