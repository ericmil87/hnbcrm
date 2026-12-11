import { localAt } from "../lib.mjs";
import { openAs, shot, APP_URL, bodyText, closeUi } from "../ui.mjs";

// T4. O LEMBRETE nao sobe a conversa no inbox nem troca a previa/direcao da lista (decisao de produto dos acertos).
//     Mensagem do cliente entra pelo caminho REAL (`conversations:internalReceiveMessage`, que grava previa e `lastMessageAt`).
//     Ana escreve primeiro, Bia depois; o lembrete sai SO para a Ana; Bia continua em cima e a previa da Ana segue sendo a fala do cliente.
export default {
  id: "T4",
  title: "Lembrete nao sobe a conversa no inbox nem muda a previa (backend + lista de Conversas 360x740)",
  async run(t) {
    const w = t.world();
    const org = w.organizationId;
    t.call("schedulingConfig:updateSettings", { organizationId: org, patch: { reminders: { enabled: true, dayBefore: true, dayBeforeAtMin: 1080, hoursBefore: 2 } }, remindersAck: true }, { as: w.admin });
    const receive = (who, content) =>
      t.call("conversations:internalReceiveMessage", { organizationId: org, leadId: who.leadId, channel: "whatsapp", channelConfigId: w.configId, content, skipAiEnqueue: true });
    receive(w.ana, "Oi, quero saber do meu horario de amanha");
    t.sleep(1500);
    receive(w.bia, "Bom dia, tudo certo para a semana?");
    const snap = (who) => t.call("e2eLocalWorld:convSnapshot", { conversationId: who.conversationId });
    const a0 = snap(w.ana);
    const b0 = snap(w.bia);
    t.expect(a0.lastMessageAt && b0.lastMessageAt && b0.lastMessageAt > a0.lastMessageAt, `base: Bia (mais nova) acima da Ana (${a0.lastMessageAt} < ${b0.lastMessageAt})`);
    t.eq(a0.lastMessageDirection, "inbound", "base: previa da Ana e a fala do cliente");

    // Lembrete (vespera) so para a Ana, no relogio simulado (futuro).
    t.call("e2eLocalWorld:seedAppointment", { organizationId: org, serviceId: w.serviceId, resourceId: w.roomA, contactId: w.ana.contactId, leadId: w.ana.leadId, conversationId: w.ana.conversationId, status: "scheduled", startTime: localAt(6, 10) });
    t.tweak({ conversationId: w.ana.conversationId, lastInboundAt: localAt(5, 17) });
    t.call("schedulingReminders:internalRemindersOrg", { organizationId: org, now: localAt(5, 18, 5) });
    t.waitFor(() => t.pendingScheduled("schedulingReminders") === 0, { what: "passada de lembretes", timeoutMs: 40_000, everyMs: 800 });
    const c = t.comms(w);
    t.expect(c.reminders.some((r) => r.status === "sent"), `o lembrete saiu (${JSON.stringify(c.reminders.map((r) => [r.status, r.reason]))})`);

    const a1 = snap(w.ana);
    t.eq(a1.outboundAgenda, 1, "a mensagem do lembrete existe na conversa");
    t.eq(a1.messageCount, a0.messageCount + 1, "messageCount conta o lembrete");
    t.eq([a1.lastMessageAt, a1.lastMessagePreview, a1.lastMessageDirection], [a0.lastMessageAt, a0.lastMessagePreview, a0.lastMessageDirection], "lembrete NAO muda lastMessageAt, previa nem direcao da conversa");

    // Tela: lista de Conversas no celular.
    const { page, errors } = await openAs(w.admin);
    try {
      await page.goto(`${APP_URL}/app/entrada`);
      await page.getByText("Ana", { exact: false }).first().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(2000);
      const txt = await bodyText(page);
      t.note(`print: ${await shot(page, "T4-1-lista-de-conversas-apos-lembrete")}`);
      const iA = txt.indexOf("Ana");
      const iB = txt.indexOf("Bia");
      t.expect(iA >= 0 && iB >= 0 && iB < iA, `na lista, Bia continua acima da Ana (Bia@${iB}, Ana@${iA})`);
      t.expect(/quero saber do meu horario/.test(txt), "a previa da Ana segue sendo a fala do cliente");
      t.expect(!/Lembrete|Para confirmar|lembrar/i.test(txt.split("Bia")[0] + txt.slice(iA, iA + 220)), "a previa da Ana nao mostra o lembrete");
      t.eq(errors, [], "sem erro no console da tela");
    } finally {
      await closeUi();
    }
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
