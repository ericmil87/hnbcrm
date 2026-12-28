/**
 * Cliente da casa (`contacts.houseClient`): já foi atendido antes, não paga sinal (Agenda, `schedSettings.deposit`). Porta ÚNICA da marca:
 * a equipe pela ficha do contato (`contacts.setHouseClient`, `staff`) e a IA quando a organização aceita a palavra do cliente
 * (`deposit.trustClientWord`, `ai`). Quem lê "é da casa?" usa `isHouseClient` (`schedBookingOps`: a marca OU um atendimento concluído).
 */
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { scheduleWebhookEvent } from "./webhookDispatch";

/** Liga ou desliga a marca. Já está como pedido = nada muda (e a origem de quem marcou primeiro fica). */
export async function setHouseClientCore(
  ctx: MutationCtx,
  args: { contact: Doc<"contacts">; house: boolean; source: "ai" | "staff"; actor: Doc<"teamMembers">; now: number }
): Promise<boolean> {
  const { contact, house, actor, now } = args;
  if ((contact.houseClient !== undefined) === house) return false;
  if (house && args.source === "ai" && contact.houseClientDeniedAt !== undefined) return false;
  await ctx.db.patch(contact._id, { houseClient: house ? { source: args.source, by: actor._id, at: now } : undefined, houseClientDeniedAt: house ? undefined : now, updatedAt: now });
  await ctx.db.insert("auditLogs", {
    organizationId: contact.organizationId,
    entityType: "contact",
    entityId: contact._id,
    action: "update",
    actorId: actor._id,
    actorType: actor.type === "ai" ? "ai" : "human",
    changes: { before: { houseClient: !house }, after: { houseClient: house } },
    metadata: { houseClientSource: args.source },
    description: house
      ? args.source === "ai"
        ? "Marcou o contato como cliente da casa (o cliente disse que já foi atendido)"
        : "Marcou o contato como cliente da casa"
      : "Tirou a marca de cliente da casa",
    severity: "low",
    createdAt: now,
  });
  await scheduleWebhookEvent(ctx, { organizationId: contact.organizationId, event: "contact.updated", payload: { contactId: contact._id, changes: { houseClient: house } } });
  return true;
}
