import { localAt, localDateOf } from "../lib.mjs";
import { openAs, shot, APP_URL, bodyText, closeUi } from "../ui.mjs";

// T7. Fila de Pendencias: com mais pedidos que o teto (50), os MAIS PROXIMOS aparecem; e desfazer uma recusa REABRE a notificacao
//     "A IA reservou um horario e aguarda voce" (recusar a resolve; desfazer a devolve nao lida).
export default {
  id: "T7",
  title: "Fila de Pendencias: acima do teto os mais proximos aparecem (backend + tela); desfazer recusa reabre a notificacao 'aguarda voce'",
  async run(t) {
    // === A. Teto ===
    const w = t.world();
    const org = w.organizationId;
    const first = localAt(1, 10);
    const many = t.call("e2eLocalWorld:seedManyPending", { organizationId: org, serviceId: w.serviceId, resourceId: w.roomA, contactId: w.ana.contactId, leadId: w.ana.leadId, conversationId: w.ana.conversationId, count: 60, firstDayStartTime: first });
    t.eq(many.length, 60, "60 pedidos pendentes semeados (do mais longe para o mais perto)");
    const pend = t.call("scheduling:listPending", { organizationId: org, now: Date.now() }, { as: w.admin });
    t.eq(pend.approvals.length, 50, "a fila devolve 50 (o teto)");
    t.eq(pend.capped?.approvals, true, "capped.approvals avisa que ha mais");
    const starts = pend.approvals.map((a) => a.startTime);
    const nearest = many.map((m) => m.startTime).sort((a, b) => a - b);
    t.expect(starts.includes(nearest[0]) && starts.includes(nearest[1]) && starts.includes(nearest[2]), "os 3 MAIS PROXIMOS estao na fila");
    t.expect(!starts.includes(nearest[59]) && !starts.includes(nearest[55]), "os mais distantes ficaram de fora");
    t.eq(Math.min(...starts), nearest[0], "o primeiro da fila e o mais proximo");
    t.expect(starts.slice(0, 5).every((s, i, a) => i === 0 || s >= a[i - 1]), `ordem do mais urgente: ${JSON.stringify(starts.slice(0, 5).map((s) => localDateOf(s)))}`);
    const { page, errors } = await openAs(w.admin);
    try {
      await page.goto(`${APP_URL}/app/calendario?pendencias=1`);
      await page.getByText("Cliente E2E").first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      const txt = await bodyText(page);
      t.note(`print: ${await shot(page, "T7-1-fila-mais-proximos")}`);
      const d = (ms) => localDateOf(ms).slice(8, 10) + "/" + localDateOf(ms).slice(5, 7);
      t.expect(txt.includes(d(nearest[0])), `na tela o dia mais proximo (${d(nearest[0])}) esta na fila`);
      t.expect(!txt.includes(d(nearest[59]) + " ·"), `o dia mais distante (${d(nearest[59])}) nao esta`);
      t.eq(errors, [], "sem erro no console da tela");
    } finally {
      await closeUi();
    }

    // === B. Desfazer a recusa reabre a notificacao ===
    const x = t.world({ ai: true });
    const orgX = x.organizationId;
    const r = t.call("schedulingMutations:internalBookAppointment", { organizationId: orgX, serviceId: x.serviceId, startTime: localAt(3, 10), contactId: x.ana.contactId, conversationId: x.ana.conversationId, actor: { type: "ai", memberId: x.aiId, conversationId: x.ana.conversationId }, origin: "ai", resourceIds: [x.roomA] });
    t.expect(r.ok && r.status === "pending_approval", "pedido da IA pendente");
    const notes = () => t.call("e2eLocalSeed:rawNotifications", { organizationId: orgX }).filter((n) => n.type === "appointment_pending_approval" && n.memberId === x.edit.memberId);
    t.eq(notes().length, 1, "o gerente recebeu UMA notificacao de pedido");
    t.expect(/aguarda você/.test(notes()[0].title), `titulo 'aguarda voce' (${notes()[0].title})`);
    t.expect(notes()[0].readAt === undefined || notes()[0].readAt === null, "nasce nao lida");
    t.call("schedulingMutations:cancelAppointment", { organizationId: orgX, appointmentId: r.appointmentId }, { as: x.edit });
    t.expect(notes().every((n) => n.readAt), `recusar RESOLVE a notificacao (readAt ${JSON.stringify(notes().map((n) => n.readAt))})`);
    t.call("schedulingMutations:undoAppointmentStatus", { organizationId: orgX, appointmentId: r.appointmentId }, { as: x.edit });
    const after = notes();
    t.eq(after.length, 1, `desfazer nao duplica a notificacao (${after.length})`);
    t.expect(after.every((n) => !n.readAt), `desfazer a recusa REABRE a notificacao 'aguarda voce' (readAt ${JSON.stringify(after.map((n) => n.readAt))})`);
    t.eq(t.call("e2eLocalSeed:rawAppointment", { id: r.appointmentId }).status, "pending_approval", "o pedido voltou a aguardar aprovacao");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
