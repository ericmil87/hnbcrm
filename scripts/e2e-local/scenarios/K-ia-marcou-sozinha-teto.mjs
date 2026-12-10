import { localAt, localDateOf } from "../lib.mjs";
import { assertNoFailed, auditsOf, notes } from "../helpers.mjs";

// K. Aviso "IA marcou sozinha" e teto diario (#216), SEM modelo: as tools do Atendente (find -> codigo de oferta -> book) sao
//    internal* e rodam de verdade; so a decisao do LLM de chama-las e simulada pelo proprio cenario.
export default {
  id: "K",
  title: "IA marca sozinha (#216): appointment_ai_booked, carimbo aiAutoBooked, teto diario 2 -> 3a vira pending_approval (ai_daily_cap, 1 aviso/dia)",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    const x = t.call("e2eLocalSeed:seedAgenda", { organizationId: org, memberScope: false });
    t.call("e2eLocalSeed:seedAiOn", { organizationId: org, adminMemberId: s.admin.memberId, aiMemberId: x.aiMemberId });
    const extra = t.call("e2eLocalSeed:seedClients", { organizationId: org, count: 1, prefix: "Extra" });
    const clients = [{ conversationId: s.conversationId, contactId: s.contactId }, x.clientE, x.clientX, extra[0]];

    // Politica auto + aceite auditado + teto 2, pela mutation publica (aceite exige conta com e-mail).
    const up = t.try("schedulingConfig:updateSettings", { organizationId: org, patch: { ai: { book: "auto", firstVisitNeedsApproval: false, maxAiBookingsPerOrgPerDay: 2 } }, aiAutoAck: true }, { as: s.admin });
    t.expect(up.ok, `updateSettings (auto + aceite + teto 2) deveria passar: ${up.error}`);
    const cfg = t.call("schedulingConfig:getConfig", { organizationId: org, closuresFrom: localDateOf(Date.now()) }, { as: s.admin });
    t.eq([cfg.settings.ai.book, cfg.settings.ai.maxAiBookingsPerOrgPerDay], ["auto", 2], "getConfig reflete auto e teto 2");

    const dateRef = localDateOf(localAt(3, 10));
    const aiBookViaTools = (c) => {
      const base = { organizationId: org, agentMemberId: x.aiMemberId, conversationId: c.conversationId };
      const found = t.call("schedulingAi:internalFindAvailableTimes", { ...base, argsJson: JSON.stringify({ service: "Corte", dateRef }) });
      t.eq(found.result.status, "ok", `busca da IA ok (${JSON.stringify(found.result).slice(0, 200)})`);
      const code = (found.result.resultado.match(/^(h\d+) — /m) ?? [])[1];
      t.expect(code, "busca devolveu ao menos um codigo de oferta");
      t.call("e2eLocalSeed:seedOffersShownAndAnswered", { conversationId: c.conversationId });
      const booked = t.call("schedulingAi:internalBookOfferedTime", { ...base, argsJson: JSON.stringify({ offer: code }) });
      return booked;
    };
    const apptsOfContact = (contactId) => t.call("e2eLocalSeed:rawAppointments", { organizationId: org }).filter((a) => a.contactId === contactId);

    const outs = [];
    for (const c of clients) outs.push(aiBookViaTools(c));
    const appts = clients.map((c) => apptsOfContact(c.contactId)[0]);
    t.expect(appts.every(Boolean), `4 agendamentos criados (${JSON.stringify(outs.map((o) => o.result.status))})`);
    t.eq(appts.map((a) => a.status), ["scheduled", "scheduled", "pending_approval", "pending_approval"], "2 primeiras scheduled, a 3a e 4a pending_approval (teto 2)");
    t.eq(appts.map((a) => a.aiAutoBooked === true), [true, true, false, false], "carimbo aiAutoBooked so nas marcadas sozinhas");
    t.expect(appts.slice(0, 2).every((a) => a.origin === "ai"), "origem ai");

    // Avisos: appointment_ai_booked so das 2 marcadas sozinhas; teto UMA vez no dia; pedidos normais seguem.
    const aiBooked = notes(t, org, "appointment_ai_booked");
    const bookedIds = new Set(aiBooked.map((n) => n.data?.appointmentId));
    t.eq([...bookedIds].sort(), [appts[0]._id, appts[1]._id].sort(), "appointment_ai_booked so para as 2 marcadas sozinhas");
    const recipients = new Set(aiBooked.map((n) => n.memberId));
    t.expect(recipients.has(s.admin.memberId), "a equipe (admin) e avisada");
    t.expect(!recipients.has(x.aiMemberId), "a IA nao e destinataria");
    t.expect(aiBooked.every((n) => n.title === "A IA marcou um horário sozinha"), `titulo do aviso: ${aiBooked[0]?.title}`);
    t.expect(!/Cliente E2E|SegredoDa|SegredoDo|Extra0/.test(JSON.stringify(aiBooked.map((n) => [n.title, n.body]))), "aviso sem nome de cliente");
    const pending = notes(t, org, "appointment_pending_approval");
    const capNotes = pending.filter((n) => n.data?.reason === "ai_daily_cap");
    t.expect(capNotes.length >= 1, "ha aviso de teto");
    t.eq([...new Set(capNotes.map((n) => n.data.appointmentId))], [appts[2]._id], "aviso de teto so pela 3a (uma vez no dia)");
    t.eq(capNotes.filter((n) => n.memberId === s.admin.memberId).length, 1, "admin recebe 1 aviso de teto");
    t.eq(capNotes[0].title, "A IA atingiu o teto de 2 marcações de hoje", "titulo do aviso de teto");
    t.expect(pending.some((n) => n.data?.appointmentId === appts[3]._id && n.data?.reason !== "ai_daily_cap"), "4a gera o aviso normal de aprovacao");

    // Auditoria de criacao.
    const cap = (id) => auditsOf(t, id).find((l) => l.action === "create")?.metadata;
    t.expect(cap(appts[2]._id)?.pendingReason === "ai_daily_cap" && cap(appts[2]._id)?.dailyCap === 2, `3a auditada com ai_daily_cap/dailyCap 2: ${JSON.stringify(cap(appts[2]._id))}`);
    t.expect(cap(appts[3]._id)?.pendingReason === "ai_daily_cap", "4a tambem auditada pelo teto");
    t.expect(cap(appts[0]._id)?.pendingReason === undefined, "marcada sozinha nao leva pendingReason");

    // Telas que listam esses avisos/pedidos, com validators de retorno.
    t.call("scheduling:listPending", { organizationId: org, now: Date.now() }, { as: s.admin });
    for (const m of [s.admin, s.edit]) {
      t.call("notifications:list", { organizationId: org, paginationOpts: { numItems: 50, cursor: null } }, { as: m });
      t.call("notifications:unreadSummary", { organizationId: org }, { as: m });
    }
    assertNoFailed(t);
  },
};
