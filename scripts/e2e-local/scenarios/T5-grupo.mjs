import { localAt, localDateOf } from "../lib.mjs";
import { openAs, shot, detailUrl, seeText, bodyText, APP_URL, closeUi } from "../ui.mjs";

// T5. Grupo (mesmo partyKey): o detalhe mostra "Grupo de N" com os irmaos tocaveis, e remarcar UM (pelo detalhe e pela fila de
//     pendencias/grade, `ConflictResolverSheet`) mostra quantos ficam e a hora deles antes de confirmar.
export default {
  id: "T5",
  title: "Grupo: 'Grupo de 3' com irmaos tocaveis (360x740); remarcar um (detalhe e fila) diz quantos ficam e as 18:00 deles",
  async run(t) {
    const w = t.world();
    const org = w.organizationId;
    const roomC = t.call("e2eLocalWorld:seedRoom", { organizationId: org, name: "Sala Secreta C" });
    const start = localAt(2, 18);
    const r = t.call("schedulingMutations:bookAppointment", { organizationId: org, serviceId: w.serviceId, startTime: start, contactId: w.ana.contactId, leadId: w.ana.leadId, conversationId: w.ana.conversationId, resourceIds: [w.roomA], companions: [{ guestName: "Carla Convidada", resourceIds: [w.roomB] }, { guestName: "Davi Convidado", resourceIds: [roomC] }] }, { as: w.edit });
    t.eq(r.appointmentIds.length, 3, "grupo de 3 marcado");
    const [titular, carla, davi] = r.appointmentIds;

    // --- backend: party no detalhe ---
    const d = t.call("scheduling:getAppointment", { appointmentId: titular }, { as: w.admin });
    t.eq([d.party?.size, d.party?.siblings.length], [3, 2], "getAppointment: party.size 3 com 2 irmaos");
    t.eq(t.call("scheduling:getAppointment", { appointmentId: carla }, { as: w.admin }).party?.siblings.find((s) => s.isTitular)?.shortName, "Ana", "o irmao titular aparece pelo primeiro nome");

    const { page, errors } = await openAs(w.admin);
    try {
      // --- 1. detalhe do titular: Grupo de 3 + irmaos tocaveis ---
      await page.goto(detailUrl(titular, start));
      await seeText(page, /Grupo de 3/i);
      const txt = await bodyText(page);
      t.expect(/Carla Convidada · 18:00/.test(txt) && /Davi Convidado · 18:00/.test(txt), "os dois irmaos aparecem com a hora");
      t.note(`print: ${await shot(page, "T5-1-grupo-de-3-detalhe")}`);
      await page.getByRole("button", { name: /Abrir o horário de Carla/ }).click();
      await page.waitForFunction((id) => location.search.includes(id), carla, { timeout: 10_000 });
      await seeText(page, /Grupo de 3/i);
      t.expect(/Cliente\s*\n?\s*Carla Convidada|Carla Convidada/.test(await bodyText(page)), "tocar no irmao abre o detalhe dele");
      t.expect(/Ana/.test(await bodyText(page)), "no detalhe do irmao o titular (Ana) aparece como irmao");
      t.note(`print: ${await shot(page, "T5-2-irmao-aberto")}`);

      // --- 2. remarcar pelo DETALHE: a revisao diz quantos ficam e a hora ---
      await page.goto(detailUrl(titular, start));
      await seeText(page, /Grupo de 3/i);
      await page.getByRole("button", { name: "Remarcar" }).click();
      await page.getByText("06:00").first().click();
      await seeText(page, /continuam às 18:00/);
      t.expect(/Só o horário de Ana muda\. Os outros 2 do grupo continuam às 18:00\./.test(await bodyText(page)), "detalhe: 'Só o horário de Ana muda. Os outros 2 do grupo continuam às 18:00.'");
      t.note(`print: ${await shot(page, "T5-3-remarcar-pelo-detalhe-aviso-do-grupo")}`);

      // --- 3. remarcar pela FILA/GRADE (resolver de conflito): o mesmo aviso ---
      t.call("e2eLocalSeed:seedConflict", { organizationId: org, appointmentId: titular, resourceId: w.roomA, localDate: localDateOf(start) });
      await page.goto(`${APP_URL}/app/calendario?pendencias=1`);
      await page.getByRole("button", { name: "Resolver" }).first().click();
      await page.getByRole("button", { name: /Remarcar/ }).first().click();
      await page.getByText("06:00").first().click();
      await seeText(page, /continuam às 18:00/);
      t.expect(/Os outros 2 do grupo continuam às 18:00\./.test(await bodyText(page)), "fila: 'Os outros 2 do grupo continuam às 18:00.' (o NOME de quem muda e checado em T5B)");
      t.note(`print: ${await shot(page, "T5-4-remarcar-pela-fila-aviso-do-grupo")}`);
      // Sonda (nao reprova aqui; ver T5B): remarcar o CONVIDADO pelo detalhe.
      await page.goto(detailUrl(carla, start));
      await seeText(page, /Grupo de 3/i);
      await page.getByRole("button", { name: "Remarcar" }).click();
      await page.getByText("06:00").first().click();
      await seeText(page, /continuam às 18:00/);
      t.note(`sonda convidado pelo detalhe: ${(await bodyText(page)).match(/Só o horário de [^.]*muda\./)?.[0]}`);
      t.eq(errors, [], "sem erro no console da tela");
    } finally {
      await closeUi();
    }
    // Nada foi remarcado de verdade (so olhou a revisao).
    t.eq(t.call("scheduling:getAppointment", { appointmentId: davi }, { as: w.admin }).appointment.startTime, start, "o irmao nao mudou de hora");
  },
};
