import { localAt, localDateOf } from "../lib.mjs";

// B. Marcacao dupla recusada; remarcar, cancelar, desfazer.
export default {
  id: "B",
  title: "Marcacao dupla recusada; remarcar, cancelar, desfazer",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const as = { as: s.edit };
    const t1 = localAt(2, 10);
    const base = { organizationId: org, serviceId: s.serviceId, contactId: s.contactId };

    const a = t.call("schedulingMutations:bookAppointment", { ...base, startTime: t1, resourceIds: [s.roomA], allowResourceFallback: false }, as);
    const idA = a.appointmentIds[0];

    // Mesmo recurso, mesmo horario, sem troca de recurso: recusa (capacidade nunca se forca).
    // (outro cliente: o mesmo contato no mesmo horario vira "duplicate" idempotente, nao recusa)
    const other = { organizationId: org, serviceId: s.serviceId };
    const err = t.refused("schedulingMutations:bookAppointment", { ...other, startTime: t1, resourceIds: [s.roomA], allowResourceFallback: false }, as);
    t.expect(/CAPACITY_EXCEEDED/.test(err), "recusa por CAPACITY_EXCEEDED");
    t.refused("schedulingMutations:bookAppointment", { ...other, startTime: t1, resourceIds: [s.roomA], allowResourceFallback: false, force: ["capacity"] }, as);
    const same = t.call("schedulingMutations:bookAppointment", { ...base, startTime: t1, resourceIds: [s.roomA], allowResourceFallback: false }, as);
    t.expect(same.duplicate === true && same.appointmentIds[0] === idA, "mesmo contato no mesmo horario = duplicate idempotente");

    // Idempotencia: mesma chave = mesmo agendamento (duplicate).
    const k1 = t.call("schedulingMutations:bookAppointment", { ...base, startTime: localAt(2, 12), resourceIds: [s.roomB], idempotencyKey: "e2e-b-1" }, as);
    const k2 = t.call("schedulingMutations:bookAppointment", { ...base, startTime: localAt(2, 12), resourceIds: [s.roomB], idempotencyKey: "e2e-b-1" }, as);
    t.eq(k2.appointmentIds[0], k1.appointmentIds[0], "mesma idempotencyKey = mesmo agendamento");
    t.expect(k2.created === false, "segunda chamada com a mesma chave: created=false");

    // Remarcar para outro horario (A fica rescheduled; o novo e devolvido).
    const t2 = localAt(2, 15);
    const re = t.call("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: idA, startTime: t2, resourceIds: [s.roomA], allowResourceFallback: false }, as);
    const idA2 = re.appointmentId;
    t.expect(idA2 && idA2 !== idA, "remarcar devolve novo agendamento");
    t.eq(t.call("scheduling:getAppointment", { appointmentId: idA }, as).appointment.status, "rescheduled", "antigo = rescheduled");
    t.eq(t.call("scheduling:getAppointment", { appointmentId: idA2 }, as).appointment.status, "scheduled", "novo = scheduled");
    // O horario antigo ficou livre: da para marcar a mesma sala nele.
    const reuse = t.call("schedulingMutations:bookAppointment", { ...base, startTime: t1, resourceIds: [s.roomA], allowResourceFallback: false }, as);
    t.expect(reuse.created, "horario liberado pela remarcacao foi reaproveitado");

    // Cancelar libera o horario.
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: idA2, reason: "cliente pediu" }, as);
    t.eq(t.call("scheduling:getAppointment", { appointmentId: idA2 }, as).appointment.status, "cancelled", "cancelado");
    const again = t.call("schedulingMutations:bookAppointment", { ...base, startTime: t2, resourceIds: [s.roomA], allowResourceFallback: false }, as);
    t.expect(again.created, "horario do cancelado foi reaproveitado");

    // Desfazer marcacao recem-feita.
    const fresh = t.call("schedulingMutations:bookAppointment", { ...base, startTime: localAt(3, 9), resourceIds: [s.roomB] }, as);
    const undone = t.call("schedulingMutations:undoBooking", { organizationId: org, appointmentIds: fresh.appointmentIds }, as);
    t.eq(undone.undoneIds, fresh.appointmentIds, "undoBooking desfez");
    t.eq(t.call("scheduling:getAppointment", { appointmentId: fresh.appointmentIds[0] }, as).appointment.status, "cancelled", "desfeito = cancelled");

    // Desfazer mudanca de status.
    t.call("schedulingMutations:setAppointmentStatus", { organizationId: org, appointmentId: again.appointmentIds[0], to: "confirmed" }, as);
    t.eq(t.call("scheduling:getAppointment", { appointmentId: again.appointmentIds[0] }, as).appointment.status, "confirmed", "confirmado");
    const back = t.call("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: again.appointmentIds[0] }, as);
    t.eq(back.restoredTo, "scheduled", "undoAppointmentStatus volta a scheduled");

    // Quem so le nao marca.
    t.refused("schedulingMutations:bookAppointment", { ...base, startTime: localAt(4, 10), resourceIds: [s.roomA] }, { as: s.viewAll });
    const day = localDateOf(t1);
    t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, as);
  },
};
