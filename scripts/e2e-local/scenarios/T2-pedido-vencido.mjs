import { localAt } from "../lib.mjs";
import { HOUR } from "../helpers.mjs";
import { openAs, shot, APP_URL, seeText, closeUi } from "../ui.mjs";

// T2. `customerNotices.expired` (pedido que venceu pelo prazo): na tela a caixa fica desabilitada sem prazo e liga com prazo;
//     com a caixa ligada o vencimento manda UMA mensagem; recusar, desfazer e vencer de novo nao repete. Controle: caixa
//     desligada (padrao) = nenhuma mensagem de vencimento.
export default {
  id: "T2",
  title: "Aviso de pedido vencido: caixa sem prazo desabilitada (tela), vence = 1 mensagem, recusa/desfaz/vence de novo = nenhuma repetida",
  async run(t) {
    const mk = (expired) => {
      const w = t.world({ ai: true });
      t.call("schedulingConfig:updateSettings", { organizationId: w.organizationId, patch: { approval: { holdHours: 24 }, customerNotices: { enabled: true, ...(expired ? { expired: true } : {}) } } }, { as: w.admin });
      return w;
    };
    const propose = (w, who, day) => {
      const r = t.call("schedulingMutations:internalBookAppointment", { organizationId: w.organizationId, serviceId: w.serviceId, startTime: localAt(day, 10), contactId: who.contactId, conversationId: who.conversationId, actor: { type: "ai", memberId: w.aiId, conversationId: who.conversationId }, origin: "ai", resourceIds: [w.roomA] });
      t.expect(r.ok && r.status === "pending_approval", `pedido nasce pendente (${JSON.stringify(r).slice(0, 140)})`);
      return r.appointmentId;
    };
    const tick = (w, plusHours) => {
      t.call("schedulingJobs:internalOutcomePendingOrg", { organizationId: w.organizationId, now: Date.now() + plusHours * HOUR });
      t.sleep(2500);
      t.waitFor(() => t.pendingScheduled("schedulingJobs") === 0, { what: "job do prazo", timeoutMs: 60_000 });
    };
    const expiredMsgs = (w) => t.comms(w).messages.filter((m) => m.event === "expired");
    const as = (w) => ({ as: w.edit });

    // === 1. Tela: caixa desabilitada sem prazo, habilitada com prazo ===
    const ui = t.world({ ai: true });
    t.call("schedulingConfig:updateSettings", { organizationId: ui.organizationId, patch: { customerNotices: { enabled: true } } }, { as: ui.admin });
    const { page, errors } = await openAs(ui.admin);
    try {
      const box = page.locator("#customer-notice-expired");
      await page.goto(`${APP_URL}/app/configuracoes?secao=agenda-automation`);
      await seeText(page, /Em quais casos/);
      await page.evaluate(() => document.getElementById("customer-notice-expired")?.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(800);
      t.expect(await box.isDisabled(), "sem prazo do pedido: a caixa 'Pedido que venceu sem resposta' esta desabilitada");
      t.expect(/prazo do pedido está ligado/.test(await page.locator("body").innerText()), "a explicacao 'Vale quando o prazo do pedido esta ligado' aparece");
      t.note(`print: ${await shot(page, "T2-1-caixa-desabilitada-sem-prazo")}`);
      t.call("schedulingConfig:updateSettings", { organizationId: ui.organizationId, patch: { approval: { holdHours: 24 } } }, { as: ui.admin });
      await page.reload();
      await seeText(page, /Em quais casos/);
      await page.evaluate(() => document.getElementById("customer-notice-expired")?.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(800);
      t.expect(!(await box.isDisabled()), "com o prazo ligado: a caixa fica habilitada");
      await page.getByText("Pedido que venceu sem resposta", { exact: true }).click();
      await page.waitForTimeout(1500);
      const cfg = t.call("schedulingConfig:getConfig", { organizationId: ui.organizationId, closuresFrom: "2026-01-01" }, { as: ui.admin });
      t.eq(cfg.settings.customerNotices.expired, true, "marcar a caixa grava customerNotices.expired");
      t.note(`print: ${await shot(page, "T2-2-caixa-ligada-com-prazo")}`);
      t.eq(errors, [], "sem erro no console da tela");
    } finally {
      await closeUi();
    }

    // === 2. Backend: com a caixa ligada, vence = UMA mensagem; recusar, desfazer, vencer de novo = nenhuma repetida ===
    const w = mk(true);
    const id = propose(w, w.ana, 3);
    tick(w, 25);
    const a1 = t.call("e2eLocalSeed:rawAppointment", { id });
    t.eq(a1.needsAttention?.code, "proposal_expired", "o pedido venceu (proposal_expired)");
    t.waitFor(() => expiredMsgs(w).length >= 1, { what: "a mensagem de vencimento", timeoutMs: 60_000 });
    t.sleep(12_000);
    const m1 = expiredMsgs(w);
    t.eq(m1.length, 1, "vencer com a caixa ligada: UMA mensagem de vencimento");
    t.expect(/n[aã]o foi confirmado a tempo/.test(m1[0].content) && !/Sala Secreta|99/.test(m1[0].content), `texto do vencimento sem sala nem preco (${m1[0].content})`);
    // Recusar o vencido (nao avisa de novo), desfazer, e a equipe nao recebe outro aviso de vencimento.
    t.call("schedulingMutations:cancelAppointment", { organizationId: w.organizationId, appointmentId: id }, as(w));
    t.call("schedulingMutations:undoAppointmentStatus", { organizationId: w.organizationId, appointmentId: id }, as(w));
    tick(w, 60); // vence de novo (se o prazo recomeca)
    t.sleep(14_000);
    const a2 = t.call("e2eLocalSeed:rawAppointment", { id });
    t.note(`depois de desfazer e +60 h: status=${a2.status}, needsAttention=${a2.needsAttention?.code ?? "nenhum"}`);
    const all = t.comms(w);
    t.eq(expiredMsgs(w).length, 1, `recusa, desfaz e vence de novo: nenhuma 'vencido' repetida (mensagens: ${JSON.stringify(all.messages.map((m) => m.event))}; avisos: ${JSON.stringify(all.notices.map((n) => `${n.event}:${n.status}${n.reason ? ":" + n.reason : ""}`))})`);
    t.eq(all.messages.filter((m) => m.event !== "expired").length, 0, "nem mensagem de recusa depois do vencimento (cancelar o vencido nao avisa)");

    // === 3. Controle: caixa desligada (padrao) = nenhuma mensagem de vencimento ===
    const off = mk(false);
    propose(off, off.ana, 3);
    tick(off, 25);
    t.sleep(13_000);
    t.eq(t.comms(off).messages.length, 0, "caixa 'vencido' desligada: nenhuma mensagem ao cliente");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
