import { openAs, shot, APP_URL, closeUi } from "../ui.mjs";

// T9. Densidade da Agenda (altura REAL da grade do dia: 24 h x 44/56/72 px): sem preferencia salva, "Confortavel" (72) no toque e
//     "Padrao" (56) no computador; preferencia salva (Compacta, 44) mantida no toque.
//     Observacao (nao reprova): o menu da barra no CELULAR nao traz as opcoes de densidade (so o do computador), entao no celular
//     a pessoa nao consegue escolher outra densidade; a preferencia salva so existe se vier do mesmo aparelho em tela larga.
export default {
  id: "T9",
  title: "Densidade: 'Confortavel' por padrao no toque (grade de 72 px/h), 'Padrao' no computador, preferencia salva mantida",
  async run(t) {
    const w = t.world();
    const key = `hnbcrm:agenda:prefs:v1:${w.organizationId}`;
    const cases = [
      { label: "celular-sem-preferencia", opts: { width: 360, height: 740, touch: true, storage: {} }, hourPx: 72 },
      { label: "celular-preferencia-compacta", opts: { width: 360, height: 740, touch: true, storage: { [key]: JSON.stringify({ density: "compacta" }) } }, hourPx: 44 },
      { label: "celular-preferencia-padrao", opts: { width: 360, height: 740, touch: true, storage: { [key]: JSON.stringify({ density: "padrao" }) } }, hourPx: 56 },
      { label: "computador-sem-preferencia", opts: { width: 1280, height: 800, touch: false, storage: {} }, hourPx: 56 },
    ];
    for (const c of cases) {
      const { page, errors } = await openAs(w.admin, c.opts);
      try {
        await page.goto(`${APP_URL}/app/calendario?visao=dia`);
        await page.waitForFunction(() => [...document.querySelectorAll("[style]")].some((e) => parseFloat(e.style.height) > 1000), null, { timeout: 20_000 });
        const gridH = await page.evaluate(() => Math.max(...[...document.querySelectorAll("[style]")].map((e) => (e.style.height.endsWith("px") ? parseFloat(e.style.height) : 0))));
        t.note(`print: ${await shot(page, `T9-${c.label}`)}`);
        t.eq(Math.round(gridH / 24), c.hourPx, `${c.label}: altura de uma hora na grade (${Math.round(gridH)} px em 24 h)`);
        t.eq(errors, [], `${c.label}: sem erro no console`);
      } finally {
        await page.context().close();
      }
    }
    await closeUi();
  },
};
