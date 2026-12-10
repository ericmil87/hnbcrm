import { localAt, localDateOf } from "../lib.mjs";

// S. Concorrencia REAL (o que o convex-test nao simula): processos simultaneos contra o mesmo backend.
//    1) equipe remarca x IA cancela (SIM do cliente) o MESMO agendamento; 2) dois "sim" simultaneos; 3) duas passadas de lembrete.
//    Invariantes: nenhum estado impossivel (no maximo 1 agendamento vivo do par cliente+servico; remarcado nao fica cancelado),
//    nenhuma mensagem/linha de lembrete duplicada, nenhuma funcao agendada em failed.
export default {
  id: "S",
  title: "Concorrencia: remarcar (equipe) x cancelar (IA); dois 'sim'; duas passadas de lembrete",
  async run(t) {
    const tool = (w, who, fn, args = {}) => ({ fn: `schedulingAi:${fn}`, args: { organizationId: w.organizationId, agentMemberId: w.aiId, conversationId: who.conversationId, argsJson: JSON.stringify(args) } });
    const one = (c) => t.call(c.fn, c.args, c.as ? { as: c.as } : {});
    const aiWorld = () => {
      const w = t.world({ ai: true });
      t.call("opsSchedChangeTools:internalSetChangeToolsEnabled", { organizationId: w.organizationId, enabled: true, operator: "e2e-local", dryRun: false });
      t.call("schedulingConfig:updateSettings", { organizationId: w.organizationId, patch: { ai: { cancel: "auto" } }, aiAutoAck: true }, { as: w.admin });
      return w;
    };
    const book = (w, who, day, hour = 10) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: w.organizationId, serviceId: w.serviceId, startTime: localAt(day, hour), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [w.roomA] }, { as: w.edit }).appointmentIds[0];
    const armCancel = (w, who) => {
      const q = one(tool(w, who, "internalRequestCancel"));
      const prompt = q.control.cancelPrompt;
      t.expect(prompt, "pergunta canonica gerada");
      t.call("e2eLocalChat:aiShows", { organizationId: w.organizationId, conversationId: who.conversationId, text: prompt.text, cancelPromptCode: prompt.code });
      t.sleep(400);
      t.call("e2eLocalChat:clientSays", { organizationId: w.organizationId, conversationId: who.conversationId, text: "sim" });
      return prompt.code;
    };
    const live = (w, days) => {
      const out = [];
      for (const d of days) out.push(...t.call("scheduling:listAgendaDay", { organizationId: w.organizationId, localDate: localDateOf(localAt(d, 10)) }, { as: w.admin }).appointments.filter((x) => x.status === "scheduled"));
      return out;
    };

    // === 1. remarcar (equipe) x cancelar (IA), 3 rodadas ====================================================================
    for (let round = 1; round <= 3; round++) {
      const w = aiWorld();
      t.enableNotices(w);
      const id = book(w, w.ana, 3);
      const code = armCancel(w, w.ana);
      const [rs, cn] = await t.parallel([
        { fn: "schedulingMutations:rescheduleAppointment", args: { organizationId: w.organizationId, appointmentId: id, startTime: localAt(4, 14) }, as: w.edit },
        tool(w, w.ana, "internalConfirmCancel", { code }),
      ]);
      const status = t.call("scheduling:getAppointment", { appointmentId: id }, { as: w.admin }).appointment.status;
      const alive = live(w, [3, 4]);
      const cancelOk = cn.ok && cn.value?.control?.change?.kind === "cancelled";
      t.expect(alive.length <= 1, `rodada ${round}: no maximo 1 agendamento vivo (${alive.length}); reschedule ok=${rs.ok}, cancel ok=${cancelOk}, original=${status}`);
      t.expect(["cancelled", "rescheduled"].includes(status), `rodada ${round}: o original terminou cancelado ou remarcado (${status})`);
      if (status === "cancelled") t.expect(alive.length === 0, `rodada ${round}: cancelado nao deixa horario novo vivo`);
      if (status === "rescheduled") t.expect(alive.length === 1 && !cancelOk, `rodada ${round}: remarcado: o novo vive e o cancelamento nao reportou sucesso`);
      t.note(`S.1 rodada ${round}: reschedule=${rs.ok ? "ok" : "recusado"} cancel=${cancelOk ? "ok" : "recusado"} final=${status}`);
      const c = t.comms(w);
      const keys = c.notices.map((n) => `${n.appointmentId}|${n.kind ?? ""}|${n.status}|${n.reason ?? ""}`);
      t.expect(c.messages.length <= 1, `rodada ${round}: no maximo 1 mensagem de aviso (${c.messages.length})`);
      t.note(`S.1 rodada ${round}: avisos=${keys.length}`);
    }

    // === 2. dois "sim" simultaneos ==========================================================================================
    for (let round = 1; round <= 3; round++) {
      const w = aiWorld();
      t.enableNotices(w);
      const id = book(w, w.ana, 3);
      const code = armCancel(w, w.ana);
      const rs = await t.parallel([tool(w, w.ana, "internalConfirmCancel", { code }), tool(w, w.ana, "internalConfirmCancel", { code })]);
      // o segundo "sim" e idempotente: responde "ja estava cancelado" (kind=cancelled tambem). So UM pode dizer "foi cancelado, como voce pediu".
      const done = rs.filter((r) => r.ok && /foi cancelado, como voc/.test(String(r.value?.result?.resultado)));
      t.expect(done.length === 1 && rs.every((r) => r.ok), `rodada ${round}: dois 'sim': exatamente um cancelamento efetivo (${done.length}) e nenhuma chamada quebrou (${rs.map((r) => r.ok).join(",")})`);
      t.eq(t.call("scheduling:getAppointment", { appointmentId: id }, { as: w.admin }).appointment.status, "cancelled", `rodada ${round}: cancelado`);
      const logs = t.call("e2eLocalWorld:inspectComms", { organizationId: w.organizationId, conversationIds: [w.ana.conversationId] });
      t.expect(logs.messages.length <= 1, `rodada ${round}: no maximo 1 aviso (${logs.messages.length})`);
      t.note(`S.2 rodada ${round}: respostas cancelled=${done.length}, outras=${rs.length - done.length}`);
    }

    // === 3. duas passadas de lembrete simultaneas ===========================================================================
    {
      const w = t.world();
      t.call("schedulingConfig:updateSettings", { organizationId: w.organizationId, patch: { reminders: { enabled: true, dayBefore: true, dayBeforeAtMin: 1080, hoursBefore: 2 } }, remindersAck: true }, { as: w.admin });
      const sim = (h, m = 0) => localAt(5, h, m);
      const mk = (who, h) => t.call("e2eLocalWorld:seedAppointment", { organizationId: w.organizationId, serviceId: w.serviceId, resourceId: w.roomA, contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, status: "scheduled", startTime: localAt(6, h) });
      mk(w.ana, 10); mk(w.bia, 11);
      const now = sim(18, 5);
      const passes = await t.parallel([
        { fn: "schedulingReminders:internalRemindersOrg", args: { organizationId: w.organizationId, now } },
        { fn: "schedulingReminders:internalRemindersOrg", args: { organizationId: w.organizationId, now } },
      ]);
      t.expect(passes.every((p) => p.ok), "as duas passadas rodaram");
      t.waitFor(() => t.pendingScheduled("schedulingReminders") === 0, { what: "drenar lembretes", timeoutMs: 60_000, everyMs: 800 });
      const c = t.comms(w);
      const keys = c.reminders.map((r) => `${r.appointmentId}|${r.kind ?? ""}|${r.status}`);
      t.expect(new Set(keys).size === keys.length, `nenhuma linha de lembrete duplicada (${keys.length} linhas)`);
      t.expect(c.reminders.filter((r) => r.status === "sent").length <= 2, "no maximo 1 lembrete enviado por agendamento");
      const perAppt = {};
      for (const m of c.messages) perAppt[m.appointmentId ?? m.conversationId] = (perAppt[m.appointmentId ?? m.conversationId] ?? 0) + 1;
      t.expect(Object.values(perAppt).every((n) => n === 1) && c.outboundOther === 0, `nenhuma mensagem duplicada: 1 por agendamento (${JSON.stringify(Object.values(perAppt))}, outras=${c.outboundOther})`);
      t.note(`S.3: linhas=${keys.length}, msgs=${c.messages.length}`);
    }
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
