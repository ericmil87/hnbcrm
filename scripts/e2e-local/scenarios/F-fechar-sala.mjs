import { localAt, localDateOf } from "../lib.mjs";

// F. Fechar sala em dia com agendamento: previa -> commit com expectedAffected, getClosureRun, remover excecao.
export default {
  id: "F",
  title: "Fechar sala no dia com agendamento (previa, commit com expectedAffected, getClosureRun, remover)",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const as = { as: s.edit };
    const start = localAt(3, 10);
    const day = localDateOf(start);
    const booked = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: s.serviceId, startTime: start, contactId: s.contactId, resourceIds: [s.roomA], allowResourceFallback: false }, as);
    const apptId = booked.appointmentIds[0];
    const closure = { organizationId: org, resourceId: s.roomA, fromLocalDate: day, reasonCode: "maintenance", reason: "Reforma" };

    const preview = t.call("schedulingExceptions:previewResourceClosure", closure, as);
    t.eq(preview.mode, "preview", "modo preview");
    t.eq(preview.affected, 1, "previa: 1 afetado");
    t.expect(preview.items.length === 1 && preview.items[0].appointmentId === apptId, "previa lista o agendamento");
    t.eq(t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, as).exceptions.length, 0, "previa nao grava excecao");

    // Com afetados, commit exige aceite; contagem diferente da vista na previa e recusada.
    t.refused("schedulingExceptions:setResourceClosure", closure, as);
    t.refused("schedulingExceptions:setResourceClosure", { ...closure, acceptAffected: true, expectedAffected: preview.affected + 5 }, as);
    t.eq(t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, as).exceptions.length, 0, "recusas nao gravaram excecao");

    const done = t.call("schedulingExceptions:setResourceClosure", { ...closure, acceptAffected: true, expectedAffected: preview.affected }, as);
    t.eq(done.mode, "commit", "modo commit");
    t.expect(done.exceptionIds.length === 1, "uma excecao gravada");
    t.expect(done.runId, "commit devolve runId");

    const run = t.waitFor(() => {
      const r = t.call("schedulingExceptions:getClosureRun", { organizationId: org, runId: done.runId }, as);
      return r && r.status !== "running" ? r : null;
    }, { what: "o lote de fechamento terminar" });
    t.eq(run.status, "done", "getClosureRun: done");
    t.eq(run.reallocated, 1, "sala realocada para a outra sala");
    t.expect(t.call("schedulingExceptions:listClosureRuns", { organizationId: org }, as).some((r) => r._id === done.runId), "listClosureRuns inclui o run");

    const view = t.call("scheduling:getAppointment", { appointmentId: apptId }, as);
    t.expect(view.appointment.resources.some((r) => r.resourceId === s.roomB), "agendamento foi para a Sala B");
    t.expect(view.appointment.status === "scheduled", "continua scheduled (nada cancelado)");
    const dayView = t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, as);
    t.expect(dayView.exceptions.some((e) => e.resourceId === s.roomA && e.mode === "closed"), "excecao de fechamento aparece na agenda do dia");
    t.expect(t.call("scheduling:listClosedDays", { organizationId: org, fromLocalDate: day, toLocalDate: day }, as).days.length >= 1, "listClosedDays mostra o dia");

    // Marcar na sala fechada e recusado.
    t.refused("schedulingMutations:bookAppointment", { organizationId: org, serviceId: s.serviceId, startTime: localAt(3, 14), resourceIds: [s.roomA], allowResourceFallback: false }, as);

    // Remover a excecao (reabrir): nao desfaz a realocacao.
    const rm = t.call("schedulingExceptions:removeResourceClosure", { organizationId: org, resourceId: s.roomA, fromLocalDate: day }, as);
    t.eq(rm.removed, 1, "removeResourceClosure removeu 1");
    t.eq(t.call("scheduling:listAgendaDay", { organizationId: org, localDate: day }, as).exceptions.length, 0, "sem excecao depois de reabrir");
    const reopened = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: s.serviceId, startTime: localAt(3, 14), resourceIds: [s.roomA], allowResourceFallback: false }, as);
    t.expect(reopened.created, "sala reaberta volta a aceitar marcacao");

    // Fechar a ORG inteira exige manage.
    t.refused("schedulingExceptions:previewResourceClosure", { organizationId: org, fromLocalDate: day }, as);
    t.call("schedulingExceptions:previewResourceClosure", { organizationId: org, fromLocalDate: day }, { as: s.admin });
  },
};
