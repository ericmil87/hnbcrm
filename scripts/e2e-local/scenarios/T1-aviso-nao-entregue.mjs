import { localAt } from "../lib.mjs";
import { openAs, shot, detailUrl, seeText, bodyText, closeUi } from "../ui.mjs";

// T1. Aviso ao cliente que o canal RECUSOU depois de gravado: a linha do tempo mostra "Aviso nao entregue" em vermelho com
//     "Abrir conversa", e o desfazer NAO diz "o cliente ja recebeu o aviso". Controle: aviso entregue (Bia) diz que recebeu.
//     A recusa do canal e simulada (`failAgendaMessages` poe deliveryStatus "failed" na mensagem, como o despachante faria).
export default {
  id: "T1",
  title: "Aviso ao cliente nao entregue: backend (delivery) + tela 360x740 (vermelho, Abrir conversa, desfazer sem 'ja recebeu')",
  async run(t) {
    const w = t.world();
    const org = w.organizationId;
    t.enableNotices(w);
    const book = (who, day) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: localAt(day, 10), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [day % 2 ? w.roomA : w.roomB] }, { as: w.edit }).appointmentIds[0];
    const cancel = (id) => t.call("schedulingMutations:cancelAppointment", { organizationId: org, appointmentId: id, reason: "teste" }, { as: w.edit });
    const A = book(w.ana, 2); // a entrega FALHA
    const B = book(w.bia, 3); // a entrega funciona
    cancel(A);
    cancel(B);
    t.waitFor(() => { const c = t.comms(w); return c.notices.length >= 2 && c.notices.every((n) => n.status === "sent") && c.messages.length >= 2; }, { timeoutMs: 60_000, everyMs: 2000, what: "os dois avisos de cancelamento sairem" });
    // Entrega real: a mensagem do aviso recebe "failed" so para a Ana.
    t.eq(t.call("e2eLocalWorld:failAgendaMessages", { organizationId: org, conversationId: w.ana.conversationId }), 1, "uma mensagem de aviso marcada como recusada pelo canal");

    // --- backend ---
    const rows = (id) => t.call("schedulingCustomerNotices:listForAppointment", { organizationId: org, appointmentId: id }, { as: w.admin });
    const undo = (id) => t.call("schedulingCustomerNotices:getUndoNoticeState", { organizationId: org, appointmentId: id }, { as: w.admin });
    t.eq(rows(A).find((r) => r.status === "sent")?.delivery, "failed", "listForAppointment: aviso da Ana com delivery failed");
    t.expect(["sent", "pending"].includes(rows(B).find((r) => r.status === "sent")?.delivery), "controle: aviso da Bia com delivery sent/pending");
    t.expect(!undo(A)?.customerAlreadyNotified, `getUndoNoticeState: nao afirma 'cliente avisado' quando o canal recusou (${JSON.stringify(undo(A))})`);
    t.expect(undo(B)?.customerAlreadyNotified, "controle: com aviso entregue, getUndoNoticeState afirma o aviso");

    // --- tela (celular 360x740) ---
    const { page, errors } = await openAs(w.admin);
    try {
      await page.goto(detailUrl(A, localAt(2, 10)));
      await seeText(page, /Aviso não entregue ao cliente/);
      const li = page.locator('ul[aria-label="Avisos ao cliente"] li', { hasText: "Aviso não entregue" }).first();
      const color = await li.evaluate((el) => getComputedStyle(el).color);
      const [r, g, b] = color.match(/\d+/g).map(Number);
      t.expect(r > g + 40 && r > b + 40, `a linha 'Aviso nao entregue' esta em vermelho (cor ${color})`);
      t.expect((await li.getByRole("button", { name: "Abrir conversa" }).count()) === 1, "a linha tem o botao 'Abrir conversa'");
      t.note(`print: ${await shot(page, "T1-1-nao-entregue-detalhe")}`);
      // Desfazer o cancelamento (menu "Mais acoes"): nao pode dizer que o cliente ja recebeu o aviso.
      await page.getByRole("button", { name: "Mais ações do horário" }).click();
      await page.getByRole("menuitem", { name: /desfazer/i }).click();
      await page.waitForTimeout(1500);
      const txt = await bodyText(page);
      t.note(`print: ${await shot(page, "T1-2-desfazer-sem-cliente-avisado")}`);
      t.expect(!/já recebeu o aviso|Cliente avisado/i.test(txt), `desfazer do aviso NAO entregue nao diz 'cliente avisado'. Tela: ${txt.replace(/\s+/g, " ").slice(0, 300)}`);

      // Controle: aviso entregue -> o desfazer avisa que o cliente recebeu.
      await page.goto(detailUrl(B, localAt(3, 10)));
      await seeText(page, /Cliente avisado/);
      await page.getByRole("button", { name: "Mais ações do horário" }).click();
      await page.getByRole("menuitem", { name: /desfazer/i }).click();
      await seeText(page, /já recebeu o aviso/);
      t.note(`print: ${await shot(page, "T1-3-controle-entregue-desfazer-avisa")}`);
      t.eq(errors, [], "sem erro de runtime no console da tela");
    } finally {
      await closeUi();
    }
  },
};
