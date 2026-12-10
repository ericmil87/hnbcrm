// Ajudantes compartilhados pelos cenarios H-L (nao e cenario: fica fora de scenarios/).
export const HOUR = 3600_000;

export const person = (m) => ({ as: m });

/** Linhas da fila do scheduler que terminaram em `failed` (qualquer funcao, qualquer org: o backend local e so nosso). */
export const failedFns = (t) => t.call("e2eLocalSeed:schedulerStats", {}).filter((r) => r.state === "failed");

/** Espera o scheduler esvaziar o que e do job/cascata (nao espera funcoes agendadas para dias depois). */
export function settle(t, { ms = 2500 } = {}) {
  t.sleep(ms);
  t.waitFor(
    () => t.call("e2eLocalSeed:schedulerStats", {}).filter((r) => /schedulingJobs|schedulingExceptions|leadCascade/.test(r.name) && (r.state === "pending" || r.state === "inProgress")).length === 0,
    { what: "o scheduler esvaziar", timeoutMs: 60_000 },
  );
}

export const notes = (t, org, type) => t.call("e2eLocalSeed:rawNotifications", { organizationId: org }).filter((n) => !type || n.type === type);
export const apptOf = (t, id) => t.call("e2eLocalSeed:rawAppointment", { id });
export const allocsOf = (t, id) => t.call("e2eLocalSeed:rawAllocations", { appointmentId: id });
export const auditsOf = (t, id) => t.call("e2eLocalSeed:rawAudits", { entityId: id });

/** Marca como a IA (internalBookAppointment). Devolve o resultado do booking (`ok`, `status`, `appointmentId`...). */
export function aiBook(t, s, x, extra = {}) {
  const r = t.call("schedulingMutations:internalBookAppointment", {
    organizationId: s.organizationId,
    serviceId: x.svcPro,
    contactId: s.contactId,
    leadId: s.leadId,
    conversationId: s.conversationId,
    resourceIds: [x.rFree],
    origin: "ai",
    actor: { type: "ai", memberId: x.aiMemberId, conversationId: extra.conversationId ?? s.conversationId },
    ...extra,
  });
  if (!r.ok) throw new Error(`aiBook recusou: ${JSON.stringify(r.violations).slice(0, 400)}`);
  return r;
}

export const human = (m) => ({ type: "human", memberId: m.memberId });

/** Termina o cenario conferindo que nada falhou na fila do scheduler. */
export function assertNoFailed(t) {
  const failed = failedFns(t);
  t.eq(failed, [], "nenhuma funcao agendada em failed");
}
