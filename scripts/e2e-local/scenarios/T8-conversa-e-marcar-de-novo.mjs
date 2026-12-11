import { localAt } from "../lib.mjs";
import { openAs, shot, detailUrl, seeText, bodyText, closeUi } from "../ui.mjs";

// T8. "Abrir conversa" so aparece para quem PODE abrir a conversa (carteira restrita e membro sem acesso ao inbox), e
//     "Marcar de novo" feito por quem nao ve a conversa cria o horario novo LIGADO a conversa certa (herdada da origem).
export default {
  id: "T8",
  title: "Abrir conversa so para quem pode (restrito, sem inbox) e 'Marcar de novo' pelo membro sem inbox herda a conversa certa",
  async run(t) {
    const w = t.world();
    const org = w.organizationId;
    const noInbox = t.call("e2eLocalWorld:seedMember", { organizationId: org, name: "Gerente Sem Inbox", role: "manager", agenda: "edit", inbox: "none" });
    t.call("e2eLocalWorld:linkProfessional", { resourceId: w.pro, memberId: w.carteira.memberId }); // o restrito e a profissional dos horarios de "Consulta"
    const edit = { as: w.edit };
    const bookRoom = (who, day) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: localAt(day, 10), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [w.roomA] }, edit).appointmentIds[0];
    const ana = bookRoom(w.ana, 2); // cliente da carteira do restrito
    const biaPro = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.consultaId, startTime: localAt(3, 10), contactId: w.bia.contactId, leadId: w.bia.leadId, conversationId: w.bia.conversationId, resourceIds: [w.pro] }, edit).appointmentIds[0]; // cliente de OUTRA carteira, mas o restrito e o profissional
    const get = (id, who) => t.call("scheduling:getAppointment", { appointmentId: id }, { as: who })?.appointment;

    // --- backend: conversationId so para quem pode abrir ---
    t.eq(get(ana, w.carteira)?.conversationId, w.ana.conversationId, "restrito: ve a conversa do cliente da propria carteira");
    t.expect(get(biaPro, w.carteira) && get(biaPro, w.carteira).conversationId === undefined, `restrito ve o horario em que e o profissional, SEM conversationId da cliente de outra carteira (${JSON.stringify(get(biaPro, w.carteira)?.conversationId)})`);
    t.eq(get(ana, noInbox)?.conversationId, undefined, "membro sem inbox: o detalhe sai SEM conversationId");
    t.eq(get(ana, w.admin)?.conversationId, w.ana.conversationId, "controle: admin ve a conversa");

    // --- tela (360x740) ---
    const openBtn = (page) => page.getByRole("button", { name: "Abrir conversa" });
    const probe = async (who, id, start, expectOpen, label) => {
      const { page, errors } = await openAs(who);
      try {
        await page.goto(detailUrl(id, start));
        await seeText(page, /Cliente|Telefone/);
        await page.waitForTimeout(1500);
        const n = await openBtn(page).count();
        t.expect((n > 0) === expectOpen, `${label}: botao 'Abrir conversa' ${expectOpen ? "presente" : "ausente"} (achou ${n})`);
        t.note(`print: ${await shot(page, `T8-${label.replace(/\W+/g, "-")}`)}`);
        t.eq(errors, [], `${label}: sem erro no console`);
      } finally {
        await page.context().close();
      }
    };
    await probe(w.admin, ana, localAt(2, 10), true, "admin-cliente-da-carteira");
    await probe(w.carteira, ana, localAt(2, 10), true, "restrito-cliente-proprio");
    await probe(w.carteira, biaPro, localAt(3, 10), false, "restrito-cliente-de-outra-carteira");
    await probe(noInbox, ana, localAt(2, 10), false, "sem-inbox");

    // --- Marcar de novo pelo membro sem inbox (pedido da IA que VENCEU: acoes Recusar / Marcar de novo) ---
    const x = t.world({ ai: true });
    const orgX = x.organizationId;
    const noInboxX = t.call("e2eLocalWorld:seedMember", { organizationId: orgX, name: "Gerente Sem Inbox", role: "manager", agenda: "edit", inbox: "none" });
    t.call("schedulingConfig:updateSettings", { organizationId: orgX, patch: { approval: { holdHours: 24 } } }, { as: x.admin });
    const prop = t.call("schedulingMutations:internalBookAppointment", { organizationId: orgX, serviceId: x.serviceId, startTime: localAt(6, 10), contactId: x.ana.contactId, conversationId: x.ana.conversationId, actor: { type: "ai", memberId: x.aiId, conversationId: x.ana.conversationId }, origin: "ai", resourceIds: [x.roomB] });
    t.expect(prop.ok && prop.status === "pending_approval", "pedido da IA pendente");
    t.call("schedulingJobs:internalOutcomePendingOrg", { organizationId: orgX, now: Date.now() + 25 * 3600_000 });
    t.sleep(2500);
    t.waitFor(() => t.pendingScheduled("schedulingJobs") === 0, { what: "job do prazo", timeoutMs: 60_000 });
    t.eq(t.call("e2eLocalSeed:rawAppointment", { id: prop.appointmentId }).needsAttention?.code, "proposal_expired", "o pedido venceu");
    const re = t.call("schedulingMutations:bookAppointment", { organizationId: orgX, serviceId: x.serviceId, startTime: localAt(7, 10), contactId: x.ana.contactId, resourceIds: [x.roomB], fromAppointmentId: prop.appointmentId }, { as: noInboxX });
    t.eq(t.call("e2eLocalSeed:rawAppointment", { id: re.appointmentIds[0] }).conversationId, x.ana.conversationId, "API: 'Marcar de novo' sem conversationId herda a conversa da origem (do mesmo contato)");
    const other = t.call("schedulingMutations:bookAppointment", { organizationId: orgX, serviceId: x.serviceId, startTime: localAt(8, 10), contactId: x.bia.contactId, resourceIds: [x.roomB], fromAppointmentId: prop.appointmentId }, { as: noInboxX }).appointmentIds[0];
    t.expect(t.call("e2eLocalSeed:rawAppointment", { id: other }).conversationId !== x.ana.conversationId, "origem de outro contato: NAO herda a conversa da Ana");

    // Pela tela, como o membro sem inbox: 'Marcar de novo' ate o fim; o horario novo nasce ligado a conversa da Ana.
    const { page } = await openAs(noInboxX);
    try {
      await page.goto(detailUrl(prop.appointmentId, localAt(6, 10)));
      await seeText(page, /Marcar de novo/);
      t.expect((await openBtn(page).count()) === 0, "sem inbox: o pedido vencido tambem nao tem 'Abrir conversa'");
      t.note(`print: ${await shot(page, "T8-sem-inbox-pedido-vencido")}`);
      await page.getByRole("button", { name: /Marcar de novo/ }).first().click();
      await page.getByText("06:00").first().click();
      await seeText(page, /Confira/);
      t.note(`print: ${await shot(page, "T8-sem-inbox-revisao-marcar-de-novo")}`);
      await page.getByRole("button", { name: /^Marcar$|^Confirmar$|Marcar horário/ }).last().click();
      const known = new Set([re.appointmentIds[0], other, prop.appointmentId]);
      const created = t.waitFor(() => {
        const days = [0, 1].map((d) => t.call("scheduling:listAgendaDay", { organizationId: orgX, localDate: new Date(localAt(d, 12) - 3 * 3600_000).toISOString().slice(0, 10) }, { as: x.admin }).appointments);
        return days.flat().find((a) => !known.has(a._id) && a.status === "scheduled" && a.contactName?.startsWith("Ana"));
      }, { timeoutMs: 20_000, everyMs: 1000, what: "o horario novo criado pela tela" });
      t.eq(t.call("e2eLocalSeed:rawAppointment", { id: created._id }).conversationId, x.ana.conversationId, "TELA: o horario novo, marcado por quem nao ve a conversa, nasce ligado a conversa da Ana");
    } finally {
      await closeUi();
    }
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
