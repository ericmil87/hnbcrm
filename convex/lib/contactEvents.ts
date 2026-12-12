/**
 * Porta de criação de contato + eventos de contato (frente M).
 *
 * `insertContact` é o ÚNICO `ctx.db.insert("contacts", …)` fora das cargas em lote (importações, seeds, demo): grava e
 * emite `contact.created` pela porta de eventos. Guard `contactEventsPort.test.ts` falha num insert fora daqui.
 * Payloads só com ids (nunca telefone/e-mail): quem recebe busca o contato pela API com a permissão da chave.
 */
import type { WithoutSystemFields } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { scheduleWebhookEvent } from "./webhookDispatch";

/** De onde veio o contato: tela, REST/MCP, mensagem recebida (WhatsApp), Copiloto, identidade do Instagram/Messenger. */
export type ContactCreatedSource = "app" | "api" | "inbound" | "copilot" | "meta";

/**
 * `opts.emit: false` só para o registro da org INTERNA do HNBCRM (`lib/hnbcrmLeads.ts`: titular de cadastro novo ou
 * pedido de consultoria), que por contrato não dispara webhook nem boas-vindas.
 */
export async function insertContact(
  ctx: MutationCtx,
  doc: WithoutSystemFields<Doc<"contacts">>,
  source: ContactCreatedSource,
  opts: { emit?: boolean } = {}
): Promise<Id<"contacts">> {
  const contactId = await ctx.db.insert("contacts", doc);
  if (opts.emit === false) return contactId;
  await scheduleWebhookEvent(ctx, {
    organizationId: doc.organizationId,
    event: "contact.created",
    payload: { contactId, source },
  });
  return contactId;
}

/**
 * Edição de campos do contato por pessoa ou API (tela, REST/MCP, `POST /contacts/enrich`): só os NOMES dos campos que
 * mudaram (o valor pode ser telefone/e-mail). `changes`/`previous` vão presentes e VAZIOS: o corpo antigo (só troca de
 * tipo) sempre os tinha, e quem lê `data.changes.x` não pode quebrar. Sincronização de avatar, checagem de WhatsApp e
 * outros carimbos automáticos NÃO chamam isto.
 */
export async function emitContactFieldsUpdated(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    contactId: Id<"contacts">;
    changedFields: readonly string[];
    source: "app" | "api" | "enrichment";
  }
): Promise<void> {
  if (args.changedFields.length === 0) return;
  await scheduleWebhookEvent(ctx, {
    organizationId: args.organizationId,
    event: "contact.updated",
    payload: {
      contactId: args.contactId,
      changedFields: [...args.changedFields].sort(),
      changes: {},
      previous: {},
      source: args.source,
    },
  });
}

export async function emitContactDeleted(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; contactId: Id<"contacts">; source: "app" | "lead_cascade" }
): Promise<void> {
  await scheduleWebhookEvent(ctx, {
    organizationId: args.organizationId,
    event: "contact.deleted",
    payload: { contactId: args.contactId, source: args.source },
  });
}
