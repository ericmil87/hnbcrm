import { localAt, localDateOf } from "../lib.mjs";
import { HOUR, aiBook, allocsOf, apptOf, assertNoFailed, auditsOf, notes, settle } from "../helpers.mjs";

// H. Prazo do pedido sem resposta (#228): approval.holdHours, vencimento pela passada horaria, vaga solta, aviso 1x, idempotencia.
export default {
  id: "H",
  title: "Prazo do pedido (#228): holdHours validado, vence pela passada horaria, solta a vaga, aviso 1x, grupo junto",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const x = t.call("e2eLocalSeed:seedAgenda", { organizationId: org, memberScope: false });
    const settings = (patch, as) => t.try("schedulingConfig:updateSettings", { organizationId: org, patch }, { as });
    const tick = (now) => {
      t.call("schedulingJobs:internalOutcomePendingOrg", { organizationId: org, now });
      settle(t);
    };

    // 1. updateSettings: faixa 1..168, 0 recusado, null desliga, so `manage`.
    for (const bad of [0, 169, -1, 1.5]) {
      const r = settings({ approval: { holdHours: bad } }, s.admin);
      t.expect(!r.ok, `holdHours ${bad} deveria ser recusado`);
    }
    t.expect(settings({ approval: { holdHours: 1 } }, s.admin).ok, "holdHours 1 aceito");
    t.expect(settings({ approval: { holdHours: 168 } }, s.admin).ok, "holdHours 168 aceito");
    t.expect(settings({ approval: { holdHours: null } }, s.admin).ok, "holdHours null (desliga) aceito");
    for (const [who, as] of [["edit", s.edit], ["view_all", s.viewAll], ["view_own", s.viewOwn], ["none", s.none]]) {
      t.expect(!settings({ approval: { holdHours: 24 } }, as).ok, `${who} nao pode alterar o prazo (so manage)`);
    }
    const cfg = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: localDateOf(Date.now()) }, { as: s.admin });
    t.expect(!cfg.settings?.approval?.holdHours, `apos null, getConfig sem holdHours (${JSON.stringify(cfg.settings?.approval)})`);

    // 2. Sem prazo configurado: pedido FUTURO nao vence antes do horario (mesmo 25h depois).
    const start1 = localAt(3, 10);
    const noHold = aiBook(t, s, x, { startTime: start1 });
    t.eq(noHold.status, "pending_approval", "IA propoe: pending_approval");
    const realNow = Date.now();
    tick(realNow + 25 * HOUR);
    t.eq(apptOf(t, noHold.appointmentId).needsAttention, undefined, "sem prazo: nada vence 25h depois");
    t.eq(allocsOf(t, noHold.appointmentId).length, 1, "sem prazo: vaga segue segurada");

    // 3. Com prazo de 24h. O pedido anterior tambem passa a valer (proposalHoldSince = criacao).
    t.call("schedulingConfig:updateSettings", { organizationId: org, patch: { approval: { holdHours: 24 } } }, { as: s.admin });
    const p1 = noHold; // +3d 10:00 em rFree
    const p2 = aiBook(t, s, x, { startTime: localAt(3, 14), contactId: x.clientX.contactId, leadId: x.clientX.leadId, conversationId: x.clientX.conversationId });
    const grp = t.call("schedulingMutations:internalBookParty", {
      organizationId: org, serviceId: x.svcDupla, startTime: localAt(3, 16), contactId: s.contactId, resourceIds: [x.rDupla], origin: "ai",
      actor: { type: "ai", memberId: x.aiMemberId, conversationId: s.conversationId }, companions: [{ guestName: "Acompanhante", resourceIds: [x.rDupla] }],
    });
    t.eq(grp.appointmentIds.length, 2, "grupo da IA: 2 pedidos");
    // Antes do prazo (23h): nada vence; e a vaga ainda esta segurada (outro cliente nao marca o mesmo horario).
    tick(realNow + 23 * HOUR);
    for (const id of [p1.appointmentId, p2.appointmentId, ...grp.appointmentIds]) t.eq(apptOf(t, id).needsAttention, undefined, `23h: ${id} ainda vigente`);
    t.refused("schedulingMutations:bookAppointment", { organizationId: org, serviceId: x.svcPro, startTime: start1, contactId: x.clientE.contactId, resourceIds: [x.rFree], allowResourceFallback: false }, { as: s.edit }, /CAPACITY|capacidade|ocupad|dispon/i);

    // 4. Passada horaria depois do prazo: vencem os 3 pedidos (grupo = um pedido), vaga solta.
    t.call("e2eLocalSeed:clearNotifications", { organizationId: org });
    tick(realNow + 25 * HOUR);
    for (const id of [p1.appointmentId, p2.appointmentId, ...grp.appointmentIds]) {
      const a = apptOf(t, id);
      t.eq(a.status, "pending_approval", `${id}: segue pending_approval (vencer nao cancela)`);
      t.eq(a.needsAttention?.code, "proposal_expired", `${id}: needsAttention proposal_expired`);
      t.eq(allocsOf(t, id).length, 0, `${id}: alocacao solta`);
    }
    const audit = auditsOf(t, p1.appointmentId).find((l) => l.metadata?.proposalExpired === true);
    t.expect(audit, "auditoria do vencimento");
    t.eq([audit.metadata.expiredReason, audit.metadata.holdHours], ["hold_expired", 24], "auditoria: hold_expired / 24h");

    // 5. Aviso a equipe uma vez (e o grupo conta como UM pedido: 3 no total).
    const expiredNotes = () => notes(t, org, "appointment_pending_approval").filter((n) => n.data?.reason === "proposals_expired");
    const first = expiredNotes();
    const adminNotes = first.filter((n) => n.memberId === s.admin.memberId);
    t.eq(adminNotes.length, 1, "admin recebe UM aviso de pedidos vencidos");
    t.eq(adminNotes[0].data.expiredCount, 3, "contagem = 3 pedidos (grupo conta 1)");
    t.expect(!/Cliente E2E/.test(`${adminNotes[0].title} ${adminNotes[0].body}`), "aviso sem nome de cliente");

    // 6. Idempotente: segunda passada nao repete nada.
    const auditsBefore = auditsOf(t, p1.appointmentId).length;
    tick(realNow + 26 * HOUR);
    t.eq(expiredNotes().length, first.length, "2a passada: nenhum aviso novo");
    t.eq(auditsOf(t, p1.appointmentId).length, auditsBefore, "2a passada: nenhuma auditoria nova");

    // 7. Vaga solta: outro cliente marca o MESMO horario do p1.
    const other = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: x.svcPro, startTime: start1, contactId: x.clientE.contactId, resourceIds: [x.rFree], allowResourceFallback: false }, { as: s.edit });
    t.eq(other.created, true, "outro cliente marcou o horario solto");

    // 8. Atos sobre o vencido. Aprovar e trocar recurso: recusados com a mensagem de vencido.
    t.refused("schedulingMutations:setAppointmentStatus", { organizationId: org, appointmentId: p2.appointmentId, to: "scheduled" }, { as: s.admin }, /venceu sem resposta e o hor.rio foi liberado/);
    t.refused("schedulingMutations:reassignResources", { organizationId: org, appointmentId: p2.appointmentId, resourceIds: [x.rAna] }, { as: s.admin }, /venceu sem resposta e o hor.rio foi liberado/);
    t.eq(apptOf(t, p2.appointmentId).status, "pending_approval", "p2 segue pendente apos as recusas");
    t.eq(allocsOf(t, p2.appointmentId).length, 0, "p2 sem alocacao apos as recusas");
    // Recusar (cancelar) o vencido funciona; grupo cai junto.
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: p2.appointmentId }, { as: s.admin });
    t.eq(apptOf(t, p2.appointmentId).status, "cancelled", "recusar o vencido cancela");
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: grp.appointmentIds[0] }, { as: s.admin });
    for (const id of grp.appointmentIds) t.eq(apptOf(t, id).status, "cancelled", `grupo vencido: ${id} cancelado junto`);
    // "Desfazer" (toast) nao serve a pedido de IA/cliente por desenho: manda usar Recusar/Cancelar (mesma regra do pedido vivo).
    t.refused("schedulingMutations:undoBooking", { organizationId: org, appointmentIds: [p1.appointmentId] }, { as: s.admin }, /use Recusar ou Cancelar/);
    t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: p1.appointmentId }, { as: s.admin });
    t.eq(apptOf(t, p1.appointmentId).status, "cancelled", "Recusar o vencido (p1) cancela");
    t.eq(allocsOf(t, p1.appointmentId).length, 0, "sem alocacao");

    // 9. Leituras com pedido vencido na fila (validators de retorno no runtime).
    t.call("scheduling:listPending", { organizationId: org, now: Date.now() }, { as: s.admin });
    t.call("scheduling:listAgendaDay", { organizationId: org, localDate: apptOf(t, other.appointmentIds[0]).localDate }, { as: s.admin });
    assertNoFailed(t);
  },
};
