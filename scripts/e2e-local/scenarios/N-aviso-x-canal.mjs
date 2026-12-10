import { localAt } from "../lib.mjs";

// N. Aviso x canal: API oficial fora da janela de 24 h (motivo, nunca template), contato "nao e cliente", grupo.
export default {
  id: "N",
  title: "Aviso x canal: API oficial fora de 24 h, 'nao e cliente' e grupo nao enviam (motivo gravado)",
  async run(t) {
    // Mundo A: API oficial. Ana fora da janela (30 h); Bia dentro (1 h) = controle de que o aviso sai pela API oficial em texto livre.
    const a = t.world({ provider: "meta" });
    t.enableNotices(a);
    t.tweak({ conversationId: a.ana.conversationId, lastInboundHoursAgo: 30 });
    // Mundo B: conector QR. Ana "nao e cliente"; Bia em conversa de grupo.
    const b = t.world({ provider: "bridge" });
    t.enableNotices(b);
    t.tweak({ contactId: b.ana.contactId, relation: "personal" });
    t.tweak({ conversationId: b.bia.conversationId, kind: "group" });

    const act = (w, who, day) => {
      const id = t.call("schedulingMutations:bookAppointment", { organizationId: w.organizationId, serviceId: w.serviceId, startTime: localAt(day, 10), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [day % 2 ? w.roomA : w.roomB] }, { as: w.edit }).appointmentIds[0];
      return t.call("schedulingMutations:rescheduleAppointment", { organizationId: w.organizationId, appointmentId: id, startTime: localAt(day, 14) }, { as: w.edit }).appointmentId;
    };
    const aAna = act(a, a.ana, 2);
    const aBia = act(a, a.bia, 3);
    const bAna = act(b, b.ana, 2);
    const bBia = act(b, b.bia, 3);

    const done = (w) =>
      t.waitFor(() => {
        const c = t.comms(w);
        return c.notices.length >= 2 && c.notices.every((n) => n.status !== "pending") ? c : null;
      }, { timeoutMs: 60_000, everyMs: 2000, what: "as entregas fecharem" });
    const ca = done(a);
    const reasonOf = (c, id) => c.notices.find((n) => n.appointmentId === id);
    const raAna = reasonOf(ca, aAna);
    t.eq([raAna.status, raAna.reason], ["skipped", "outside_24h_window"], "API oficial fora de 24 h: nao envia, motivo outside_24h_window");
    t.eq(ca.messages.filter((m) => m.appointmentId === aAna).length, 0, "nenhuma mensagem (nem template) para quem esta fora da janela");
    t.eq(ca.outboundOther, 0, "nenhuma outra saida (template) na conversa");
    const raBia = reasonOf(ca, aBia);
    t.eq(raBia.status, "sent", "controle: API oficial dentro de 24 h envia (texto livre)");
    t.eq(ca.messages.filter((m) => m.appointmentId === aBia).length, 1, "controle: 1 mensagem");

    const cb = done(b);
    const rbAna = reasonOf(cb, bAna);
    t.eq([rbAna.status, rbAna.reason], ["skipped", "not_a_client"], "contato 'nao e cliente': nao envia");
    const rbBia = reasonOf(cb, bBia);
    t.eq([rbBia.status, rbBia.reason], ["skipped", "group_conversation"], "conversa de grupo: nao envia");
    t.eq(cb.messages.length, 0, "nenhuma mensagem no mundo B");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
