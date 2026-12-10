import { localAt } from "../lib.mjs";

// P. Lembrete ao cliente (#243). O relogio e INJETADO: a passada interna `schedulingReminders:internalRemindersOrg` recebe `now`
//    (o backend local e o real; so `now` no FUTURO funciona, porque a passada recusa tick mais velho que 30 min). Agendamentos sao
//    semeados direto (`seedAppointment`) para controlar `createdAt`/`startTime`. Canal = conector QR simulado (demoMode).
const SIM_DAY = 5; // dias a frente (data local) em que a "passada" simulada roda

export default {
  id: "P",
  title: "Lembrete: aceite, vespera na hora, N=2 e N=12, 09:00 com N=2 na vespera, depois do momento, API oficial, 1 por horario, env de corte",
  async run(t) {
    const sim = (dayOff, h, m = 0) => localAt(SIM_DAY + dayOff, h, m);
    const setup = (w, reminders, ack = true) =>
      t.call("schedulingConfig:updateSettings", { organizationId: w.organizationId, patch: { reminders }, ...(ack ? { remindersAck: true } : {}) }, { as: w.admin });
    const appt = (w, who, startTime, createdAt) =>
      t.call("e2eLocalWorld:seedAppointment", { organizationId: w.organizationId, serviceId: w.serviceId, resourceId: w.roomA, contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, status: "scheduled", startTime, ...(createdAt ? { createdAt } : {}) });
    const pass = (w, now) => {
      t.call("schedulingReminders:internalRemindersOrg", { organizationId: w.organizationId, now });
      t.waitFor(() => t.pendingScheduled("schedulingReminders") === 0, { what: "a cadeia da passada de lembretes terminar", timeoutMs: 40_000, everyMs: 800 });
    };
    const sent = (w) => t.comms(w).messages.filter((m) => m.event.startsWith("reminder_"));
    const rows = (w) => t.comms(w).reminders;

    // --- Aceite --------------------------------------------------------------------------------------------------------------
    const A = t.world();
    t.refused("schedulingConfig:updateSettings", { organizationId: A.organizationId, patch: { reminders: { enabled: true } } }, { as: A.admin }, /aceite|confirmar/i);
    t.refused("schedulingConfig:updateSettings", { organizationId: A.organizationId, patch: { reminders: { enabled: true } }, remindersAck: true }, { as: A.viewOwn });
    const a1 = appt(A, A.ana, sim(1, 10));
    pass(A, sim(0, 18, 5));
    t.eq(rows(A).length, 0, "lembrete desligado (sem aceite): nenhuma linha e nenhuma mensagem");

    // --- Vespera na hora configurada; apos o momento; nunca 2 no mesmo dia -------------------------------------------------------
    setup(A, { enabled: true, dayBefore: true, dayBeforeAtMin: 18 * 60, hoursBefore: null });
    const a2 = appt(A, A.bia, sim(1, 11), sim(0, 18, 30)); // marcado DEPOIS do momento (18:00) do lembrete da vespera
    pass(A, sim(0, 17, 50));
    t.eq(rows(A).length, 0, "antes da hora configurada (17:50): nada");
    pass(A, sim(0, 18, 5));
    let r = rows(A);
    t.eq(r.filter((x) => x.appointmentId === a1).map((x) => [x.kind, x.status]), [["day_before", "sent"]], "18:05: vespera enviada para o horario de amanha 10:00");
    t.eq(r.filter((x) => x.appointmentId === a2).map((x) => [x.status, x.reason]), [["skipped", "booked_after_reminder_time"]], "marcado depois do momento do lembrete: nao sai (motivo gravado)");
    const m = sent(A);
    t.eq(m.length, 1, "1 mensagem");
    t.expect(/Lembrete: Corte amanh[aã]/.test(m[0].content) && /10:00/.test(m[0].content), `texto 'Lembrete: Corte amanha ... 10:00' (${m[0].content})`);
    t.expect(!/Sala Secreta|Helena|99|R\$/.test(m[0].content), "sem sala, profissional nem preco");
    pass(A, sim(0, 19, 5));
    pass(A, sim(0, 20, 5));
    t.eq(sent(A).length, 1, "mais passadas no mesmo dia: continua 1 mensagem (nunca 2)");
    t.eq(rows(A).length, 2, "e nenhuma linha nova");

    // --- "N horas antes" N=2 (inclui 09:00 com N=2 saindo na vespera, nunca de madrugada) --------------------------------------------
    const B = t.world();
    setup(B, { enabled: true, dayBefore: false, hoursBefore: 2 });
    const b1 = appt(B, B.ana, sim(0, 15)); // 15:00 hoje
    const b2 = appt(B, B.bia, sim(1, 9)); // 09:00 amanha: o momento (07:00) cai no silencio
    pass(B, sim(0, 12, 50));
    t.eq(rows(B).length, 0, "N=2: 12:50 ainda cedo para o das 15:00");
    pass(B, sim(0, 13, 5));
    t.eq(rows(B).filter((x) => x.appointmentId === b1).map((x) => [x.kind, x.status]), [["hours_before", "sent"]], "N=2: o das 15:00 sai as 13:05");
    pass(B, sim(0, 19, 59));
    t.eq(rows(B).filter((x) => x.appointmentId === b2).length, 0, "09:00 com N=2: as 19:59 ainda nao (a passada deslocada e a ultima ativa)");
    pass(B, sim(0, 20, 5));
    const mb2 = rows(B).filter((x) => x.appointmentId === b2);
    t.eq(mb2.map((x) => [x.kind, x.status]), [["hours_before", "sent"]], "09:00 com N=2: sai na vespera (20:05, ultima passada ativa)");
    t.eq(mb2[0].createdAt, sim(0, 20, 5), "enviado no instante da passada da vespera");
    pass(B, sim(0, 20, 30));
    pass(B, sim(0, 22, 0)); // silencio
    pass(B, sim(1, 2, 0)); // madrugada
    pass(B, sim(1, 7, 30));
    t.eq(rows(B).length, 2, "nenhuma passada no silencio (21:00-08:00) ou repetida gera nova linha");
    t.eq(sent(B).length, 2, "2 mensagens no total (um por horario)");

    // --- N=12 -------------------------------------------------------------------------------------------------------------------------
    const C = t.world();
    setup(C, { enabled: true, dayBefore: false, hoursBefore: 12 });
    const c1 = appt(C, C.ana, sim(0, 20)); // 20:00: momento = 08:00
    pass(C, sim(0, 7, 50));
    t.eq(rows(C).length, 0, "N=12: 07:50 e silencio: nada");
    pass(C, sim(0, 8, 10));
    t.eq(rows(C).filter((x) => x.appointmentId === c1).map((x) => [x.kind, x.status]), [["hours_before", "sent"]], "N=12: o das 20:00 sai as 08:10");

    // --- API oficial ------------------------------------------------------------------------------------------------------------------
    const D = t.world({ provider: "meta" });
    setup(D, { enabled: true, dayBefore: true, dayBeforeAtMin: 18 * 60, hoursBefore: null });
    t.tweak({ conversationId: D.ana.conversationId, lastInboundAt: sim(0, 17) }); // janela de 24 h aberta no relogio simulado: o motivo tem de ser a API oficial
    const d1 = appt(D, D.ana, sim(1, 10));
    pass(D, sim(0, 18, 5));
    t.eq(rows(D).filter((x) => x.appointmentId === d1).map((x) => [x.status, x.reason]), [["skipped", "official_api_not_supported"]], "API oficial: official_api_not_supported (nunca template)");
    t.eq(sent(D).length, 0, "nenhuma mensagem pela API oficial");

    // --- Vespera + "N horas antes" no mesmo agendamento: um por DIA (o do dia do atendimento diz "hoje") --------------------------------
    const E = t.world();
    setup(E, { enabled: true, dayBefore: true, dayBeforeAtMin: 18 * 60, hoursBefore: 12 });
    const e1 = appt(E, E.ana, sim(1, 20)); // 20:00 de amanha
    pass(E, sim(0, 18, 5));
    pass(E, sim(0, 19, 5));
    t.eq(rows(E).filter((x) => x.appointmentId === e1).map((x) => [x.kind, x.status]), [["day_before", "sent"]], "vespera enviada; passada repetida na mesma noite nao duplica");
    pass(E, sim(1, 8, 10));
    pass(E, sim(1, 9, 10));
    t.eq(rows(E).filter((x) => x.appointmentId === e1).map((x) => [x.kind, x.status]), [["day_before", "sent"], ["hours_before", "sent"]], "no dia do atendimento sai o 'N horas antes' (1 por dia)");
    const me = sent(E);
    t.expect(me.length === 2 && /amanh[aã]/.test(me[0].content) && /hoje/.test(me[1].content), `2 mensagens, uma por dia ('amanha' e 'hoje'): ${me.map((x) => x.content.slice(0, 60)).join(" || ")}`);

    // --- Interruptor de emergencia ---------------------------------------------------------------------------------------------------
    const F = t.world();
    setup(F, { enabled: true, dayBefore: true, dayBeforeAtMin: 18 * 60, hoursBefore: null });
    appt(F, F.ana, sim(1, 10));
    t.setEnv("AGENDA_REMINDERS_DISABLED", "true");
    try {
      t.sleep(1500);
      pass(F, sim(0, 18, 5));
      t.eq(rows(F).length, 0, "AGENDA_REMINDERS_DISABLED=true: a passada nao faz nada (nem linha de nao enviado)");
    } finally {
      t.setEnv("AGENDA_REMINDERS_DISABLED", null);
    }
    t.sleep(1500);
    pass(F, sim(0, 18, 20));
    t.eq(rows(F).map((x) => x.status), ["sent"], "sem o interruptor: o lembrete sai");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
