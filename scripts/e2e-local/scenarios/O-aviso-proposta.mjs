import { localAt } from "../lib.mjs";

// O. Proposta de remarcacao (pedido da IA a pedido do cliente): aprovar, recusar/desfazer/recusar, equipe cancela o original
//    com proposta pendente e a IA cancela a proposta (o aviso do cancelamento do original tem de sair).
export default {
  id: "O",
  title: "Aviso x proposta: aprovar, recusar/desfazer/recusar = 1 aviso, cancelar original + IA cancela a proposta",
  async run(t) {
    const w = t.world({ ai: true });
    t.enableNotices(w);
    const org = w.organizationId;
    const as = { as: w.edit };
    // A IA so pede 1 horario ativo por SERVICO e contato (lacuna conhecida da porta): cada caso usa um par (cliente, servico).
    const k1 = { who: w.ana, serviceId: w.serviceId, res: w.roomA };
    const k2 = { who: w.bia, serviceId: w.serviceId, res: w.roomA };
    const k3 = { who: w.ana, serviceId: w.consultaId, res: w.pro };
    const aiActorOf = (k) => ({ type: "ai", memberId: w.aiId, conversationId: k.who.conversationId });
    const book = (day, k) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: k.serviceId, startTime: localAt(day, 10), contactId: k.who.contactId, leadId: k.who.leadId, conversationId: k.who.conversationId, resourceIds: [k.res] }, as).appointmentIds[0];
    const propose = (original, day, k) => {
      const r = t.call("schedulingMutations:internalBookAppointment", { organizationId: org, serviceId: k.serviceId, startTime: localAt(day, 14), contactId: k.who.contactId, conversationId: k.who.conversationId, actor: aiActorOf(k), origin: "ai", rescheduleOfId: original, resourceIds: [k.res] }, {});
      t.expect(r.ok && r.status === "pending_approval", `proposta nasce pendente (${JSON.stringify(r).slice(0, 120)})`);
      return r.appointmentId;
    };
    const settle = () =>
      t.waitFor(() => {
        const c = t.comms(w);
        return c.notices.length > 0 && c.notices.every((n) => n.status !== "pending") ? c : null;
      }, { timeoutMs: 60_000, everyMs: 2000, what: "as entregas fecharem" });
    const msgs = (c, ids) => c.messages.filter((m) => ids.includes(m.appointmentId));

    // O1: aprovar a proposta.
    const o1 = book(2, k1);
    const p1 = propose(o1, 2, k1);
    t.call("schedulingMutations:setAppointmentStatus", { organizationId: org, appointmentId: p1, to: "scheduled" }, as);
    // O2: recusar, desfazer, recusar (na janela) = UMA mensagem de recusa.
    const o2 = book(3, k2);
    const p2 = propose(o2, 3, k2);
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: p2 }, as);
    t.call("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: p2 }, as);
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: p2 }, as);
    // O3: a equipe cancela o ORIGINAL com a proposta pendente e a IA cancela a PROPOSTA (a pedido do cliente).
    const o3 = book(4, k3);
    const p3 = propose(o3, 4, k3);
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: o3 }, as);
    t.call("schedulingMutations:internalCancelAppointment", { organizationId: org, appointmentId: p3, actor: aiActorOf(k3), byClass: "client", reason: "cliente desistiu" }, {});

    const c = settle();
    const m1 = msgs(c, [p1, o1]);
    t.eq(m1.length, 1, "aprovar: UMA mensagem");
    t.expect(/aprovad/i.test(m1[0].content) && /10:00/.test(m1[0].content) && /14:00/.test(m1[0].content), `'a remarcacao foi aprovada' de 10:00 para 14:00 (${m1[0].content})`);
    t.expect(!/Sala Secreta|99|R\$/.test(m1[0].content), "sem sala nem preco");
    const m2 = msgs(c, [p2, o2]);
    t.eq(m2.length, 1, "recusar/desfazer/recusar: UMA mensagem");
    t.expect(/n[aã]o foi poss[ií]vel remarcar/i.test(m2[0].content) && /continua marcado/i.test(m2[0].content), `recusa com o horario original que continua (${m2[0].content})`);
    const m3 = msgs(c, [p3, o3]);
    t.eq(m3.length, 1, "original cancelado + IA cancela a proposta: o aviso do cancelamento do ORIGINAL sai");
    t.expect(/cancel/i.test(m3[0].content) && /10:00/.test(m3[0].content), `cancelamento citando 10:00 (${m3[0].content})`);
    t.eq(c.messages.length, 3, "3 mensagens no total");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
