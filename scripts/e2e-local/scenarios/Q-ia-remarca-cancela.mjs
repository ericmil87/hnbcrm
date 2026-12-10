import { localAt, localDateOf } from "../lib.mjs";

// Q. IA remarca/cancela (#231) atras de `ai.changeToolsEnabled`. Sem modelo real: o cenario faz o papel do modelo e chama as
//    tools INTERNAS (`schedulingAi:internal*`, as mesmas que o atendente chama) com os ids que o claim passaria. As duas pontas do
//    commit do atendente (oferta/pergunta MOSTRADA ao cliente; cliente RESPONDE) sao simuladas por `e2eLocalChat:aiShows/clientSays`.
//    NAO coberto: o loop do atendente (prompt, registry por turno, guard/juiz de afirmacao): exige modelo.
export default {
  id: "Q",
  title: "IA remarca/cancela: flag por ops (dryRun), propoe x marca sozinha, pergunta canonica, SIM x 'manter, sim'/'ok obrigado', 24 h, teto 2/dia, flag off",
  async run(t) {
    const tool = (w, who, fn, args = {}) =>
      t.call(`schedulingAi:${fn}`, { organizationId: w.organizationId, agentMemberId: w.aiId, conversationId: who.conversationId, argsJson: JSON.stringify(args) });
    const ctxBlock = (w, who) => t.call("schedulingAi:internalContextBlock", { organizationId: w.organizationId, agentMemberId: w.aiId, conversationId: who.conversationId, now: Date.now() });
    const ops = (w, enabled, dryRun) => t.call("opsSchedChangeTools:internalSetChangeToolsEnabled", { organizationId: w.organizationId, enabled, operator: "e2e-local", ...(dryRun === false ? { dryRun: false } : {}) });
    const settings = (w, ai) => t.call("schedulingConfig:updateSettings", { organizationId: w.organizationId, patch: { ai }, aiAutoAck: true }, { as: w.admin });
    const book = (w, who, day, hour = 10) =>
      t.call("schedulingMutations:bookAppointment", { organizationId: w.organizationId, serviceId: w.serviceId, startTime: localAt(day, hour), contactId: who.contactId, leadId: who.leadId, conversationId: who.conversationId, resourceIds: [w.roomA] }, { as: w.edit }).appointmentIds[0];
    const says = (w, who, text) => t.call("e2eLocalChat:clientSays", { organizationId: w.organizationId, conversationId: who.conversationId, text });
    const shows = (w, who, text, cancelPromptCode) => t.call("e2eLocalChat:aiShows", { organizationId: w.organizationId, conversationId: who.conversationId, text, ...(cancelPromptCode ? { cancelPromptCode } : {}) });
    const errOf = (o) => o.result.error ?? "";
    const view = (id, w) => t.call("scheduling:getAppointment", { appointmentId: id }, { as: w.admin }).appointment;
    /** Remarca: busca, "mostra" as ofertas, o cliente escolhe, troca. Devolve o resultado da troca. */
    const rescheduleCycle = (w, who, onDay) => {
      const f = tool(w, who, "internalFindRescheduleTimes", { dateRef: localDateOf(localAt(onDay, 10)) });
      if (f.result.status === "erro" || !f.control.codes?.length) return { find: f };
      const labels = [...String(f.result.resultado).matchAll(/^h\d+ — (.+)$/gm)].map((x) => x[1]);
      t.expect(labels.length > 0, "a busca de remarcacao devolveu horarios");
      t.expect(shows(w, who, `Para a troca, tenho ${labels.slice(0, 2).join(" ou ")}. Qual prefere?`) > 0, "ofertas marcadas como mostradas");
      t.sleep(400);
      says(w, who, "Pode ser o primeiro");
      return { find: f, done: tool(w, who, "internalRescheduleToOfferedTime", { offer: f.control.codes[0] }) };
    };

    // === Flag desligada: tools ausentes -------------------------------------------------------------------------------------------
    const W0 = t.world({ ai: true });
    settings(W0, { cancel: "auto", reschedule: "propose" });
    const a0 = book(W0, W0.ana, 3);
    t.eq(ctxBlock(W0, W0.ana).tools.change, undefined, "flag desligada: o contexto nao oferece as tools de mudanca");
    for (const [fn, args] of [["internalFindRescheduleTimes", { dateRef: "amanha" }], ["internalRescheduleToOfferedTime", { offer: "h1" }], ["internalRequestCancel", {}], ["internalConfirmCancel", { code: "c1" }]]) {
      t.eq(errOf(tool(W0, W0.ana, fn, args)), "ferramenta_indisponivel", `flag desligada: ${fn} recusa com ferramenta_indisponivel`);
    }
    // Ops: dryRun (padrao) nao grava; de verdade liga; auditoria.
    const dry = ops(W0, true);
    t.eq([dry.dryRun, dry.before, dry.after, dry.changed], [true, false, false, true], "dryRun: mostra o que mudaria e nao grava");
    t.eq(ctxBlock(W0, W0.ana).tools.change, undefined, "depois do dryRun a flag continua desligada");
    const real = ops(W0, true, false);
    t.eq([real.dryRun, real.before, real.after], [false, false, true], "ops de verdade: liga");
    t.expect(ctxBlock(W0, W0.ana).tools.change?.cancelMinNoticeHours === 24, "flag ligada: contexto oferece as tools; antecedencia minima padrao 24 h");

    // === Remarcar em "Propoe" ---------------------------------------------------------------------------------------------------------
    const W1 = t.world({ ai: true });
    ops(W1, true, false);
    settings(W1, { reschedule: "propose" });
    const a1 = book(W1, W1.ana, 3);
    const p = rescheduleCycle(W1, W1.ana, 4);
    t.eq(p.done.control.change?.kind, "proposed", `Propoe: a IA PEDE a troca (${JSON.stringify(p.done.result).slice(0, 160)})`);
    t.eq(view(a1, W1).status, "scheduled", "o horario original continua valendo");
    const pend = t.call("scheduling:listPending", { organizationId: W1.organizationId, now: Date.now() }, { as: W1.admin });
    t.expect(pend.approvals.length >= 1, "o pedido de troca aguarda aprovacao na fila da equipe");

    // === Remarcar em "Marca sozinha" + teto de 2 mudancas por dia ---------------------------------------------------------------------
    const W2 = t.world({ ai: true });
    ops(W2, true, false);
    settings(W2, { reschedule: "auto" });
    const a2 = book(W2, W2.ana, 3);
    const r1 = rescheduleCycle(W2, W2.ana, 4);
    t.eq(r1.done.control.change?.kind, "rescheduled", `Marca sozinha: troca feita (${JSON.stringify(r1.done.result).slice(0, 160)})`);
    t.eq(view(a2, W2).status, "rescheduled", "o horario antigo foi remarcado");
    const newStart = r1.done.control.change.to;
    const live = t.call("scheduling:listAgendaDay", { organizationId: W2.organizationId, localDate: localDateOf(newStart) }, { as: W2.admin }).appointments.filter((x) => x.status === "scheduled");
    t.expect(live.some((x) => x.startTime === newStart), "o novo horario esta marcado");
    const r2 = rescheduleCycle(W2, W2.ana, 5);
    t.eq(r2.done?.control.change?.kind, "rescheduled", "2a troca no dia: feita");
    const r3 = rescheduleCycle(W2, W2.ana, 6);
    t.expect(r3.done === undefined && r3.find.control.handoff === true, `3a troca no dia: barrada pelo teto de 2 mudancas/dia, com repasse (${JSON.stringify(r3.find.result).slice(0, 200)})`);

    // === Cancelar: pergunta canonica do servidor, lista branca da resposta ----------------------------------------------------------------
    const W3 = t.world({ ai: true });
    ops(W3, true, false);
    settings(W3, { cancel: "auto" });
    const a3 = book(W3, W3.ana, 3);
    const ask = () => {
      const q = tool(W3, W3.ana, "internalRequestCancel");
      t.expect(q.control.cancelPrompt, `requestCancel devolve a pergunta canonica (${JSON.stringify(q.result).slice(0, 160)})`);
      return q.control.cancelPrompt;
    };
    let prompt = ask();
    t.expect(/Responda SIM para cancelar ou N[AÃ]O para manter\./.test(prompt.text) && /Corte/.test(prompt.text) && /10:00/.test(prompt.text), `pergunta do servidor: dia, hora, servico e 'Responda SIM...' (${prompt.text})`);
    t.eq(errOf(tool(W3, W3.ana, "internalConfirmCancel", { code: prompt.code })), "aguarde_resposta_do_cliente", "confirmar sem a pergunta ter SAIDO: recusado");
    shows(W3, W3.ana, prompt.text, prompt.code);
    t.sleep(400);
    says(W3, W3.ana, "manter, sim");
    t.eq(errOf(tool(W3, W3.ana, "internalConfirmCancel", { code: prompt.code })), "cliente_nao_confirmou", "'manter, sim' NAO cancela");
    t.eq(view(a3, W3).status, "scheduled", "continua marcado depois do 'manter, sim'");
    prompt = ask();
    shows(W3, W3.ana, prompt.text, prompt.code);
    t.sleep(400);
    says(W3, W3.ana, "ok obrigado");
    t.eq(errOf(tool(W3, W3.ana, "internalConfirmCancel", { code: prompt.code })), "confirmacao_nao_clara", "'ok obrigado' (cortesia sozinha) NAO cancela");
    t.eq(view(a3, W3).status, "scheduled", "continua marcado depois do 'ok obrigado'");
    prompt = ask();
    shows(W3, W3.ana, prompt.text, prompt.code);
    t.sleep(400);
    says(W3, W3.ana, "sim");
    const cancelled = tool(W3, W3.ana, "internalConfirmCancel", { code: prompt.code });
    t.eq(cancelled.control.change?.kind, "cancelled", `'sim' cancela (${JSON.stringify(cancelled.result).slice(0, 160)})`);
    const after = view(a3, W3);
    t.eq([after.status, after.cancelledByClass], ["cancelled", "client"], "cancelado como ato do cliente (a IA so executou)");

    // === Antecedencia minima ---------------------------------------------------------------------------------------------------------------
    const W4 = t.world({ ai: true });
    ops(W4, true, false);
    settings(W4, { cancel: "auto", cancelMinNoticeHours: 72 });
    book(W4, W4.ana, 2); // 34-58 h a frente
    const blocked = tool(W4, W4.ana, "internalRequestCancel");
    t.expect(!blocked.control.cancelPrompt && blocked.control.handoff === true, `a 72 h de antecedencia, horario a menos disso: nao cancela e repassa (${JSON.stringify(blocked.result).slice(0, 200)})`);
    settings(W4, { cancelMinNoticeHours: 24 });
    // (o repasse acima abriu handoff no lead da Ana e a IA nao mexe mais nele: a prova com 24 h usa a Bia, mesmo horario)
    book(W4, W4.bia, 2);
    t.expect(tool(W4, W4.bia, "internalRequestCancel").control.cancelPrompt, "a 24 h (padrao), o mesmo horario (>= 34 h) pode ser cancelado");

    // === Flag desligada de novo: as tools somem ------------------------------------------------------------------------------------------------
    const off = ops(W1, false, false);
    t.eq([off.before, off.after], [true, false], "ops desliga");
    t.eq(ctxBlock(W1, W1.ana).tools.change, undefined, "flag desligada de novo: contexto sem tools de mudanca");
    t.eq(errOf(tool(W1, W1.ana, "internalRequestCancel")), "ferramenta_indisponivel", "e o executor recusa");
    t.eq(t.failedScheduled().length, 0, "nenhuma funcao agendada em failed");
  },
};
