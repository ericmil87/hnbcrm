import { localAt, localDateOf } from "../lib.mjs";
import { aiBook, apptOf, assertNoFailed } from "../helpers.mjs";

// J. Agenda x carteira (#244 + main): restrito nao ve agendamento de lead de outra carteira (nem nome).
export default {
  id: "J",
  title: "Agenda x carteira (#244): leituras, previa de fechamento, resolveConflict e atos sobre agendamento invisivel",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const x = t.call("e2eLocalSeed:seedAgenda", { organizationId: org, memberScope: true });
    const by = (m) => ({ as: m });
    const E = x.editorE; // restrita: so a carteira do numero dela
    const P = x.pat; // view_own: so o recurso dela
    const start = (h) => localAt(3, h);
    const day = localDateOf(start(9));
    const book = (client, resourceId, h) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: x.svcPro, startTime: start(h), contactId: client.contactId, leadId: client.leadId, conversationId: client.conversationId, resourceIds: [resourceId], allowResourceFallback: false }, by(s.admin)).appointmentIds[0];
    const aX = book(x.clientX, x.rBeto, 9); // outra carteira, recurso de ninguem restrito
    const aE = book(x.clientE, x.rBeto, 10); // carteira da E
    const aP = book(x.clientX, x.rPat, 11); // recurso da Pat (cliente de outra carteira)
    // Pedidos pendentes da IA (listPending): um de cada carteira.
    const pX = aiBook(t, s, x, { serviceId: x.svcDupla, resourceIds: [x.rDupla], startTime: start(14), contactId: x.clientX.contactId, leadId: x.clientX.leadId, conversationId: x.clientX.conversationId }).appointmentId;
    const pE = aiBook(t, s, x, { serviceId: x.svcDupla, resourceIds: [x.rDupla], startTime: start(15), contactId: x.clientE.contactId, leadId: x.clientE.leadId, conversationId: x.clientE.conversationId }).appointmentId;

    const ids = (r) => r.appointments.map((a) => a._id).sort();
    const leaks = (r, who, ...terms) => { const j = JSON.stringify(r); for (const term of terms) t.expect(!j.includes(term), `${who}: vazou ${term}`); };
    const SECRET_X = ["SegredoDoX", x.clientX.contactId, x.clientX.leadId, x.clientX.conversationId];

    // listTodayAppointments / listAgendaDay
    const today = (m) => t.call("scheduling:listTodayAppointments", { organizationId: org, localDate: day }, by(m));
    const grid = (m) => t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, by(m));
    t.eq(ids(today(s.admin)), [aX, aE, aP, pX, pE].sort(), "admin ve todos (hoje)");
    t.eq(ids(today(E)), [aE, pE].sort(), "E ve so a carteira dela (hoje)");
    t.eq(ids(today(P)), [aP], "Pat ve so o recurso dela (hoje)");
    leaks(today(E), "E/hoje", ...SECRET_X);
    t.eq(ids(grid(s.admin)), [aX, aE, aP, pX, pE].sort(), "admin ve todos (grade)");
    t.eq(ids(grid(E)), [aE, pE].sort(), "E ve so a carteira dela (grade)");
    t.eq(ids(grid(P)), [aP], "Pat ve so o dela (grade)");
    leaks(grid(E), "E/grade", ...SECRET_X);
    leaks(grid(P), "Pat/grade", "SegredoDaE", x.clientE.contactId, x.clientE.leadId);
    t.expect(grid(P).busy.length >= 1, "Pat (view_own) recebe ocupacao anonima do que nao ve");

    // listPending
    const pend = (m) => t.call("scheduling:listPending", { organizationId: org, now: Date.now() }, by(m));
    const pendIds = (r) => r.approvals.map((a) => a._id ?? a.appointment?._id).sort();
    t.eq(pendIds(pend(s.admin)), [pX, pE].sort(), "admin ve os 2 pedidos");
    t.eq(pendIds(pend(E)), [pE], "E ve so o pedido da carteira dela");
    leaks(pend(E), "E/pendencias", ...SECRET_X);

    // getAppointment (+ cartao rapido)
    for (const [who, m, seen, hidden] of [["E", E, [aE, pE], [aX, aP, pX]], ["Pat", P, [aP], [aX, aE, pX, pE]]]) {
      for (const id of seen) t.expect(t.call("scheduling:getAppointment", { appointmentId: id }, by(m)), `${who}: getAppointment ${id} visivel`);
      for (const id of hidden) {
        t.eq(t.call("scheduling:getAppointment", { appointmentId: id }, by(m)), null, `${who}: getAppointment ${id} oculto = null`);
        t.eq(t.call("scheduling:getAppointmentContactPhone", { appointmentId: id }, by(m)), null, `${who}: telefone oculto = null`);
      }
    }
    // listForContact/listForLead/listForConversation do cliente de outra carteira = vazio.
    const rel = (fn, args, m) => t.call(`scheduling:${fn}`, { ...args, now: Date.now() }, by(m));
    for (const r of [rel("listForContact", { contactId: x.clientX.contactId }, E), rel("listForLead", { leadId: x.clientX.leadId }, E), rel("listForConversation", { conversationId: x.clientX.conversationId }, E)]) {
      t.eq(JSON.stringify(r).includes(aX), false, "E: vinculos do cliente de outra carteira vem vazios");
    }

    // previewResourceClosure (Beto: aX de outra carteira + aE da E)
    const closure = { organizationId: org, resourceId: x.rBeto, fromLocalDate: day, reasonCode: "other", reason: "Folga" };
    const adminPrev = t.call("schedulingExceptions:previewResourceClosure", closure, by(s.admin));
    const ePrev = t.call("schedulingExceptions:previewResourceClosure", closure, by(E));
    t.eq(ePrev.affected, adminPrev.affected, "contagens iguais para E e admin");
    t.eq(adminPrev.items.map((i) => i.contactName).sort(), ["SegredoDaE", "SegredoDoX"], "admin ve os 2 nomes");
    t.eq(ePrev.items.map((i) => i.contactName).sort(), ["Cliente de outra carteira", "SegredoDaE"], "E ve rotulo generico para o outro");
    leaks(ePrev, "E/previa", ...SECRET_X);

    // resolveConflict
    const cHidden = t.call("e2eLocalSeed:seedConflict", { organizationId: org, appointmentId: aX, resourceId: x.rBeto, localDate: day });
    const cMine = t.call("e2eLocalSeed:seedConflict", { organizationId: org, appointmentId: aE, resourceId: x.rBeto, localDate: day });
    t.refused("schedulingExceptions:resolveConflict", { organizationId: org, conflictId: cHidden, action: { type: "manual", note: "x" } }, by(E), /Conflito n.o encontrado/);
    t.refused("schedulingExceptions:resolveConflict", { organizationId: org, conflictId: cHidden, action: { type: "cancel" } }, by(E), /Conflito n.o encontrado/);
    t.expect(t.try("schedulingExceptions:resolveConflict", { organizationId: org, conflictId: cMine, action: { type: "manual", note: "tratado" } }, by(E)).ok, "E resolve o conflito do agendamento dela");
    t.expect(apptOf(t, aX).status === "scheduled", "agendamento invisivel intacto");
    t.expect(t.try("schedulingExceptions:resolveConflict", { organizationId: org, conflictId: cHidden, action: { type: "manual", note: "ok" } }, by(s.admin)).ok, "admin resolve o conflito do invisivel");

    // Atos sobre agendamento invisivel: todos recusados e nada muda.
    const NF = /n.o encontrado/i;
    const before = JSON.stringify(apptOf(t, aX));
    t.refused("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: aX }, by(E), NF);
    t.refused("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: aX, startTime: start(16) }, by(E), NF);
    t.refused("schedulingMutations:setAppointmentStatus", { organizationId: org, appointmentId: aX, to: "confirmed" }, by(E), NF);
    t.refused("schedulingMutations:reassignResources", { organizationId: org, appointmentId: aX, resourceIds: [x.rAna] }, by(E), NF);
    t.refused("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: aX }, by(E), NF);
    t.refused("schedulingMutations:undoBooking", { organizationId: org, appointmentIds: [aX] }, by(E), NF);
    t.refused("schedulingMutations:previewBooking", { organizationId: org, serviceId: x.svcPro, startTime: start(16), rescheduleAppointmentId: aX }, by(E), NF);
    t.refused("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: aE }, by(P), /Permiss/); // Pat (view_own) nem edita
    t.eq(JSON.stringify(apptOf(t, aX)), before, "agendamento invisivel nao mudou");
    // O visivel (da E) ela cancela normalmente.
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: aE }, by(E));
    t.eq(apptOf(t, aE).status, "cancelled", "E cancela o da carteira dela");
    assertNoFailed(t);
  },
};
