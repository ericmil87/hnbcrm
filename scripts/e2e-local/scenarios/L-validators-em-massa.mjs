import { localAt, localDateOf } from "../lib.mjs";
import { HOUR, aiBook, apptOf, assertNoFailed, settle } from "../helpers.mjs";

// L. Validators de retorno em massa: o convex-test NAO valida `returns`; o runtime real valida. Povoa uma org com os estados
//    "exoticos" dos cenarios H-K (pedido vencido, avisos novos, fechamento, conflito, grupo, cancelado por exclusao de contato,
//    IA marcou sozinha) e chama TODA query/mutation publica de scheduling*.ts / notifications.ts / notificationPreferences.ts.
export default {
  id: "L",
  title: "Validators de retorno em massa: toda funcao publica da agenda/notificacoes, como admin, view_own, restrito e sem agenda",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const x = t.call("e2eLocalSeed:seedAgenda", { organizationId: org, memberScope: true });
    t.call("e2eLocalSeed:seedAiOn", { organizationId: org, adminMemberId: s.admin.memberId, aiMemberId: x.aiMemberId });
    const by = (m) => ({ as: m });
    const day = localDateOf(localAt(3, 10));
    const from = localDateOf(localAt(0, 10));
    const to = localDateOf(localAt(9, 10));
    const start = (d, h) => localAt(d, h);

    // ---------- povoar ----------
    t.call("schedulingConfig:updateSettings", { organizationId: org, patch: { ai: { book: "auto", firstVisitNeedsApproval: false, maxAiBookingsPerOrgPerDay: 1 }, approval: { holdHours: 24 } }, aiAutoAck: true }, by(s.admin));
    const extra = t.call("e2eLocalSeed:seedClients", { organizationId: org, count: 2, prefix: "Extra" });
    // pedidos pendentes da IA (viram vencidos) para 2 clientes, servico Massagem casal (sala dupla) para nao colidir
    const pend = (c, h) => aiBook(t, s, x, { serviceId: x.svcDupla, resourceIds: [x.rDupla], startTime: start(4, h), contactId: c.contactId, leadId: c.leadId, conversationId: c.conversationId, initialStatus: "pending_approval" });
    const pA = pend(x.clientX, 9);
    const pB = pend(x.clientE, 10);
    t.call("schedulingJobs:internalOutcomePendingOrg", { organizationId: org, now: Date.now() + 25 * HOUR });
    settle(t);
    t.eq(apptOf(t, pA.appointmentId).needsAttention?.code, "proposal_expired", "pedido vencido povoado");
    // IA marca sozinha (1 ate o teto) e a 2a vira pendente por teto
    const viaTools = (c) => {
      const base = { organizationId: org, agentMemberId: x.aiMemberId, conversationId: c.conversationId };
      const f = t.call("schedulingAi:internalFindAvailableTimes", { ...base, argsJson: JSON.stringify({ service: "Corte", dateRef: localDateOf(localAt(5, 10)) }) });
      const code = (f.result.resultado?.match(/^(h\d+) — /m) ?? [])[1];
      if (!code) return null;
      t.call("e2eLocalSeed:seedOffersShownAndAnswered", { conversationId: c.conversationId });
      return t.call("schedulingAi:internalBookOfferedTime", { ...base, argsJson: JSON.stringify({ offer: code }) });
    };
    viaTools(extra[0]);
    viaTools(extra[1]);
    // equipe: marcar (aviso ao profissional), grupo, remarcar, cancelar, fechar recurso -> conflito
    const book = (extraArgs) => t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: x.svcPro, startTime: start(3, 10), contactId: s.contactId, resourceIds: [x.rAna], allowResourceFallback: false, ...extraArgs }, by(s.admin));
    const one = book({});
    const moved = t.call("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: one.appointmentIds[0], startTime: start(3, 11) }, by(s.admin));
    const toCancel = book({ startTime: start(3, 14), contactId: x.clientE.contactId, leadId: x.clientE.leadId });
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: toCancel.appointmentIds[0], reason: "teste" }, by(s.admin));
    const grp = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: x.svcPro, startTime: start(3, 16), contactId: x.clientX.contactId, leadId: x.clientX.leadId, resourceIds: [x.rAna], allowResourceFallback: false, companions: [{ guestName: "Acompanhante", resourceIds: [x.rBeto] }] }, by(s.admin));
    const forClosure = book({ startTime: start(3, 9), resourceIds: [x.rBeto], contactId: x.clientE.contactId, leadId: x.clientE.leadId });
    const closure = { organizationId: org, resourceId: x.rBeto, fromLocalDate: day, reasonCode: "other", reason: "Folga" };
    const prev = t.call("schedulingExceptions:previewResourceClosure", closure, by(s.admin));
    const done = t.call("schedulingExceptions:setResourceClosure", { ...closure, acceptAffected: true, expectedAffected: prev.affected }, by(s.admin));
    t.waitFor(() => { const r = t.call("schedulingExceptions:getClosureRun", { organizationId: org, runId: done.runId }, by(s.admin)); return r && r.status !== "running"; }, { what: "lote de fechamento" });
    // cancelado por exclusao de contato
    const gone = t.call("contacts:createContact", { organizationId: org, firstName: "Para Excluir" }, by(s.admin));
    const goneAppt = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: x.svcDupla, startTime: start(6, 10), contactId: gone, resourceIds: [x.rDupla] }, by(s.admin)).appointmentIds[0];
    t.call("contacts:deleteContact", { contactId: gone }, by(s.admin));
    t.waitFor(() => apptOf(t, goneAppt).status === "cancelled", { what: "cascata do contato" });
    settle(t);
    const allAppts = t.call("e2eLocalSeed:rawAppointments", { organizationId: org });
    const conflictAppt = allAppts.find((a) => a._id === forClosure.appointmentIds[0]);
    t.note(`povoado: ${allAppts.length} agendamentos (${[...new Set(allAppts.map((a) => a.status))].join(",")}); notificacoes: ${[...new Set(t.call("e2eLocalSeed:rawNotifications", { organizationId: org }).map((n) => n.type))].join(",")}`);

    // ---------- chamar tudo ----------
    const callers = { admin: s.admin, edit: s.edit, viewOwn: s.viewOwn, restritaE: x.editorE, pat: x.pat, ana: x.ana, none: s.none };
    const log = []; // { fn, who, ok, detail }
    const call = (fn, args, who = Object.keys(callers)) => {
      for (const w of who) {
        const r = t.try(fn, args, by(callers[w]));
        log.push({ fn, who: w, ok: r.ok, detail: r.ok ? "" : `${w}: ` + (r.error.match(/Uncaught (?:\w*Error: )?([^\n]{0,110})/)?.[1] ?? r.error.replace(/\[Request ID: \w+\]/g, "").split("\n").filter(Boolean).slice(0, 3).join(" ").slice(0, 110)) });
      }
    };
    const now = Date.now();
    const anyAppt = [one.appointmentIds[0], moved.appointmentId, grp.appointmentIds[0], grp.appointmentIds[1], pA.appointmentId, forClosure.appointmentIds[0], goneAppt, toCancel.appointmentIds[0], ...Object.values(extra).map(() => null)].filter(Boolean);

    // scheduling.ts
    call("scheduling:listTodayAppointments", { organizationId: org, localDate: day });
    call("scheduling:listTodayAppointments", { organizationId: org, localDate: day, fromTime: now });
    call("scheduling:listAgendaDay", { organizationId: org, localDate: day });
    call("scheduling:listAgendaDay", { organizationId: org, localDate: localDateOf(localAt(4, 10)) });
    call("scheduling:listAgendaRange", { organizationId: org, fromLocalDate: from, toLocalDate: to });
    call("scheduling:listAgendaAppointments", { organizationId: org, fromLocalDate: from, toLocalDate: to });
    for (const status of ["pending_approval", "scheduled", "cancelled", "rescheduled"]) call("scheduling:listAgendaAppointments", { organizationId: org, fromLocalDate: from, toLocalDate: to, status });
    call("scheduling:listClosedDays", { organizationId: org, fromLocalDate: from, toLocalDate: to });
    for (const id of anyAppt) { call("scheduling:getAppointment", { appointmentId: id }); call("scheduling:getAppointmentContactPhone", { appointmentId: id }, ["admin", "restritaE", "pat"]); }
    call("scheduling:listForContact", { contactId: s.contactId, now });
    call("scheduling:listForContact", { contactId: x.clientX.contactId, now });
    call("scheduling:listForLead", { leadId: s.leadId, now });
    call("scheduling:listForLead", { leadId: x.clientE.leadId, now });
    call("scheduling:listForConversation", { conversationId: s.conversationId, now });
    call("scheduling:listForConversation", { conversationId: x.clientX.conversationId, now });
    call("scheduling:listPending", { organizationId: org, now });
    call("scheduling:findSlots", { organizationId: org, serviceId: x.svcPro, fromLocalDate: day, now });
    call("scheduling:findSlots", { organizationId: org, serviceId: x.svcDupla, fromLocalDate: day, toLocalDate: to, partySize: 2, audience: "staff", period: "manha", now, limit: 5 });
    call("scheduling:findSlots", { organizationId: org, serviceId: x.svcPro, fromLocalDate: day, rescheduleAppointmentId: one.appointmentIds[0], now });
    // schedulingConfig.ts (queries)
    call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: from });
    for (const templateKey of ["clinic", "solo", "barber", "consulting", "nope"]) call("schedulingConfig:previewTemplate", { organizationId: org, templateKey }, ["admin", "viewOwn"]);
    call("schedulingConfig:previewSuggestions", { organizationId: org, serviceId: x.svcPro, localDate: day, now }, ["admin", "viewOwn"]);
    call("schedulingConfig:previewSuggestions", { organizationId: org, serviceId: x.svcPro, localDate: day, now, mode: "restrict", audience: "public", minOffer: 2 }, ["admin"]);
    // schedulingExceptions.ts (queries)
    call("schedulingExceptions:getClosureRun", { organizationId: org, runId: done.runId });
    call("schedulingExceptions:listClosureRuns", { organizationId: org });
    call("schedulingExceptions:listClosureRuns", { organizationId: org, limit: 3 }, ["admin"]);
    // schedulingInterpret.ts (query)
    call("schedulingInterpret:listOpenForConversation", { organizationId: org, conversationId: s.conversationId, now: Math.floor(now / HOUR) * HOUR });
    call("schedulingInterpret:listOpenForConversation", { organizationId: org, conversationId: x.clientX.conversationId, now: Math.floor(now / HOUR) * HOUR });
    // notifications.ts / notificationPreferences.ts (queries)
    const page = { numItems: 50, cursor: null };
    call("notifications:list", { organizationId: org, paginationOpts: page });
    call("notifications:list", { organizationId: org, paginationOpts: page, unreadOnly: true });
    for (const group of ["atendimento", "tarefas", "grupos", "campanhas", "sistema"]) call("notifications:list", { organizationId: org, paginationOpts: { numItems: 5, cursor: null }, group });
    call("notifications:unreadCount", { organizationId: org });
    call("notifications:unreadSummary", { organizationId: org });
    call("notifications:unreadCountsByUser", {});
    call("notificationPreferences:getMyPreferences", { organizationId: org });
    call("notificationPreferences:getMyEffectivePreferences", { organizationId: org });
    call("notificationPreferences:getMemberPreferences", { organizationId: org, teamMemberId: x.ana.memberId }, ["admin", "viewOwn"]);

    // ---------- mutations (efeitos seguros) ----------
    // leitura-simulacao
    call("schedulingMutations:previewBooking", { organizationId: org, serviceId: x.svcPro, startTime: start(7, 10), resourceIds: [x.rAna] }, ["admin", "restritaE", "viewOwn"]);
    call("schedulingMutations:previewBooking", { organizationId: org, serviceId: x.svcPro, startTime: start(7, 11), rescheduleAppointmentId: one.appointmentIds[0] }, ["admin", "restritaE"]);
    call("schedulingExceptions:previewResourceClosure", { organizationId: org, resourceId: x.rAna, fromLocalDate: day }, ["admin", "restritaE", "pat"]);
    call("schedulingExceptions:previewResourceClosure", { organizationId: org, fromLocalDate: day }, ["admin", "restritaE"]);
    call("schedulingExceptions:removeResourceClosure", { organizationId: org, resourceId: x.rAna, fromLocalDate: day, mode: "preview" }, ["admin", "restritaE"]);
    // atos sobre agendamento vivo/vencido/cancelado (resultado esperado: sucesso ou recusa de regra, nunca erro de validator)
    call("schedulingMutations:setAppointmentStatus", { organizationId: org, appointmentId: one.appointmentIds[0] === moved.appointmentId ? grp.appointmentIds[1] : moved.appointmentId, to: "confirmed" }, ["admin"]);
    call("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: moved.appointmentId }, ["admin"]);
    call("schedulingMutations:setAppointmentStatus", { organizationId: org, appointmentId: pA.appointmentId, to: "scheduled" }, ["admin"]); // vencido: recusa esperada
    call("schedulingMutations:reassignResources", { organizationId: org, appointmentId: grp.appointmentIds[0], resourceIds: [x.rBeto] }, ["admin"]);
    call("schedulingMutations:reassignResources", { organizationId: org, appointmentId: pA.appointmentId, resourceIds: [x.rDupla] }, ["admin"]); // vencido: recusa esperada
    call("schedulingMutations:undoBooking", { organizationId: org, appointmentIds: [goneAppt] }, ["admin"]); // cancelado por exclusao: recusa
    call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: pB.appointmentId }, ["admin"]);
    call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: conflictAppt._id, cancelledBy: "client" }, ["restritaE"]);
    call("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: pB.appointmentId }, ["admin"]);
    // conflito / sugestoes / interpretacao (ids inexistentes: recusa de regra esperada)
    const cf = t.call("e2eLocalSeed:seedConflict", { organizationId: org, appointmentId: grp.appointmentIds[0], resourceId: x.rAna, localDate: day });
    call("schedulingExceptions:resolveConflict", { organizationId: org, conflictId: cf, action: { type: "manual", note: "ok" } }, ["viewOwn", "admin"]);
    call("schedulingExceptions:removeResourceClosure", { organizationId: org, resourceId: x.rBeto, fromLocalDate: day }, ["admin"]);
    call("schedulingInterpret:undoHumanConfirmBooking", { organizationId: org, appointmentId: moved.appointmentId }, ["admin"]);
    // configuracao (so gestor; os outros: recusa de permissao)
    const svcName = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: from }, by(s.admin)).services.find((v) => v._id === x.svcPro).name;
    call("schedulingConfig:updateSettings", { organizationId: org, patch: { gridMinutes: 30 } }, ["admin", "viewOwn"]);
    call("schedulingConfig:upsertService", { organizationId: org, serviceId: x.svcPro, name: svcName }, ["admin", "viewOwn"]);
    call("schedulingConfig:archiveService", { organizationId: org, serviceId: x.svcDupla, acceptFuture: true }, ["admin"]);
    call("schedulingConfig:reactivateService", { organizationId: org, serviceId: x.svcDupla }, ["admin"]);
    call("schedulingConfig:upsertResource", { organizationId: org, resourceId: x.rFree, name: "Profissional sem login" }, ["admin", "viewOwn"]);
    call("schedulingConfig:archiveResource", { organizationId: org, resourceId: x.rFree, acceptFuture: true }, ["admin"]);
    call("schedulingConfig:reactivateResource", { organizationId: org, resourceId: x.rFree }, ["admin"]);
    call("schedulingConfig:applyTemplate", { organizationId: org, templateKey: "solo" }, ["viewOwn", "admin"]);
    // notificacoes (do proprio membro)
    const bell = (m) => t.call("notifications:list", { organizationId: org, paginationOpts: page }, by(m)).page;
    const mine = bell(x.ana);
    t.expect(mine.length > 0, "Ana tem notificacoes");
    call("notifications:markRead", { organizationId: org, notificationId: mine[0]._id }, ["ana"]);
    call("notifications:markUnread", { organizationId: org, notificationId: mine[0]._id }, ["ana"]);
    call("notifications:markSeen", { organizationId: org }, ["ana", "admin"]);
    call("notifications:markAllRead", { organizationId: org }, ["ana"]);
    call("notifications:markAllRead", { organizationId: org, group: "atendimento" }, ["admin"]);
    call("notificationPreferences:setPreset", { organizationId: org, preset: "mine" }, ["ana"]);
    call("notificationPreferences:setPreset", { organizationId: org, preset: "all" }, ["ana"]);
    call("notificationPreferences:setChannelPref", { organizationId: org, channel: "push", flag: "agendaChanged", enabled: false }, ["ana"]);
    call("notificationPreferences:setChannelPref", { organizationId: org, channel: "telegram", flag: "agendaAiBooked", enabled: false }, ["ana"]);
    call("notificationPreferences:pauseFor", { organizationId: org, mode: "1h" }, ["ana"]);
    call("notificationPreferences:resume", { organizationId: org }, ["ana"]);
    call("notificationPreferences:setQuietHours", { organizationId: org, enabled: true, start: "22:00", end: "07:00", timeZone: "America/Sao_Paulo" }, ["ana"]);
    call("notificationPreferences:setUrgentBypass", { organizationId: org, urgentBypass: true }, ["ana"]);
    call("notificationPreferences:setShowPreview", { organizationId: org, showPreview: false }, ["ana"]);
    call("notificationPreferences:updateMyPreferences", { organizationId: org, agendaActivity: true, agendaApproval: true }, ["ana"]);
    call("notificationPreferences:applyToAllMyOrgs", { sourceOrganizationId: org }, ["ana"]);
    // depois de mexer em preferencias, as telas seguem validando
    call("notificationPreferences:getMyEffectivePreferences", { organizationId: org }, ["ana"]);
    call("notificationPreferences:getMyPreferences", { organizationId: org }, ["ana"]);
    call("notifications:unreadSummary", { organizationId: org }, ["ana"]);

    // ---------- relatorio ----------
    const byFn = new Map();
    for (const e of log) {
      const r = byFn.get(e.fn) ?? { ok: 0, refused: new Map() };
      if (e.ok) r.ok++; else r.refused.set(e.detail || "erro", (r.refused.get(e.detail || "erro") ?? 0) + 1);
      byFn.set(e.fn, r);
    }
    for (const [fn, r] of byFn) t.note(`${fn}: ok=${r.ok}${r.refused.size ? ` recusas=[${[...r.refused].map(([m, n]) => `${n}x ${m}`).join(" | ")}]` : ""}`);
    t.note(`TOTAL: ${log.length} chamadas em ${byFn.size} funcoes distintas`);
    // Toda funcao publica relevante foi chamada ao menos uma vez com sucesso (ou recusa de regra legitima).
    for (const [fn, r] of byFn) t.expect(r.ok > 0 || [...r.refused.keys()].length > 0, `${fn} sem resultado`);
    t.eq(t.runtimeErrors.length, 0, `nenhum erro de runtime (Returns/ArgumentValidation...): ${JSON.stringify(t.runtimeErrors.slice(0, 3))}`);
    assertNoFailed(t);
  },
};
