import { localAt, localDateOf } from "../lib.mjs";

// A. Marcar horario como equipe e ler todas as queries da agenda: nenhuma pode devolver erro de `returns`.
export default {
  id: "A",
  title: "Marcar horario como equipe + queries de leitura (returns validados pelo runtime)",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const start = localAt(2, 10);
    const day = localDateOf(start);
    const booked = t.call(
      "schedulingMutations:bookAppointment",
      { organizationId: org, serviceId: s.serviceId, startTime: start, contactId: s.contactId, leadId: s.leadId, conversationId: s.conversationId, resourceIds: [s.roomA], notes: "nota interna" },
      { as: s.edit },
    );
    t.eq(booked.appointmentIds.length, 1, "um agendamento criado");
    t.expect(booked.created === true, "created=true");
    const apptId = booked.appointmentIds[0];

    const dayView = t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, { as: s.edit });
    t.expect(dayView.enabled && dayView.appointments.some((a) => a._id === apptId), "listAgendaDay traz o agendamento");
    const dayOwn = t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, { as: s.viewOwn });
    t.expect(dayOwn.enabled, "listAgendaDay como view_own responde");
    t.expect(dayOwn.appointments.every((a) => a._id !== apptId) && dayOwn.busy.length >= 1, "view_own nao ve o agendamento alheio, so a ocupacao anonima");

    const appt = t.call("scheduling:getAppointment", { appointmentId: apptId }, { as: s.edit });
    t.expect(appt && appt.appointment._id === apptId && appt.appointment.status === "scheduled" && appt.canEdit === true, "getAppointment: status scheduled");
    const noPerm = t.try("scheduling:getAppointment", { appointmentId: apptId }, { as: s.none });
    t.expect(noPerm.ok, "getAppointment sem permissao nao lanca (devolve null)");
    t.note(`getAppointment sem permissao: ${JSON.stringify(noPerm.value)?.slice(0, 60)}`);

    const today = localDateOf(Date.now());
    t.call("scheduling:listTodayAppointments", { organizationId: org, localDate: today }, { as: s.edit });
    t.call("scheduling:listTodayAppointments", { organizationId: org, localDate: day, fromTime: start - 3600_000 }, { as: s.viewAll });
    const pending = t.call("scheduling:listPending", { organizationId: org, now: Date.now() }, { as: s.edit });
    t.expect(pending.enabled === true, "listPending enabled");

    const range = { organizationId: org, fromLocalDate: day, toLocalDate: day };
    t.call("scheduling:listAgendaRange", range, { as: s.edit });
    t.call("scheduling:listAgendaAppointments", range, { as: s.edit });
    t.call("scheduling:listClosedDays", range, { as: s.edit });
    t.call("scheduling:listForContact", { contactId: s.contactId, now: Date.now() }, { as: s.edit });
    t.call("scheduling:listForLead", { leadId: s.leadId, now: Date.now() }, { as: s.edit });
    t.call("scheduling:listForConversation", { conversationId: s.conversationId, now: Date.now() }, { as: s.edit });
    const slots = t.call("scheduling:findSlots", { organizationId: org, serviceId: s.serviceId, fromLocalDate: day, now: Date.now(), limit: 5 }, { as: s.edit });
    t.expect(Array.isArray(slots.slots), "findSlots devolve slots");
    const prev = t.call("schedulingMutations:previewBooking", { organizationId: org, serviceId: s.serviceId, startTime: localAt(3, 11), resourceIds: [s.roomA] }, { as: s.edit });
    t.expect(prev.ok === true, "previewBooking ok");

    // Quem nao tem agenda: leitura vazia/recusa, nunca erro de validator.
    const none = t.try("scheduling:listAgendaDay", { organizationId: org, localDate: day }, { as: s.none });
    t.note(`listAgendaDay sem permissao: ${none.ok ? "vazio (enabled=" + none.value.enabled + ")" : "recusado"}`);
  },
};
