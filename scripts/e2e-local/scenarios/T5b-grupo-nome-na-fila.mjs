import { localAt, localDateOf } from "../lib.mjs";
import { openAs, shot, seeText, bodyText, APP_URL, closeUi } from "../ui.mjs";

// T5B. Remarcar um membro do grupo PELA FILA de pendencias (resolver de conflito -> Remarcar): a revisao tem de nomear quem muda
//      ("Só o horário de Ana muda."), como no detalhe. DEFEITO ENCONTRADO: pela fila a folha abre com `who={}` e a revisao diz
//      "Só o horário de Cliente desta conversa muda." (e o campo Cliente tambem mostra "Cliente desta conversa").
export default {
  id: "T5B",
  title: "Grupo: remarcar pela fila nomeia quem muda (esperado 'Ana'; defeito: 'Cliente desta conversa')",
  async run(t) {
    const w = t.world();
    const org = w.organizationId;
    const roomC = t.call("e2eLocalWorld:seedRoom", { organizationId: org, name: "Sala Secreta C" });
    const start = localAt(2, 18);
    const r = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: start, contactId: w.ana.contactId, leadId: w.ana.leadId, conversationId: w.ana.conversationId, resourceIds: [w.roomA], companions: [{ guestName: "Carla Convidada", resourceIds: [w.roomB] }, { guestName: "Davi Convidado", resourceIds: [roomC] }] }, { as: w.edit });
    t.call("e2eLocalSeed:seedConflict", { organizationId: org, appointmentId: r.appointmentIds[0], resourceId: w.roomA, localDate: localDateOf(start) });
    const { page } = await openAs(w.admin);
    try {
      await page.goto(`${APP_URL}/app/calendario?pendencias=1`);
      await page.getByRole("button", { name: "Resolver" }).first().click();
      await page.getByRole("button", { name: /Remarcar/ }).first().click();
      await page.getByText("06:00").first().click();
      await seeText(page, /continuam às 18:00/);
      const txt = await bodyText(page);
      t.note(`print: ${await shot(page, "T5B-1-fila-nome-generico")}`);
      t.expect(/Só o horário de Ana muda\./.test(txt), `a revisao pela fila nomeia quem muda: ${txt.match(/Só o horário de [^.]*muda\./)?.[0]}`);
    } finally {
      await closeUi();
    }
  },
};
