import { localAt, localDateOf } from "../lib.mjs";
import { apptOf, assertNoFailed, notes, settle } from "../helpers.mjs";

// I. Aviso ao profissional (#230): appointment_changed_by_other + preferencia agendaChanged.
export default {
  id: "I",
  title: "Aviso ao profissional (#230): marcar/remarcar/cancelar por outro avisa 1x, sem dado do cliente; trocar profissional; desfazer; grupo; lote; preferencia",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const x = t.call("e2eLocalSeed:seedAgenda", { organizationId: org, memberScope: false });
    const by = (m) => ({ as: m });
    const changed = () => notes(t, org, "appointment_changed_by_other");
    const forM = (m) => changed().filter((n) => n.memberId === m.memberId);
    const clear = () => t.call("e2eLocalSeed:clearNotifications", { organizationId: org });
    const kinds = (m) => forM(m).map((n) => n.data?.change).sort();
    const book = (as, extra = {}) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: x.svcPro, startTime: localAt(3, 10), contactId: s.contactId, resourceIds: [x.rAna], allowResourceFallback: false, ...extra }, by(as));
    const hhmm = (ms, tz = "America/Sao_Paulo") => new Intl.DateTimeFormat("pt-BR", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(ms));

    // 1. Marcar por OUTRO membro (edit): Ana recebe 1 aviso com servico e horario, sem nome/telefone do cliente.
    const b1 = book(s.edit);
    const id1 = b1.appointmentIds[0];
    let n = forM(x.ana);
    t.eq(n.length, 1, "Ana recebe 1 aviso ao ser marcada por outro");
    t.eq(n[0].data?.change, "booked", "change=booked");
    t.expect(/Corte/.test(n[0].title) && new RegExp(hhmm(localAt(3, 10))).test(n[0].title), `titulo com servico e horario: ${n[0].title}`);
    t.expect(/Editor E2E/.test(n[0].title), `titulo diz quem fez: ${n[0].title}`);
    t.expect(!/Cliente E2E|@|\+55|\d{8,}/.test(JSON.stringify([n[0].title, n[0].body])), "sem nome/telefone do cliente no texto");
    t.eq(n[0].data?.appointmentId, id1, "data.appointmentId aponta o agendamento");
    t.eq(forM(x.beto).length + forM(s.edit).length, 0, "ninguem mais recebe");

    // 2. O proprio profissional agindo nao se avisa.
    const b2 = book(x.ana, { startTime: localAt(3, 12) });
    t.eq(forM(x.ana).length, 1, "Ana marcando para si nao gera aviso");
    const r2 = t.call("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: b2.appointmentIds[0], startTime: localAt(3, 13) }, by(x.ana));
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: r2.appointmentId }, by(x.ana));
    t.eq(forM(x.ana).length, 1, "Ana remarcando/cancelando o proprio nao gera aviso");

    // 3. Remarcar por outro: "de ... para ...".
    clear();
    const r1 = t.call("schedulingMutations:rescheduleAppointment", { organizationId: org, appointmentId: id1, startTime: localAt(3, 15) }, by(s.edit));
    n = forM(x.ana);
    t.eq(n.map((m) => m.data?.change), ["rescheduled"], "remarcar: 1 aviso rescheduled");
    t.expect(new RegExp(hhmm(localAt(3, 10))).test(n[0].title) && new RegExp(hhmm(localAt(3, 15))).test(n[0].title), `remarcar cita horario antigo e novo: ${n[0].title}`);
    const id2 = r1.appointmentId;

    // 4. Cancelar por outro (e desfazer o cancelamento = aviso da volta).
    clear();
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: id2, reason: "cliente pediu" }, by(s.edit));
    t.eq(kinds(x.ana), ["cancelled"], "cancelar: 1 aviso cancelled");
    t.expect(!/cliente pediu/.test(JSON.stringify(forM(x.ana))), "motivo do cancelamento (dado do cliente) nao vai no aviso");
    t.call("schedulingMutations:undoAppointmentStatus", { organizationId: org, appointmentId: id2 }, by(s.edit));
    t.eq(kinds(x.ana), ["cancelled", "reinstated"], "desfazer o cancelamento avisa a volta");

    // 5. Trocar so o profissional (reassignResources): quem saiu e quem entrou; mesma hora.
    clear();
    t.call("schedulingMutations:reassignResources", { organizationId: org, appointmentId: id2, resourceIds: [x.rBeto] }, by(s.edit));
    t.eq(kinds(x.ana), ["moved_out"], "Ana (saiu) recebe moved_out");
    t.eq(kinds(x.beto), ["moved_in"], "Beto (entrou) recebe moved_in");
    t.expect(/tirou da sua agenda/.test(forM(x.ana)[0].title) && /passou para a sua agenda/.test(forM(x.beto)[0].title), "textos de saida e entrada");
    // Mesmo profissional de novo: ninguem e avisado.
    clear();
    t.call("schedulingMutations:reassignResources", { organizationId: org, appointmentId: id2, resourceIds: [x.rBeto] }, by(s.edit));
    t.eq(changed().length, 0, "reassign para o mesmo profissional nao avisa");

    // 6. Desfazer a marcacao de outro.
    clear();
    const b3 = book(s.edit, { startTime: localAt(4, 9) });
    t.eq(kinds(x.ana), ["booked"], "marcou: booked");
    t.call("schedulingMutations:undoBooking", { organizationId: org, appointmentIds: b3.appointmentIds }, by(s.edit));
    t.eq(kinds(x.ana), ["booked", "undone"], "desfazer a marcacao: undone");

    // 7. Grupo = um aviso por profissional (titular Ana, acompanhante Beto).
    clear();
    const grp = t.call("schedulingMutations:bookAppointment", {
      organizationId: org, serviceId: x.svcPro, startTime: localAt(4, 14), contactId: s.contactId, resourceIds: [x.rAna], allowResourceFallback: false,
      companions: [{ guestName: "Acompanhante", resourceIds: [x.rBeto] }],
    }, by(s.edit));
    t.eq(grp.appointmentIds.length, 2, "grupo de 2");
    t.eq(kinds(x.ana), ["booked"], "grupo: Ana 1 aviso");
    t.eq(kinds(x.beto), ["booked"], "grupo: Beto 1 aviso");
    t.expect(/Grupo de 2 pessoas/.test(forM(x.ana)[0].body), `corpo cita o grupo: ${forM(x.ana)[0].body}`);

    // 8. Fechar o recurso em lote NAO avisa por este tipo (vira conflito) e resolver o conflito tambem nao.
    clear();
    const day = localDateOf(localAt(3, 15));
    const closure = { organizationId: org, resourceId: x.rBeto, fromLocalDate: day, reasonCode: "other", reason: "Folga" };
    const prev = t.call("schedulingExceptions:previewResourceClosure", closure, by(s.admin));
    t.expect(prev.affected >= 1, `fechar Beto afeta o agendamento do dia (${prev.affected})`);
    const done = t.call("schedulingExceptions:setResourceClosure", { ...closure, acceptAffected: true, expectedAffected: prev.affected }, by(s.admin));
    t.waitFor(() => { const r = t.call("schedulingExceptions:getClosureRun", { organizationId: org, runId: done.runId }, by(s.admin)); return r && r.status !== "running"; }, { what: "lote de fechamento" });
    t.eq(changed().length, 0, "fechamento em lote nao gera appointment_changed_by_other");
    const detail = t.call("scheduling:getAppointment", { appointmentId: id2 }, by(s.admin));
    const conflict = detail.openConflicts[0];
    t.expect(conflict, "fechar pessoa deixa conflito aberto");
    t.call("schedulingExceptions:resolveConflict", { organizationId: org, conflictId: conflict._id, action: { type: "manual", note: "tratado" } }, by(s.admin));
    t.eq(changed().length, 0, "resolver conflito nao avisa");

    // 9. Preferencia agendaChanged desligada no push/Telegram: o sino segue, nada sai por canal externo.
    for (const channel of ["push", "telegram"]) t.call("notificationPreferences:setChannelPref", { organizationId: org, channel, flag: "agendaChanged", enabled: false }, by(x.ana));
    const eff = t.call("notificationPreferences:getMyEffectivePreferences", { organizationId: org }, by(x.ana));
    t.eq([eff.channels.push.agendaChanged, eff.channels.telegram.agendaChanged], [false, false], "preferencias efetivas: agendaChanged off em push e telegram");
    const sched0 = t.call("e2eLocalSeed:schedulerStats", {}).filter((r) => /telegram|webPush|push|email/i.test(r.name)).reduce((a, r) => a + r.count, 0);
    clear();
    book(s.edit, { startTime: localAt(5, 9) });
    settle(t, { ms: 1500 });
    t.eq(forM(x.ana).length, 1, "preferencia off: o aviso continua no sino");
    const sched1 = t.call("e2eLocalSeed:schedulerStats", {}).filter((r) => /telegram|webPush|push|email/i.test(r.name)).reduce((a, r) => a + r.count, 0);
    t.eq(sched1, sched0, "preferencia off: nenhuma funcao de push/telegram/e-mail agendada");
    t.note("Entrega real de push/Telegram nao e observavel local (sem VAPID/bridge): so a ausencia de agendamento e a preferencia efetiva.");

    // 10. Telas de notificacao devolvem o tipo novo sem ReturnsValidationError (para varios membros e filtros).
    for (const [who, m] of [["Ana", x.ana], ["Beto", x.beto], ["admin", s.admin]]) {
      for (const args of [{}, { unreadOnly: true }, ...["atendimento", "tarefas", "grupos", "campanhas", "sistema"].map((group) => ({ group }))]) {
        const r = t.call("notifications:list", { organizationId: org, paginationOpts: { numItems: 50, cursor: null }, ...args }, by(m));
        if (who === "Ana" && args.group === undefined && !args.unreadOnly) t.expect(r.page.some((p) => p.type === "appointment_changed_by_other"), "sino da Ana lista o tipo novo");
      }
      t.call("notifications:unreadCount", { organizationId: org }, by(m));
      t.call("notifications:unreadSummary", { organizationId: org }, by(m));
      t.call("notifications:unreadCountsByUser", {}, by(m));
      t.call("notificationPreferences:getMyPreferences", { organizationId: org }, by(m));
    }
    t.expect(apptOf(t, id2), "agendamento ainda legivel");
    assertNoFailed(t);
  },
};
