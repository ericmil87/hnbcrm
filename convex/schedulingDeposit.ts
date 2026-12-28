/**
 * Agenda: disparos do prazo do sinal (`lib/schedDepositOps.ts`). Agendados pela porta na criação do pedido, pela entrada de mídia e, como
 * rede, pelo job horário. Sem `cronsDisabled`: não é varredura, é uma tarefa por pedido, e só existe com a opção ligada.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { depositDueCore, depositReceiptCore, depositRemindCore } from "./lib/schedDepositOps";

const appointment = { appointmentId: v.id("schedAppointments") };

export const internalDue = internalMutation({
  args: appointment,
  returns: v.union(v.literal("expired"), v.literal("receipt"), v.literal("noop")),
  handler: async (ctx, args) => depositDueCore(ctx, { ...args, now: Date.now() }),
});

export const internalRemind = internalMutation({
  args: appointment,
  returns: v.union(v.literal("queued"), v.literal("receipt"), v.literal("noop")),
  handler: async (ctx, args) => depositRemindCore(ctx, { ...args, now: Date.now() }),
});

export const internalReceipt = internalMutation({
  args: { ...appointment, messageId: v.id("messages") },
  returns: v.union(v.literal("arrived"), v.literal("late"), v.literal("noop")),
  handler: async (ctx, args) => depositReceiptCore(ctx, { ...args, now: Date.now() }),
});
