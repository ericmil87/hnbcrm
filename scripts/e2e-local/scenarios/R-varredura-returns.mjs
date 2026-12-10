import { localAt } from "../lib.mjs";

// R. Varredura de `returns` das queries publicas das tres areas (aviso ao cliente, lembrete, config com os campos novos) com
//    dados REAIS (avisos enviados e nao enviados, lembretes enviados e nao enviados), por 4 identidades + um estranho. O runtime
//    recusa campo a mais/de menos no retorno: qualquer ReturnsValidationError aparece como "ERRO DE RUNTIME" e reprova.
//    Tambem confere a carteira: o restrito nao ve aviso/lembrete de cliente de outra carteira e nao ve o motivo que expoe o contato.
export default {
  id: "R",
  title: "Varredura de returns (admin, gerente, restrito pela carteira, view_own, estranho) + carteira no historico de aviso/lembrete",
  async run(t) {
    const w = t.world();
    const outsider = t.world({ provider: "bridge" }); // outra org: identidade de estranho
    const org = w.organizationId;
    t.enableNotices(w);
    t.call("schedulingConfig:updateSettings", { organizationId: org, patch: { reminders: { enabled: true, dayBefore: true, dayBeforeAtMin: 1080, hoursBefore: 2 } }, remindersAck: true }, { as: w.admin });
    const book = (who, day, hour = 10) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: localAt(day, hour), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [day % 2 ? w.roomA : w.roomB] }, { as: w.edit }).appointmentIds[0];
    const resched = (id, day, hour) => t.call("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: id, startTime: localAt(day, hour) }, { as: w.edit }).appointmentId;
    const settle = (min) =>
      t.waitFor(() => {
        const c = t.comms(w);
        return c.notices.length >= min && c.notices.every((n) => n.status !== "pending") ? c : null;
      }, { timeoutMs: 60_000, everyMs: 2000, what: "avisos fecharem" });
    const sim = (dayOff, h, m = 0) => localAt(5 + dayOff, h, m);
    const pass = (now) => {
      t.call("schedulingReminders:internalRemindersOrg", { organizationId: org, now });
      t.waitFor(() => t.pendingScheduled("schedulingReminders") === 0, { what: "passada de lembretes", timeoutMs: 40_000, everyMs: 800 });
    };
    const seedAppt = (who, startTime) =>
      t.call("e2eLocalWorld:seedAppointment", { organizationId: org, serviceId: w.serviceId, resourceId: w.roomA, contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, status: "scheduled", startTime });

    // Dados: avisos enviados (Ana = carteira do restrito; Bia = outra carteira) ...
    const aNew = resched(book(w.ana, 2), 2, 14);
    const bNew = resched(book(w.bia, 3), 3, 14);
    settle(2);
    // ... lembretes enviados ...
    const r1 = seedAppt(w.ana, sim(1, 10));
    const r2 = seedAppt(w.bia, sim(1, 11));
    pass(sim(0, 18, 5));
    // ... e NAO enviados por motivo que expoe o contato ("nao e cliente").
    t.tweak({ contactId: w.ana.contactId, relation: "personal" });
    const aSkip = resched(book(w.ana, 4), 4, 14);
    const r3 = seedAppt(w.ana, sim(1, 12));
    settle(3);
    pass(sim(0, 18, 10));
    const comms = t.comms(w);
    t.expect(comms.notices.some((n) => n.reason === "not_a_client") && comms.reminders.some((r) => r.reason === "not_a_client"), "dados: ha aviso e lembrete nao enviados por not_a_client");
    t.expect(comms.notices.some((n) => n.status === "sent") && comms.reminders.some((r) => r.status === "sent"), "dados: ha aviso e lembrete enviados");

    const ana = [aNew, r1, aSkip, r3];
    const bia = [bNew, r2];
    const ids = [...ana, ...bia];
    const people = { admin: w.admin, gerente: w.edit, restrito: w.carteira, viewOwn: w.viewOwn };
    const seen = {};
    for (const [name, who] of Object.entries(people)) {
      const o = { as: who };
      seen[name] = { notices: {}, reminders: {}, plan: {}, undo: {} };
      for (const id of ids) {
        seen[name].notices[id] = t.call("schedulingCustomerNotices:listForAppointment", { organizationId: org, appointmentId: id }, o);
        seen[name].reminders[id] = t.call("schedulingReminders:listForAppointment", { organizationId: org, appointmentId: id }, o);
        seen[name].undo[id] = t.call("schedulingCustomerNotices:getUndoNoticeState", { organizationId: org, appointmentId: id }, o);
        seen[name].plan[id] = t.call("schedulingCustomerNotices:getCustomerNoticePlan", { organizationId: org, appointmentId: id, action: "cancel", now: Date.now() }, o);
        t.call("scheduling:getAppointment", { appointmentId: id }, o);
      }
      for (const action of ["reschedule", "approve", "decline"]) t.call("schedulingCustomerNotices:getCustomerNoticePlan", { organizationId: org, appointmentId: ids[0], action, now: Date.now() }, o);
      t.call("schedulingCustomerNotices:previewNoticeTexts", { organizationId: org, now: Date.now() }, o);
      t.call("schedulingReminders:previewReminderTexts", { organizationId: org, now: Date.now() }, o);
      t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: "2026-01-01" }, o);
      t.call("scheduling:listPending", { organizationId: org, now: Date.now() }, o);
    }
    for (const id of ids.slice(0, 2)) {
      const o = { as: outsider.admin };
      t.eq(t.call("schedulingCustomerNotices:listForAppointment", { organizationId: org, appointmentId: id }, o), [], "estranho (outra org): historico de aviso vazio");
      t.eq(t.call("schedulingReminders:listForAppointment", { organizationId: org, appointmentId: id }, o), [], "estranho: historico de lembrete vazio");
      t.eq(t.call("schedulingCustomerNotices:getCustomerNoticePlan", { organizationId: org, appointmentId: id, action: "cancel", now: Date.now() }, o), null, "estranho: plano nulo");
    }

    // Carteira: o restrito (Ana e a dele) ve o historico da Ana e NADA da Bia; admin e gerente veem tudo.
    for (const id of ana) {
      t.expect(seen.restrito.notices[id].length + seen.restrito.reminders[id].length > 0 || id === r3 || id === aSkip, `restrito ve o historico do cliente da propria carteira (${id.slice(0, 6)})`);
    }
    for (const id of bia) {
      t.eq([seen.restrito.notices[id], seen.restrito.reminders[id], seen.restrito.undo[id], seen.restrito.plan[id]], [[], [], null, null], "restrito NAO ve aviso/lembrete/plano de cliente de outra carteira");
      t.expect(seen.admin.notices[id].length + seen.admin.reminders[id].length > 0, "controle: admin ve o historico da Bia");
      t.expect(seen.gerente.notices[id].length + seen.gerente.reminders[id].length > 0, "controle: gerente (ve a org toda) ve o historico da Bia");
    }
    t.expect(ids.every((id) => seen.viewOwn.notices[id].length === 0 && seen.viewOwn.reminders[id].length === 0), "view_own restrito: nenhum historico de cliente alheio");
    // Motivo que expoe o contato: admin ve `not_a_client`; restrito ve so "nao foi possivel ..." sem `reason`.
    const adminSkipN = seen.admin.notices[aSkip].find((n) => n.status === "skipped");
    const restSkipN = seen.restrito.notices[aSkip].find((n) => n.status === "skipped");
    t.eq(adminSkipN?.reason, "not_a_client", "admin ve o motivo exato do aviso nao enviado");
    t.expect(restSkipN && restSkipN.reason === undefined && /n[aã]o foi poss[ií]vel avisar/.test(restSkipN.reasonLabel), `restrito ve motivo generico, sem 'reason' (${JSON.stringify(restSkipN)})`);
    const restSkipR = seen.restrito.reminders[r3].find((x) => x.status === "skipped");
    t.expect(restSkipR && restSkipR.reason === undefined && /n[aã]o foi poss[ií]vel lembrar/.test(restSkipR.reasonLabel), `restrito: lembrete nao enviado com motivo generico (${JSON.stringify(restSkipR)})`);
    // Texto do aviso/lembrete nunca no historico (so o rotulo): conferencia de vazamento de telefone/nome.
    t.expect(!JSON.stringify(seen).match(/5511988887777|5511977776666/), "nenhum telefone nas respostas");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
