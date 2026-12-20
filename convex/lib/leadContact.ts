/**
 * Carimbos de contato do lead (PR-B, 12/2026) — porta única.
 *
 * `leads.lastActivityAt` tem dezenas de escritores (classificação da IA, mudança de etapa, etiqueta, repasse…)
 * e não serve como "último contato". Estes cinco campos servem, e só esta porta os grava
 * (guard `leadContactPort.test.ts`):
 *  - `lastCustomerMessageAt`: última mensagem do cliente;
 *  - `lastHumanMessageAt`: última mensagem de uma pessoa da equipe (app, API como pessoa, celular);
 *  - `lastAiMessageAt`: última mensagem escrita pela IA e enviada (resposta automática, rascunho aprovado,
 *    follow-up, agente pela API). Rascunho da IA aprovado por pessoa conta aqui: o texto é da IA;
 *  - `lastTeamContactAt`: max(humano, IA). Existe porque o índice do alerta precisa de UM campo;
 *  - `lastAutomatedMessageAt`: campanha, boas-vindas automática, lembrete/aviso da agenda, resposta automática
 *    do aparelho e eco de outro app. Só dado: nunca entra em conta de "contato".
 *
 * Regras: cada carimbo só cresce (`Math.max`; histórico do celular chega com data antiga); `lastTeamContactAt` é
 * recalculado junto; `lastActivityAt` e `updatedAt` nunca são tocados aqui (cada escritor segue cuidando dos seus);
 * nada a crescer = nada escrito (escrita à toa no lead vira conflito de concorrência no caminho quente).
 *
 * Duas formas de uso, mesmo resultado:
 *  - `leadContactPatch(lead, stamp)` (pura): o chamador que JÁ faz patch no lead espalha o retorno no MESMO patch
 *    (`...leadContactPatch(lead, …)`), sem escrita nem leitura a mais;
 *  - `stampLeadContact(ctx, leadOrId, stamp)`: grava sozinha (lê o lead se vier só o id).
 *
 * Quem decide "conta como quê" é o ESCRITOR (ele sabe se o ator é agente, se o texto veio da IA). Para o passado,
 * sem esse contexto, `classifyMessageContact` decide pelo que ficou gravado na mensagem (backfill
 * `opsLeadContact.ts`). Espelho do front: `src/lib/leadContact.ts` (paridade em `src/lib/leadContact.test.ts`).
 */
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

export type LeadContactBy = "customer" | "human" | "ai" | "automated";

/** Argumento `contact` de `applyOutboundMessageSideEffects`: o tipo da saída, ou `none` (nada a carimbar). */
export type OutboundContact = "human" | "ai" | "automated" | "none";

export type LeadContactStamp = { by: LeadContactBy; at: number };

export type LeadContactFields = {
  lastCustomerMessageAt?: number;
  lastHumanMessageAt?: number;
  lastAiMessageAt?: number;
  lastTeamContactAt?: number;
  lastAutomatedMessageAt?: number;
};

const FIELD_BY: Record<LeadContactBy, keyof LeadContactFields> = {
  customer: "lastCustomerMessageAt",
  human: "lastHumanMessageAt",
  ai: "lastAiMessageAt",
  automated: "lastAutomatedMessageAt",
};

/** Os cinco campos (o guard e o backfill usam a mesma lista). */
export const LEAD_CONTACT_FIELDS = [
  "lastCustomerMessageAt",
  "lastHumanMessageAt",
  "lastAiMessageAt",
  "lastTeamContactAt",
  "lastAutomatedMessageAt",
] as const satisfies ReadonlyArray<keyof LeadContactFields>;

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function validAt(at: number): boolean {
  return Number.isFinite(at) && at > 0;
}

/**
 * Patch dos carimbos (pura). Devolve só os campos que CRESCEM (objeto vazio = nada a gravar), para ser
 * espalhado no patch que o chamador já faz no lead. Data inválida (NaN, ≤ 0) é ignorada.
 */
export function leadContactPatch(
  lead: LeadContactFields,
  stamps: LeadContactStamp | ReadonlyArray<LeadContactStamp>
): Partial<LeadContactFields> {
  const list: ReadonlyArray<LeadContactStamp> = "by" in stamps ? [stamps as LeadContactStamp] : (stamps as ReadonlyArray<LeadContactStamp>);
  const next: LeadContactFields = {
    lastCustomerMessageAt: lead.lastCustomerMessageAt,
    lastHumanMessageAt: lead.lastHumanMessageAt,
    lastAiMessageAt: lead.lastAiMessageAt,
    lastAutomatedMessageAt: lead.lastAutomatedMessageAt,
  };
  for (const s of list) {
    const field = FIELD_BY[s.by];
    if (field === undefined || !validAt(s.at)) continue; // tipo desconhecido (chamador sem tipagem): nada
    next[field] = maxDefined(next[field], s.at);
  }
  // max(humano, IA); o valor gravado também entra, para nunca andar para trás.
  next.lastTeamContactAt = maxDefined(maxDefined(next.lastHumanMessageAt, next.lastAiMessageAt), lead.lastTeamContactAt);

  const patch: Partial<LeadContactFields> = {};
  for (const field of LEAD_CONTACT_FIELDS) {
    const value = next[field];
    if (value === undefined) continue;
    const stored = lead[field];
    if (stored === undefined || value > stored) patch[field] = value;
  }
  return patch;
}

/**
 * Grava os carimbos no lead (porta com ctx). Aceita o documento já lido (economiza a leitura) ou o id.
 * No-op quando o lead não existe ou nada cresce. Devolve se escreveu.
 */
export async function stampLeadContact(
  ctx: MutationCtx,
  leadOrId: Doc<"leads"> | Id<"leads"> | null | undefined,
  stamps: LeadContactStamp | ReadonlyArray<LeadContactStamp>
): Promise<boolean> {
  if (!leadOrId) return false;
  const lead = typeof leadOrId === "string" ? await ctx.db.get(leadOrId) : leadOrId;
  if (!lead) return false;
  const patch = leadContactPatch(lead, stamps);
  if (Object.keys(patch).length === 0) return false;
  await ctx.db.patch(lead._id, patch);
  return true;
}

/** `contact` da porta de saída → carimbo (ou null para `none`). */
export function outboundContactStamp(contact: OutboundContact, at: number): LeadContactStamp | null {
  return contact === "none" ? null : { by: contact, at };
}

/**
 * Último contato em QUALQUER direção (pura, sem ctx): max(cliente, equipe). Sem nenhum dos dois (lead sem
 * mensagem, ou antigo sem backfill), cai em `lastActivityAt ?? updatedAt`. Espelho: `src/lib/leadContact.ts`.
 */
export function lastContactAt(lead: {
  lastCustomerMessageAt?: number;
  lastTeamContactAt?: number;
  lastActivityAt?: number;
  updatedAt?: number;
}): number | undefined {
  const contact = maxDefined(lead.lastCustomerMessageAt, lead.lastTeamContactAt);
  if (contact !== undefined) return contact;
  return lead.lastActivityAt ?? lead.updatedAt;
}

// ── Classificação de mensagem gravada (backfill) ────────────────────────────

/** Fora de propósito (não é contato): nota interna, comando de teste, demonstração, inbound importado. */
export type ContactSkipReason = "internal" | "test_command" | "demo" | "imported_inbound";
/** Forma que a regra não reconhece (conta no relatório do dry run, nada é carimbado). */
export type ContactUnknownReason = "inbound_not_contact" | "outbound_contact_sender" | "human_without_sender" | "unknown_direction";

export type MessageContactClass =
  | { by: LeadContactBy }
  | { by: null; skip: ContactSkipReason }
  | { by: null; unknown: ContactUnknownReason };

type ClassifiableMessage = {
  direction: string;
  senderType: string;
  senderId?: unknown;
  isInternal?: boolean;
  metadata?: Record<string, unknown>;
};

/**
 * "Conta como quê" de uma mensagem GRAVADA (pura). Mesma tabela dos escritores ao vivo, com um limite: a mensagem
 * não guarda se a chave de API agia como agente (`actsAs`), então envio pela API de um membro HUMANO com chave de
 * agente vira `human` aqui (ao vivo vira `ai`); os dois alimentam `lastTeamContactAt`, o alerta não muda.
 *
 * Inbound importado do histórico do aparelho (`metadata.importedFromHistory`) é PULADO: o ingest grava
 * `createdAt` = hora da importação, não a da mensagem, e um "cliente escreveu agora" falso esconderia o lead do
 * alerta. Saída importada pelo aparelho fica: ela traz a data original (`sentAt`).
 */
export function classifyMessageContact(m: ClassifiableMessage): MessageContactClass {
  const meta = m.metadata ?? {};
  if (m.isInternal === true || m.direction === "internal") return { by: null, skip: "internal" };
  if (meta.testCommand === true) return { by: null, skip: "test_command" };
  if (meta.demo === true) return { by: null, skip: "demo" };

  if (m.direction === "inbound") {
    if (m.senderType !== "contact") return { by: null, unknown: "inbound_not_contact" };
    if (meta.importedFromHistory === true) return { by: null, skip: "imported_inbound" };
    return { by: "customer" };
  }
  if (m.direction !== "outbound") return { by: null, unknown: "unknown_direction" };

  // Automação da empresa (marcas gravadas pelo próprio escritor).
  if (meta.campaign !== undefined || meta.inboundWelcome !== undefined || meta.schedNotice !== undefined) {
    return { by: "automated" };
  }
  if (meta.via === "device") {
    // Saudação/ausência do WhatsApp Business e eco de outro app (ManyChat, automação do Business Suite).
    if (meta.autoReply === true) return { by: "automated" };
    if (meta.viaApp === "other" || meta.viaApp === "page_inbox") return { by: "automated" };
    return { by: "human" };
  }
  // Resposta ao cliente escrita pelo Copiloto e confirmada por uma pessoa: o texto é da IA (mesma regra do rascunho aprovado).
  if (meta.via === "copilot") return { by: "ai" };
  if (m.senderType === "ai") return { by: "ai" }; // inclui rascunho aprovado (`aiDraft.approvedBy`) e follow-up
  if (m.senderType === "human") {
    return m.senderId ? { by: "human" } : { by: null, unknown: "human_without_sender" };
  }
  return { by: null, unknown: "outbound_contact_sender" };
}
