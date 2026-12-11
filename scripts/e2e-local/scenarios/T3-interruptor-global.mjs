import { localAt } from "../lib.mjs";
import { openAs, shot, detailUrl, seeText, closeUi } from "../ui.mjs";

// T3. Interruptor unico de emergencia AGENDA_CUSTOMER_MESSAGES_DISABLED=true (env do backend local): nenhuma mensagem
//     automatica da agenda ao cliente (aviso, lembrete, "Presenca confirmada"); a linha fecha `globally_disabled` com rotulo
//     legivel; religar NAO dispara o que ficou para tras, e o que vem DEPOIS volta a sair (controle).
export default {
  id: "T3",
  title: "Interruptor global de mensagens: aviso/lembrete/'Presenca confirmada' suspensos, rotulo legivel (tela), religar nao dispara o atrasado",
  async run(t) {
    const w = t.world();
    const org = w.organizationId;
    t.enableNotices(w);
    t.call("schedulingConfig:updateSettings", { organizationId: org, patch: { reminders: { enabled: true, dayBefore: true, dayBeforeAtMin: 1080, hoursBefore: 2 } }, remindersAck: true }, { as: w.admin });
    t.call("opsSchedPresenceConfirm:internalSetPresenceConfirmEnabled", { organizationId: org, enabled: true, operator: "e2e-local", dryRun: false });
    const edit = { as: w.edit };
    const book = (who, day, hour = 10) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: localAt(day, hour), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [day % 2 ? w.roomA : w.roomB] }, edit).appointmentIds[0];
    const resched = (id, day, hour) => t.call("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: id, startTime: localAt(day, hour) }, edit).appointmentId;
    const seedAppt = (who, startTime) =>
      t.call("e2eLocalWorld:seedAppointment", { organizationId: org, serviceId: w.serviceId, resourceId: w.roomA, contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, status: "scheduled", startTime });
    const settleNotices = (n) => t.waitFor(() => { const c = t.comms(w); return c.notices.length >= n && c.notices.every((x) => x.status !== "pending") ? c : null; }, { timeoutMs: 60_000, everyMs: 2000, what: "avisos fecharem" });
    const pass = (now) => {
      t.call("schedulingReminders:internalRemindersOrg", { organizationId: org, now });
      t.waitFor(() => t.pendingScheduled("schedulingReminders") === 0, { what: "passada de lembretes", timeoutMs: 40_000, everyMs: 800 });
    };
    const presence = (who, apptId) => {
      t.call("e2eLocalWorld:seedPresencePrompt", { organizationId: org, conversationId: who.conversationId, appointmentId: apptId });
      t.call("e2eLocalChat:clientSays", { organizationId: org, conversationId: who.conversationId, text: "sim" });
      const snap = t.call("e2eLocalWorld:convSnapshot", { conversationId: who.conversationId });
      return t.call("schedulingReminders:internalConfirmPresenceAttempt", { organizationId: org, messageId: snap.lastInboundMessageId });
    };
    const statusOf = (id) => t.call("e2eLocalSeed:rawAppointment", { id }).status;
    const sim = (h, m = 0) => localAt(5, h, m);

    // === Interruptor LIGADO ===
    t.setEnv("AGENDA_CUSTOMER_MESSAGES_DISABLED", "true");
    const a = book(w.ana, 2);
    const a2 = resched(a, 2, 14); // aviso de remarcacao (o agendamento novo e o que carrega o aviso)
    const c1 = settleNotices(1);
    t.eq(c1.notices.map((n) => [n.status, n.reason]), [["skipped", "globally_disabled"]], "aviso: linha fechada como skipped/globally_disabled");
    const r1 = seedAppt(w.ana, localAt(6, 10));
    pass(sim(18, 5)); // vespera 18:00 do dia anterior
    const c2 = t.comms(w);
    t.expect(c2.reminders.some((r) => r.reason === "globally_disabled"), `lembrete: linha globally_disabled (${JSON.stringify(c2.reminders.map((r) => [r.status, r.reason]))})`);
    const p1 = seedAppt(w.ana, localAt(4, 10));
    t.eq(presence(w.ana, p1), "confirmed_no_reply", "presenca: confirma (ato do cliente) mas a resposta automatica nao sai");
    t.eq(statusOf(p1), "confirmed", "o horario ficou confirmado");
    t.sleep(12_000);
    t.eq(t.comms(w).messages.filter((m) => m.event !== "reminder_hours_before").length, 0, "interruptor ligado: nenhuma mensagem de aviso/lembrete/presenca");
    // rotulo legivel na API e na tela
    const lbl = t.call("schedulingCustomerNotices:listForAppointment", { organizationId: org, appointmentId: a2 }, { as: w.admin }).find((n) => n.status === "skipped")?.reasonLabel ?? "";
    t.expect(/suspensas temporariamente/.test(lbl), `rotulo legivel na API (${lbl})`);
    const { page, errors } = await openAs(w.admin);
    try {
      await page.goto(detailUrl(a2, localAt(2, 14)));
      await seeText(page, /Cliente não avisado/);
      await seeText(page, /suspensas temporariamente/);
      t.note(`print: ${await shot(page, "T3-1-aviso-suspenso-rotulo")}`);
      t.eq(errors, [], "sem erro no console da tela");
    } finally {
      await closeUi();
    }

    // === Religar: nada do atrasado dispara ===
    t.setEnv("AGENDA_CUSTOMER_MESSAGES_DISABLED", null);
    t.sleep(2000);
    pass(sim(18, 10));
    t.sleep(14_000);
    const before = t.comms(w);
    t.note(`apos religar: mensagens=${JSON.stringify(before.messages.map((m) => [m.event, m.appointmentId === r1 ? "r1" : m.appointmentId === a2 ? "a2" : m.appointmentId === p1 ? "p1" : "?", m.content.slice(0, 60)]))} lembretes=${JSON.stringify(before.reminders.map((r) => [r.kind, r.status, r.reason, r.appointmentId === r1 ? "r1" : "?"]))}`);
    t.eq(before.messages.filter((m) => !/Para confirmar presença/.test(m.content)).filter((m) => m.appointmentId === a || m.appointmentId === a2 || m.appointmentId === r1 || m.appointmentId === p1).length, 0, "religar: nenhuma mensagem do que ficou para tras (aviso, lembrete, presenca)");

    // === Controle: o que vem DEPOIS de religar volta a sair ===
    const p2 = seedAppt(w.bia, localAt(4, 11));
    t.eq(presence(w.bia, p2), "confirmed", "controle: presenca depois de religar confirma e responde");
    t.waitFor(() => t.comms(w).messages.some((m) => m.event === "presence_confirmed" && m.conversationId === w.bia.conversationId), { what: "'Presenca confirmada'", timeoutMs: 30_000 });
    const b = book(w.bia, 3);
    const b2 = resched(b, 3, 14);
    const cb = settleNotices(2);
    t.expect(cb.notices.some((n) => n.appointmentId === b2 && n.status === "sent"), `controle: aviso novo depois de religar sai (${JSON.stringify(cb.notices.map((n) => [n.status, n.reason]))})`);
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
