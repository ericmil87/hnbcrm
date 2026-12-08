import { localAt } from "../lib.mjs";

// G. Exclusao de contato com agendamento futuro. O PR #220 (regra de produto para contato com agendamento futuro)
//    nao esta neste ramo: o cenario fica escrito e PULADO por padrao. `--only G` roda e mostra o comportamento ATUAL
//    (cascata LGPD: o agendamento fica, perde contactId/contactName/guestName/notes/cancelReason).
export default {
  id: "G",
  title: "Excluir contato com agendamento futuro (cascata LGPD / regra do PR #220)",
  skip: "PR #220 ainda nao esta em feat/agenda-v2-melhorias; rode com --only G para ver o comportamento atual",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    // Contato SEM lead (deleteContact recusa contato com lead).
    const contactId = t.call("contacts:createContact", { organizationId: org, firstName: "Para Excluir" }, { as: s.admin });
    const booked = t.call(
      "schedulingMutations:bookAppointment",
      { organizationId: org, serviceId: s.serviceId, startTime: localAt(4, 10), contactId, resourceIds: [s.roomA], notes: "nota com dado pessoal" },
      { as: s.edit },
    );
    const apptId = booked.appointmentIds[0];
    t.call("contacts:deleteContact", { contactId }, { as: s.admin });
    t.sleep(3000); // cascata agendada
    const after = t.call("scheduling:getAppointment", { appointmentId: apptId }, { as: s.edit });
    const a = after.appointment;
    t.expect(!a.contactId && !a.contactName && !a.notes, "agendamento perdeu contactId/contactName/notes");
    t.expect(a.status === "scheduled", "agendamento continua ativo (comportamento atual)");
  },
};
