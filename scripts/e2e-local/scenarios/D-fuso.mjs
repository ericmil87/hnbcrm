import { localAt, localDateOf } from "../lib.mjs";

// D. Fuso da org: invalido recusado; valido aceito; com agendamento futuro a troca e barrada.
export default {
  id: "D",
  title: "Fuso: updateOrganization recusa invalido, aceita valido",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const as = { as: s.admin };
    const today = localDateOf(Date.now());

    t.refused("organizations:updateOrganization", { organizationId: org, settings: { timezone: "Mars/Phobos", currency: "BRL" } }, as);
    t.refused("organizations:updateOrganization", { organizationId: org, settings: { timezone: "", currency: "BRL" } }, as);
    t.refused("organizations:updateOrganization", { organizationId: org, settings: { timezone: "UTC+3", currency: "BRL" } }, as);
    // Recusado nao gravou nada: a agenda continua lendo no fuso original.
    const cfg = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: today }, as);
    t.eq(cfg.timezone, "America/Sao_Paulo", "fuso inalterado apos recusas");
    t.call("scheduling:listAgendaDay", { organizationId: org, localDate: today }, as);

    t.call("organizations:updateOrganization", { organizationId: org, settings: { timezone: "America/Manaus", currency: "BRL" } }, as);
    t.eq(t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: today }, as).timezone, "America/Manaus", "fuso valido gravado");
    t.call("scheduling:listAgendaDay", { organizationId: org, localDate: today }, as);

    // Volta ao fuso original e cria um agendamento futuro: agora trocar o fuso e barrado (mudaria o horario marcado).
    t.call("organizations:updateOrganization", { organizationId: org, settings: { timezone: "America/Sao_Paulo", currency: "BRL" } }, as);
    t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: s.serviceId, startTime: localAt(3, 10), resourceIds: [s.roomA] }, { as: s.edit });
    const err = t.refused("organizations:updateOrganization", { organizationId: org, settings: { timezone: "America/Manaus", currency: "BRL" } }, as);
    t.note(`troca com agendamento futuro: ${(err.match(/Uncaught (Error|ConvexError): (.{0,110})/) ?? [, , err.slice(0, 110)])[2]}`);
    // Mesmo fuso reenviado (sem mudanca) continua aceito.
    t.call("organizations:updateOrganization", { organizationId: org, settings: { timezone: "America/Sao_Paulo", currency: "BRL" } }, as);
  },
};
