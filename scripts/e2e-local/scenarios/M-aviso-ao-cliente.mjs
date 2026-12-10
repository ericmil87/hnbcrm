import { localAt } from "../lib.mjs";

// M. Aviso ao cliente quando a EQUIPE muda o horario (#227/#229): aceite pela tela, remarcar, fusao na janela de 10 s,
//    "nao avisar", desfazer. O canal e o conector por QR code simulado (org em demoMode: o dispatch nao sai para a rede).
export default {
  id: "M",
  title: "Aviso ao cliente: aceite, remarcar, fusao na janela, volta ao horario, 'nao avisar', desfazer, org sem aceite",
  async run(t) {
    // --- Org SEM aceite: nada e gravado -----------------------------------------------------------------------------
    const off = t.world();
    const offBook = t.call("schedulingMutations:bookAppointment", { organizationId: off.organizationId, serviceId: off.serviceId, startTime: localAt(2, 10), contactId: off.ana.contactId, leadId: off.ana.leadId, conversationId: off.ana.conversationId, resourceIds: [off.roomA] }, { as: off.edit });
    t.call("schedulingMutations:rescheduleAppointment", { organizationId: off.organizationId, appointmentId: offBook.appointmentIds[0], startTime: localAt(2, 14) }, { as: off.edit });
    const offComms = t.comms(off);
    t.eq([offComms.notices.length, offComms.messages.length], [0, 0], "org sem aceite: nenhuma linha schedCustomerNotices e nenhuma mensagem");
    // Ligar sem o aceite so por Copiloto/API e recusado; pela tela (updateSettings do admin) grava o aceite.
    t.refused("schedulingConfig:updateSettings", { organizationId: off.organizationId, patch: { customerNotices: { enabled: true } } }, { as: off.viewOwn });

    // --- Org com aceite ---------------------------------------------------------------------------------------------
    const w = t.world();
    t.enableNotices(w);
    const org = w.organizationId;
    const book = (day, hour = 10) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: localAt(day, hour), contactId: w.ana.contactId, leadId: w.ana.leadId, conversationId: w.ana.conversationId, resourceIds: [w.roomA] }, { as: w.edit }).appointmentIds[0];
    const resched = (id, day, hour, extra = {}) =>
      t.call("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: id, startTime: localAt(day, hour), ...extra }, { as: w.edit }).appointmentId;
    t.eq(t.comms(w).notices.length, 0, "marcar horario novo pela equipe nao avisa");

    // Fase 1 (varios casos em paralelo na mesma janela de 10 s, cada um num dia).
    const c2 = [book(2)];
    c2.push(resched(c2[0], 2, 14)); // remarcar 10 -> 14
    const c3 = [book(3)];
    c3.push(resched(c3[0], 3, 14)); // duas remarcacoes em < 10 s: 10 -> 14 -> 15
    c3.push(resched(c3[1], 3, 15));
    const c4 = [book(4)];
    c4.push(resched(c4[0], 4, 14)); // remarcar e voltar: 10 -> 14 -> 10
    c4.push(resched(c4[1], 4, 10));
    const c5 = [book(5)];
    c5.push(resched(c5[0], 5, 14, { notifyCustomer: false })); // "nao avisar desta vez"
    const c6 = [book(6)];
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: c6[0], reason: "teste" }, { as: w.edit });
    t.call("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: c6[0] }, { as: w.edit }); // cancelar + desfazer na janela

    const settle = () =>
      t.waitFor(() => {
        const c = t.comms(w);
        return c.notices.length > 0 && c.notices.every((n) => n.status !== "pending") ? c : null;
      }, { timeoutMs: 60_000, everyMs: 2000, what: "as entregas dos avisos fecharem (janela de 10 s)" });
    const c1 = settle();
    const of = (c, ids) => c.messages.filter((m) => ids.includes(m.appointmentId));

    const m2 = of(c1, c2);
    t.eq(m2.length, 1, "remarcar: UMA mensagem");
    t.expect(/Corte/.test(m2[0].content) && /10:00/.test(m2[0].content) && /14:00/.test(m2[0].content), `texto com servico e de 10:00 para 14:00 (${m2[0].content})`);
    t.expect(!/Sala Secreta|Helena|Gerente|99|R\$/.test(m2[0].content), "sem profissional, sala, preco nem nome de quem remarcou");
    t.eq(m2[0].senderType, "human", "mensagem de saida da empresa");
    const m3 = of(c1, c3);
    t.eq(m3.length, 1, "remarcar duas vezes em < 10 s: UMA mensagem");
    t.expect(/10:00/.test(m3[0].content) && /15:00/.test(m3[0].content) && !/14:00/.test(m3[0].content), `parte do horario CONHECIDO (10:00) para o atual (15:00) (${m3[0].content})`);
    t.eq(of(c1, c4).length, 0, "remarcar e voltar ao mesmo horario: nenhuma mensagem");
    t.expect(c1.notices.some((n) => n.reason === "reverted_to_known_time"), "linha fechada como reverted_to_known_time");
    t.eq(of(c1, c5).length, 0, "'nao avisar desta vez': nenhuma mensagem");
    t.expect(c1.notices.some((n) => n.reason === "skipped_by_actor"), "linha fechada como skipped_by_actor");
    t.eq(of(c1, c6).length, 0, "cancelar + desfazer na janela: nenhuma mensagem");

    // Fase 2: o cliente "foi avisado por outro meio" do 14:00; agora remarcar 14 -> 15 avisando = "de 14:00 para 15:00".
    const c5b = resched(c5[1], 5, 15);
    const c2s = settle();
    const m5 = of(c2s, [c5b]);
    t.eq(m5.length, 1, "depois do 'nao avisar': a proxima remarcacao avisada sai");
    t.expect(/14:00/.test(m5[0].content) && /15:00/.test(m5[0].content) && !/10:00/.test(m5[0].content), `'de 14:00 para 15:00' (${m5[0].content})`);
    t.eq(c2s.messages.length, 3, "total na conversa: 3 mensagens de aviso (remarcar, fusao, 14->15)");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
