/**
 * Semente da matriz da Carteira por responsável (`memberScopeMatrix*.test.ts`). Só teste.
 *
 * Uma org com o módulo ligado (ou não, `moduleOn:false`), membros `admin`, `manager`, `A`, `B`,
 * `C` (agent sem número), `B2` (agent dono de chB com permissões explícitas altas: alcança as
 * portas que pedem settings:manage/leads:full e continua RESTRITO), `ai`; uma segunda org com um
 * membro (controle). Números chA [A], chB [B, B2], chNone (sem responsável). Por número: contato,
 * lead, conversa direta com duas mensagens (a segunda com anexo `files`), não lidas, presença.
 * Extras: conversa em chB atribuída a A (regra 2), conversa em chB cujo lead é de A (regra 3),
 * conversa sem número (legado), sala de grupo em chA.
 *
 * Textos de fixture são marcadores óbvios (`SEGREDO-DO-A`), procurados no JSON do resultado.
 */
import type { TestConvex } from "convex-test";
import type { Id } from "../_generated/dataModel";
import type schema from "../schema";
import { withMessageSearch } from "./messageSearch";
import { buildSearchText } from "./searchText";
import { insertFileRow } from "./storageUsage";
import { unreadFields } from "./unreadFields";

export type T = TestConvex<typeof schema>;
export type Who = { userId: Id<"users">; memberId: Id<"teamMembers"> };

export const MARK = {
  A: { contact: "Contatosegredoa", lead: "LEAD-SEGREDO-DO-A", text: "SEGREDO-DO-A orcamento", phone: "5511988880001", group: "MEMBRO-SEGREDO-DO-A" },
  B: { contact: "Contatosegredob", lead: "LEAD-SEGREDO-DO-B", text: "SEGREDO-DO-B orcamento", phone: "5511988880002" },
  N: { contact: "Contatosemdono", lead: "LEAD-SEM-DONO", text: "SEGREDO-SEM-DONO orcamento", phone: "5511988880003" },
  ASSIGNED: { contact: "Contatoatribuido", lead: "LEAD-ATRIBUIDO-A", text: "SEGREDO-ATRIBUIDA orcamento", phone: "5511988880004" },
  LEADA: { contact: "Contatoleaddoa", lead: "LEAD-DO-A-EM-B", text: "SEGREDO-LEAD-A orcamento", phone: "5511988880005" },
  LEGACY: { contact: "Contatolegado", lead: "LEAD-LEGADO", text: "SEGREDO-LEGADO orcamento", phone: "5511988880006" },
} as const;

const HIGH_PERMS = {
  leads: "full", contacts: "full", inbox: "reply", tasks: "edit_own", reports: "view",
  team: "none", settings: "manage", auditLogs: "none", apiKeys: "none", campaigns: "view", agenda: "edit",
} as const;

export async function seedMatrix(t: T, opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Carteira Matriz",
      slug: `org-matriz-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { memberScope: moduleOn, departments: true, scheduling: true },
      },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (
      name: string,
      role: "admin" | "manager" | "agent",
      extra: { type?: "human" | "ai"; perms?: boolean; org?: Id<"organizations"> } = {}
    ): Promise<Who> => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId: extra.org ?? organizationId,
        userId,
        name,
        role,
        type: extra.type ?? "human",
        status: "active",
        ...(extra.perms ? { permissions: HIGH_PERMS } : {}),
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const A = await mk("AgenteA", "agent");
    const B = await mk("AgenteB", "agent");
    const C = await mk("AgenteC", "agent");
    const B2 = await mk("AgenteB2", "agent", { perms: true });
    const ai = await mk("IA", "agent", { type: "ai" });

    const otherOrgId = await ctx.db.insert("organizations", {
      name: "Outra Org",
      slug: `outra-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: true } },
      createdAt: now,
      updatedAt: now,
    });
    const outsider = await mk("DeFora", "admin", { org: otherOrgId });

    const channel = async (displayName: string, phone: string, owners?: Id<"teamMembers">[]) =>
      await ctx.db.insert("channelConfigs", {
        organizationId,
        channel: "whatsapp",
        provider: "bridge",
        displayName,
        bridgePhone: phone,
        status: "active",
        ...(owners ? { ownerMemberIds: owners } : {}),
        createdAt: now,
        updatedAt: now,
      });
    const chA = await channel("Numero A", "5511900000001", [A.memberId]);
    const chB = await channel("Numero B", "5511900000002", [B.memberId, B2.memberId]);
    const chNone = await channel("Numero Sem Dono", "5511900000003");

    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false,
      createdAt: now, updatedAt: now,
    });
    const departmentId = await ctx.db.insert("departments", {
      organizationId, name: "Vendas", color: "#10b981", memberIds: [], order: 0, createdAt: now, updatedAt: now,
    });
    const labelId = await ctx.db.insert("conversationLabels", { organizationId, name: "Quente", color: "#ef4444", createdAt: now });

    let tick = 0;
    const thread = async (
      m: { contact: string; lead: string; text: string; phone: string },
      o: { channelConfigId?: Id<"channelConfigs">; assignedTo?: Id<"teamMembers">; leadAssignedTo?: Id<"teamMembers"> }
    ) => {
      const at = now - 60_000 + ++tick * 1000;
      const contactFields = { firstName: m.contact, phone: m.phone };
      const contactId = await ctx.db.insert("contacts", {
        organizationId, ...contactFields, searchText: buildSearchText(contactFields), tags: [], createdAt: now, updatedAt: now,
      });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: m.lead, contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium",
        temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now,
        ...(o.leadAssignedTo ? { assignedTo: o.leadAssignedTo } : {}),
        createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 2,
        ...(o.channelConfigId ? { channelConfigId: o.channelConfigId } : {}),
        ...(o.assignedTo ? { assignedTo: o.assignedTo } : {}),
        departmentId,
        lastMessageAt: at, lastInboundAt: at, ...unreadFields(3),
        lastMessagePreview: m.text,
        createdAt: now, updatedAt: now,
      });
      const messageId = await ctx.db.insert("messages", withMessageSearch({
        organizationId, conversationId, leadId, direction: "inbound", senderType: "contact",
        content: m.text, contentType: "text", isInternal: false, createdAt: at - 500,
      }));
      const storageId = await ctx.storage.store(new Blob(["fake-image-bytes"], { type: "image/jpeg" }));
      const imageMessageId = await ctx.db.insert("messages", withMessageSearch({
        organizationId, conversationId, leadId, direction: "inbound", senderType: "contact",
        content: `${m.text} foto`, contentType: "image", isInternal: false, createdAt: at,
      }));
      const fileId = await insertFileRow(ctx, {
        organizationId, storageId, name: "foto.jpg", mimeType: "image/jpeg", size: 16,
        fileType: "message_attachment", messageId: imageMessageId, createdAt: now,
      });
      await ctx.db.patch(imageMessageId, { attachments: [fileId] });
      await ctx.db.insert("conversationRuntime", {
        organizationId, conversationId, contactPresence: { state: "composing", at: now }, updatedAt: now,
      });
      return { contactId, leadId, conversationId, messageId, imageMessageId, fileId, storageId };
    };

    const tA = await thread(MARK.A, { channelConfigId: chA });
    const tB = await thread(MARK.B, { channelConfigId: chB });
    const tN = await thread(MARK.N, { channelConfigId: chNone });
    const tAssigned = await thread(MARK.ASSIGNED, { channelConfigId: chB, assignedTo: A.memberId });
    const tLeadA = await thread(MARK.LEADA, { channelConfigId: chB, leadAssignedTo: A.memberId });
    const tLegacy = await thread(MARK.LEGACY, {});

    // Rascunho da IA pendente na conversa de A (alvo de acceptAiDraft/discardAiDraft).
    const draftA = await ctx.db.insert("messages", withMessageSearch({
      organizationId, conversationId: tA.conversationId, leadId: tA.leadId, direction: "internal", senderType: "ai",
      senderId: ai.memberId, content: "RASCUNHO-SEGREDO-DO-A", contentType: "text", isInternal: true,
      metadata: { aiDraft: { status: "pending" } }, createdAt: now - 100,
    }));

    // Sala de grupo em chA.
    const groupConversationId = await ctx.db.insert("conversations", {
      organizationId, kind: "group", channel: "whatsapp", channelConfigId: chA, externalChatId: "120363000000000001@g.us",
      status: "active", messageCount: 1, lastMessageAt: now - 30_000, lastMessagePreview: "SEGREDO-GRUPO-DO-A",
      createdAt: now, updatedAt: now,
    });
    const groupChatId = await ctx.db.insert("groupChats", {
      organizationId, channelConfigId: chA, conversationId: groupConversationId, jid: "120363000000000001@g.us",
      subject: "GRUPO-SEGREDO-DO-A", monitored: true, monitoredSince: now,
      participants: [{ phone: "5511977770001", name: MARK.A.group, isAdmin: false, isSuperAdmin: false, contactId: tA.contactId }],
      participantsCount: 1, createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(groupConversationId, { groupChatId });
    const groupMessageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId, conversationId: groupConversationId, direction: "inbound", senderType: "contact",
      senderName: MARK.A.group, content: "SEGREDO-GRUPO-DO-A orcamento", contentType: "text", isInternal: false,
      createdAt: now - 30_000,
    }));

    // Tarefa + follow-up da IA na conversa de A; mensagem agendada; sugestão de horário.
    const taskA = await ctx.db.insert("tasks", {
      organizationId, title: "Retornar ao cliente A", type: "task", status: "pending", priority: "medium",
      leadId: tA.leadId, createdBy: admin.memberId, dueDate: now + 3_600_000, createdAt: now, updatedAt: now,
    });
    const followUpA = await ctx.db.insert("aiFollowUps", {
      organizationId, taskId: taskA, conversationId: tA.conversationId, leadId: tA.leadId, agentMemberId: ai.memberId,
      status: "scheduled", dueAt: now + 3_600_000, chainIndex: 0, deferrals: 0, note: "NOTA-SEGREDO-DO-A",
      createdAt: now, updatedAt: now,
    } as never);
    const scheduledA = await ctx.db.insert("scheduledMessages", {
      organizationId, conversationId: tA.conversationId, content: "AGENDADA-SEGREDO-DO-A", scheduledAt: now + 3_600_000,
      status: "pending", createdBy: A.memberId, createdAt: now,
    });
    const interpretationA = await ctx.db.insert("schedInterpretations", {
      organizationId, conversationId: tA.conversationId, messageId: tA.messageId, act: "propos", parsed: {},
      checks: { parser: true }, decision: "proposed", status: "open", createdAt: now,
    });
    return {
      organizationId, otherOrgId, admin, manager, A, B, C, B2, ai, outsider,
      chA, chB, chNone, boardId, stageId, departmentId, labelId,
      tA, tB, tN, tAssigned, tLeadA, tLegacy, draftA,
      groupChatId, groupConversationId, groupMessageId,
      taskA, followUpA, scheduledA, interpretationA,
    };
  });
}
export type Seed = Awaited<ReturnType<typeof seedMatrix>>;

export const asMember = (t: T, m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

/** Cancela jobs pendentes (padrão de `bridgeSessionEvents.test.ts`) para nada rodar depois do teste. */
export async function cancelPendingJobs(t: T) {
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const j of jobs) if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
  });
  await t.finishInProgressScheduledFunctions();
}

/** Retrato do que uma mutation recusada não pode ter mudado. */
export async function snapshot(t: T, conversationIds: Id<"conversations">[]) {
  return await t.run(async (ctx) => {
    const conversations = await Promise.all(conversationIds.map((id) => ctx.db.get(id)));
    const messages = (await ctx.db.query("messages").collect()).length;
    const activities = (await ctx.db.query("activities").collect()).length;
    const audits = (await ctx.db.query("auditLogs").collect()).length;
    const scheduled = (await ctx.db.system.query("_scheduled_functions").collect()).length;
    const runtime = (await ctx.db.query("conversationRuntime").collect()).map((r) => [r._id, r.updatedAt, r.contactPresence?.state]);
    return { conversations, messages, activities, audits, scheduled, runtime };
  });
}

/** O texto de recusa é "não encontrado" (nunca "permissão", que confirmaria a existência). */
export function expectNotFoundError(err: unknown) {
  const msg = err instanceof Error ? `${err.message} ${(err as { data?: unknown }).data ?? ""}` : String(err);
  if (/permiss/i.test(msg)) throw new Error(`recusa cita permissão: ${msg}`);
  if (!/n[aã]o encontrad|not found/i.test(msg)) throw new Error(`recusa não é "não encontrado": ${msg}`);
}

/** A passou do gate: ou deu certo, ou caiu num erro que NÃO é o "não encontrado" da carteira. */
export const GATE_TEXTS = ["Conversa não encontrada", "Mensagem não encontrada", "Grupo não encontrado", "Lead não encontrado"];
export async function passesGate<R>(p: Promise<R>): Promise<{ ok: true; value: R } | { ok: false; message: string }> {
  try {
    return { ok: true, value: await p };
  } catch (e) {
    const message = e instanceof Error ? `${e.message} ${(e as { data?: unknown }).data ?? ""}` : String(e);
    if (GATE_TEXTS.some((g) => message.includes(g))) throw new Error(`A foi barrado pelo gate: ${message}`);
    return { ok: false, message };
  }
}
