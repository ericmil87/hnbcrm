import { localAt } from "../lib.mjs";
import { openAs, shot, detailUrl, seeText, bodyText, closeUi } from "../ui.mjs";

// T6. Barra de acoes do detalhe em UMA linha em 360 px e em 320 px (todos os status com barra), sem rolagem horizontal;
//     "Cancelar" mora dentro do "..." e a confirmacao traz o resumo do horario (cliente, servico, dia e hora).
export default {
  id: "T6",
  title: "Barra do detalhe em uma linha (360 e 320 px) e Cancelar dentro de '...' com resumo na confirmacao",
  async run(t) {
    const w = t.world({ ai: true });
    const org = w.organizationId;
    const edit = { as: w.edit };
    const status = (id, to) => t.call("schedulingMutations:setAppointmentStatus", { organizationId: org, appointmentId: id, to }, edit);
    const book = (who, day, hour) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: localAt(day, hour), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [w.roomA] }, edit).appointmentIds[0];
    const cases = [];
    cases.push({ name: "marcado", id: book(w.ana, 2, 10), start: localAt(2, 10) });
    const conf = book(w.bia, 3, 10);
    status(conf, "confirmed");
    cases.push({ name: "confirmado", id: conf, start: localAt(3, 10) });
    const prop = t.call("schedulingMutations:internalBookAppointment", { organizationId: org, serviceId: w.consultaId, startTime: localAt(4, 10), contactId: w.ana.contactId, conversationId: w.ana.conversationId, actor: { type: "ai", memberId: w.aiId, conversationId: w.ana.conversationId }, origin: "ai", resourceIds: [w.pro] });
    t.expect(prop.ok && prop.status === "pending_approval", `pedido da IA pendente (${JSON.stringify(prop).slice(0, 200)})`);
    cases.push({ name: "pedido", id: prop.appointmentId, start: localAt(4, 10) });
    const chk = book(w.bia, 5, 10);
    status(chk, "confirmed");
    status(chk, "checked_in");
    cases.push({ name: "chegou", id: chk, start: localAt(5, 10) });

    for (const width of [360, 320]) {
      const { page, errors } = await openAs(w.admin, { width, height: 740 });
      try {
        for (const c of cases) {
          await page.goto(detailUrl(c.id, c.start));
          await page.getByRole("button", { name: "Mais ações do horário" }).waitFor({ timeout: 20_000 });
          await page.waitForTimeout(500);
          const m = await page.evaluate(() => {
            const more = document.querySelector('button[aria-label="Mais ações do horário"]');
            const bar = more?.closest('[role="group"]');
            const btns = bar ? [...bar.querySelectorAll("button")] : [];
            const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top));
            const right = Math.max(...btns.map((b) => b.getBoundingClientRect().right));
            return { n: btns.length, tops, right, vw: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, labels: btns.map((b) => (b.getAttribute("aria-label") ?? b.innerText).trim()) };
          });
          t.expect(m.n >= 2 && new Set(m.tops).size === 1, `${width}px, ${c.name}: barra em UMA linha (tops ${JSON.stringify(m.tops)}; botoes ${JSON.stringify(m.labels)})`);
          t.expect(m.right <= m.vw + 1 && m.sw <= m.vw + 1, `${width}px, ${c.name}: sem rolagem horizontal (direita ${m.right}, tela ${m.vw}, doc ${m.sw})`);
          t.expect(!m.labels.some((l) => /^cancelar/i.test(l)), `${width}px, ${c.name}: nao ha 'Cancelar' solto na barra (${JSON.stringify(m.labels)})`);
          if (c.name === "marcado" || c.name === "pedido") t.note(`print: ${await shot(page, `T6-barra-${width}-${c.name}`)}`);
        }
        t.eq(errors, [], `${width}px: sem erro no console da tela`);
      } finally {
        await page.context().close();
      }
    }

    // Cancelar dentro do "..." com resumo na confirmacao (360 px).
    const { page } = await openAs(w.admin);
    try {
      await page.goto(detailUrl(cases[0].id, cases[0].start));
      await page.getByRole("button", { name: "Mais ações do horário" }).click();
      const items = await page.getByRole("menuitem").allInnerTexts();
      t.expect(items.some((i) => /cancelar/i.test(i)), `'Cancelar' esta no menu '...' (${JSON.stringify(items)})`);
      t.note(`print: ${await shot(page, "T6-menu-mais-acoes")}`);
      await page.getByRole("menuitem", { name: /cancelar/i }).click();
      const dlg = page.getByRole("dialog").last();
      await dlg.waitFor({ timeout: 10_000 });
      const dtxt = (await dlg.innerText()).replace(/\s+/g, " ");
      t.note(`print: ${await shot(page, "T6-confirmacao-de-cancelar")}`);
      t.expect(/Ana/.test(dtxt) && /Corte/.test(dtxt) && /10:00/.test(dtxt), `a confirmacao traz o resumo (cliente, servico, hora): ${dtxt.slice(0, 300)}`);
      t.eq(t.call("e2eLocalSeed:rawAppointment", { id: cases[0].id }).status, "scheduled", "so abrir a confirmacao nao cancela");
    } finally {
      await closeUi();
    }
  },
};
