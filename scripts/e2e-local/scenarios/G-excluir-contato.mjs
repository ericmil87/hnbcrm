import { localAt, localDateOf } from "../lib.mjs";

// G. Excluir contato com agendamento futuro (PR #220): futuros cancelados PELA PORTA, ator sistema, razao `contact_deleted`,
//    nao desfazivel, acompanhantes do grupo cancelados junto e sem dado pessoal; passado fica como historico anonimo.
export default {
  id: "G",
  title: "Excluir contato com agendamento futuro (#220: cancela pela porta, contact_deleted, nao desfazivel, grupo junto)",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const x = t.call("e2eLocalSeed:seedAgenda", { organizationId: org, memberScope: false });
    const asEdit = { as: s.edit };
    const apptOf = (id) => t.call("e2eLocalSeed:rawAppointment", { id });
    const auditsOf = (id) => t.call("e2eLocalSeed:rawAudits", { entityId: id });

    // Contato SEM lead (deleteContact recusa contato com lead).
    const contactId = t.call("contacts:createContact", { organizationId: org, firstName: "Para Excluir" }, { as: s.admin });
    const solo = t.call(
      "schedulingMutations:bookAppointment",
      { organizationId: org, serviceId: s.serviceId, startTime: localAt(4, 10), contactId, resourceIds: [s.roomA], notes: "nota com dado pessoal" },
      asEdit,
    ).appointmentIds[0];
    // Grupo: titular (contato) + acompanhante com nome; sala dupla capacidade 2.
    const grp = t.call(
      "schedulingMutations:bookAppointment",
      { organizationId: org, serviceId: x.svcDupla, startTime: localAt(5, 10), contactId, resourceIds: [x.rDupla], notes: "nota do titular", companions: [{ guestName: "Carla Acompanhante", resourceIds: [x.rDupla] }] },
      asEdit,
    );
    t.eq(grp.appointmentIds.length, 2, "grupo de 2 criado");
    const [titular, companion] = grp.appointmentIds;
    // Passado (historico): status scheduled mas ja iniciado.
    t.call("e2eLocalSeed:seedPastAppointments", { organizationId: org, serviceId: s.serviceId, resourceId: s.roomB, contactId, status: "scheduled", count: 1, startTime: localAt(-2, 9), localDate: localDateOf(localAt(-2, 9)) });
    t.call("e2eLocalSeed:clearNotifications", { organizationId: org });

    t.call("contacts:deleteContact", { contactId }, { as: s.admin });
    const all = () => t.call("e2eLocalSeed:rawAppointments", { organizationId: org });
    t.waitFor(() => [solo, titular, companion].every((id) => all().find((a) => a._id === id)?.status === "cancelled"), { what: "a cascata cancelar os 3 futuros" });
    t.sleep(1500);

    for (const id of [solo, titular, companion]) {
      const a = apptOf(id);
      t.eq(a.status, "cancelled", `${id}: cancelado`);
      t.eq(a.cancelledByClass, "system", `${id}: cancelado como sistema`);
      t.expect(!a.contactId && !a.contactName && !a.notes && !a.cancelReason && !a.guestName, `${id}: sem dado pessoal`);
      t.eq(t.call("e2eLocalSeed:rawAllocations", { appointmentId: id }).length, 0, `${id}: alocacao solta`);
      const audit = auditsOf(id).find((l) => l.metadata?.reasonCode === "contact_deleted");
      t.expect(audit, `${id}: auditoria com reasonCode contact_deleted`);
      t.eq(audit.actorType, "system", `${id}: ator de auditoria = sistema`);
      t.expect(/cliente exclu/i.test(audit.description), `${id}: descricao cita cliente excluido (${audit.description})`);
      t.eq(auditsOf(id).filter((l) => l.metadata?.reasonCode === "contact_deleted").length, 1, `${id}: so um cancelamento auditado`);
    }
    // Historico (passado) nao e cancelado, so anonimizado.
    const past = all().find((a) => a.startTime < Date.now() && a.resources?.[0]?.resourceId === s.roomB);
    t.expect(past && past.status === "scheduled" && !past.contactId && !past.contactName, "passado segue como historico anonimo");

    // Nao desfazivel: nem pelo toast de marcacao nem pelo desfazer de status.
    t.refused("schedulingMutations:undoBooking", { organizationId: org, appointmentIds: [solo] }, asEdit);
    t.refused("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: solo }, asEdit);
    t.refused("schedulingMutations:undoBooking", { organizationId: org, appointmentIds: [titular, companion] }, asEdit);
    t.eq(apptOf(solo).status, "cancelled", "continua cancelado apos tentativas de desfazer");

    // A vaga voltou: outro cliente marca o mesmo horario.
    const again = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: s.serviceId, startTime: localAt(4, 10), contactId: s.contactId, resourceIds: [s.roomA], allowResourceFallback: false }, asEdit);
    t.eq(again.created, true, "vaga reaproveitavel");
    // Nenhuma mensagem/aviso de "cancelou" ao profissional/cliente por esta cascata.
    const types = t.call("e2eLocalSeed:rawNotifications", { organizationId: org }).map((n) => n.type);
    t.expect(!types.includes("appointment_changed_by_other"), `cascata nao gera appointment_changed_by_other (${types})`);
    const sched = t.call("e2eLocalSeed:schedulerStats", {});
    t.eq(sched.filter((r) => r.state === "failed"), [], "nenhuma funcao agendada em failed");
  },
};
