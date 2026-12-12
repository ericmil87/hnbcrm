/**
 * `GET /api/v1/conversations` como FILA (frente N, P1-6): cursor por última mensagem e a projeção enxuta
 * `view=compact`. Puro, sem ctx. O formato `full` (padrão da rota) é a linha de sempre
 * (`conversations.internalGetConversations`), com lead, contato e responsável inteiros.
 */
import { isAiPaused } from "./conversationAiMode";

/** Teto da prévia da última mensagem na projeção enxuta. */
export const COMPACT_PREVIEW_MAX_CHARS = 140;

/** Cursor da fila: `lm|<lastMessageAt>|<_creationTime>|<_id>` (ordem por última mensagem, desc). */
export type QueueCursor = { lastMessageAt: number; creationTime: number; id: string };

export function buildQueueCursor(doc: { lastMessageAt?: number; _creationTime: number; _id: string }): string {
  return `lm|${doc.lastMessageAt ?? 0}|${doc._creationTime}|${doc._id}`;
}

/** `null` = sem cursor; `"invalid"` = fora do formato (a rota responde 400, nunca recomeça da 1ª página). */
export function parseQueueCursor(raw: string | undefined): QueueCursor | null | "invalid" {
  if (!raw) return null;
  const parts = raw.split("|");
  if (parts.length !== 4 || parts[0] !== "lm" || !parts[3]) return "invalid";
  const lastMessageAt = Number(parts[1]);
  const creationTime = Number(parts[2]);
  if (!Number.isFinite(lastMessageAt) || !Number.isFinite(creationTime)) return "invalid";
  return { lastMessageAt, creationTime, id: parts[3] };
}

/** A conversa vem DEPOIS do cursor na ordem (lastMessageAt desc, _creationTime desc)? */
export function isAfterQueueCursor(
  doc: { lastMessageAt?: number; _creationTime: number },
  cursor: QueueCursor | null
): boolean {
  if (!cursor) return true;
  const at = doc.lastMessageAt ?? 0;
  if (at !== cursor.lastMessageAt) return at < cursor.lastMessageAt;
  return doc._creationTime < cursor.creationTime;
}

function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

function personName(contact: Record<string, unknown> | null | undefined): string | null {
  if (!contact) return null;
  const name = [contact.firstName, contact.lastName].filter((x) => typeof x === "string" && x.trim()).join(" ").trim();
  return name || null;
}

/**
 * Linha enxuta da lista (`view=compact`): o que um agente precisa para decidir "o que responder agora",
 * sem lead, contato e responsável inteiros (o E2E mediu 3–4 KB por conversa no formato `full`).
 */
export function compactConversationRow(row: Record<string, any>) {
  const lead = (row.lead ?? null) as Record<string, any> | null;
  const contact = (row.contact ?? null) as Record<string, any> | null;
  const preview = typeof row.lastMessagePreview === "string" ? row.lastMessagePreview : "";
  return {
    _id: row._id,
    kind: row.kind ?? "direct",
    channel: row.channel,
    channelConfigId: row.channelConfigId ?? null,
    status: row.status,
    archived: row.archivedAt !== undefined && row.archivedAt !== null,
    leadId: row.leadId ?? null,
    leadTitle: lead?.title ?? null,
    contactId: contact?._id ?? lead?.contactId ?? null,
    contactName: personName(contact) ?? row.groupChat?.subject ?? row.groupSubject ?? null,
    contactRelation: row.contactRelation ?? null,
    // Responsável da CONVERSA (fila do inbox) e dono do LEAD (quem atende; a IA nativa só responde lead
    // sem dono ou atribuído a ela).
    assignedTo: row.assignedTo ?? null,
    leadAssignedTo: lead?.assignedTo ?? null,
    unreadCount: row.unreadCount ?? 0,
    lastMessageAt: row.lastMessageAt ?? null,
    lastInboundAt: row.lastInboundAt ?? null,
    lastMessageDirection: row.lastMessageDirection ?? null,
    lastMessagePreview: preview ? cut(preview, COMPACT_PREVIEW_MAX_CHARS) : null,
    aiPaused: isAiPaused(row.aiPausedUntil),
    botSuspected: !!row.botSuspicion && row.botSuspicion.clearedAt === undefined,
    serviceWindowExpiresAt: row.serviceWindowExpiresAt ?? null,
  };
}

export type CompactConversationRow = ReturnType<typeof compactConversationRow>;
