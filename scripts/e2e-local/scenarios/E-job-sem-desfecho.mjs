import { localAt, localDateOf } from "../lib.mjs";

const jobStats = (t, since) => {
  const rows = t.call("e2eLocalSeed:schedulerStats", since ? { since } : {});
  const by = (pred) => rows.filter(pred).reduce((n, r) => n + r.count, 0);
  const job = (r) => r.name.startsWith("schedulingJobs");
  return {
    rows,
    orgRuns: by((r) => r.name.includes("internalOutcomePendingOrg") && r.state === "success"),
    contRuns: by((r) => r.name.includes("internalOutcomePendingOrg#continuation") && r.state === "success"),
    jobPending: by((r) => job(r) && (r.state === "pending" || r.state === "inProgress")),
    jobFailed: by((r) => job(r) && r.state === "failed"),
    anyFailed: rows.filter((r) => r.state === "failed"),
    anyPending: by((r) => r.state === "pending" || r.state === "inProgress"),
  };
};

// E. Job horario "sem desfecho" no runtime real: >100 num status (continuacao paginada), varios status,
//    proposta pending_approval vencida, aviso diario uma unica vez.
export default {
  id: "E",
  title: "Job horario sem desfecho: >100 num status (paginacao real), propostas vencidas, aviso diario 1x",
  async run(t) {
    const s = t.seed();
    const org = s.organizationId;
    // Relogio simulado: amanha ao meio-dia local (passa de noticeHour=8). "Ontem" do aviso = hoje local.
    const simNow = localAt(1, 12);
    const yesterday = localAt(0, 10);
    const yDate = localDateOf(yesterday);
    const seedRows = (status, count, startTime, localDate = yDate) =>
      t.call("e2eLocalSeed:seedPastAppointments", { organizationId: org, serviceId: s.serviceId, resourceId: s.roomA, status, count, startTime, localDate });
    seedRows("scheduled", 105, yesterday); // > OUTCOME_SCAN_PAGE (100): exige continuacao paginada
    seedRows("confirmed", 3, yesterday + 3 * 3600_000);
    seedRows("checked_in", 2, yesterday + 4 * 3600_000);
    seedRows("pending_approval", 1, localAt(0, 9)); // proposta vencida (horario passou)
    // Controles que NAO podem ser mexidos:
    seedRows("scheduled", 1, simNow - 30 * 60_000, localDateOf(simNow)); // terminou ha 0 min (< folga de 120)
    seedRows("pending_approval", 1, simNow + 3600_000, localDateOf(simNow)); // proposta futura

    const t0 = Date.now();
    const before = jobStats(t, t0);
    const tick = () => t.call("schedulingJobs:internalOutcomePendingTick", { now: simNow });
    tick();
    t.waitFor(() => {
      const st = jobStats(t, t0);
      return st.jobPending === 0 && st.orgRuns > before.orgRuns;
    }, { what: "o scheduler terminar o job" });
    t.sleep(2500); // continuacoes agendadas depois da primeira rodada
    t.waitFor(() => jobStats(t, t0).jobPending === 0, { what: "continuacoes terminarem" });

    const st1 = jobStats(t, t0);
    const ins1 = t.call("e2eLocalSeed:inspectOrg", { organizationId: org });
    const row = (st) => ins1.byStatus.find((r) => r.status === st);
    t.eq([row("scheduled").total, row("scheduled").marked], [106, 105], "scheduled: 105 de 106 marcados (o recem-terminado fica)");
    t.eq([row("confirmed").total, row("confirmed").marked], [3, 3], "confirmed: 3 marcados");
    t.eq([row("checked_in").total, row("checked_in").marked], [2, 2], "checked_in: 2 marcados");
    t.eq([row("pending_approval").total, row("pending_approval").attention], [2, 1], "pending_approval: so a vencida ganha needsAttention");
    const runs = st1.orgRuns - before.orgRuns;
    const conts = st1.contRuns - before.contRuns;
    t.expect(conts >= 2, `continuacao PAGINADA rodou no runtime real (${conts} continuacoes; esperado >= 2: pagina cheia + pagina final)`);
    t.eq(st1.jobFailed, 0, "nenhuma funcao do job terminou em failed");
    t.eq(st1.anyFailed.length, 0, `nenhuma funcao agendada em failed (${JSON.stringify(st1.anyFailed)})`);
    t.eq(ins1.noticeStamp, localDateOf(simNow), "carimbo do aviso diario = dia local simulado");
    const notice = (ins1.notifications.find((n) => n.type === "appointment_no_outcome") ?? { count: 0 }).count;
    t.expect(notice >= 1, `aviso diario saiu (${notice} sino(s))`);
    t.note(`internalOutcomePendingOrg=${runs}x (${conts} continuacoes), avisos=${notice}, carimbo=${ins1.noticeStamp}`);

    // 2a rodada no mesmo dia: idempotente (nada novo marcado, aviso nao repete, nada falha).
    tick();
    t.sleep(2500);
    t.waitFor(() => jobStats(t, t0).jobPending === 0, { what: "2a rodada terminar" });
    const ins2 = t.call("e2eLocalSeed:inspectOrg", { organizationId: org });
    const st2 = jobStats(t, t0);
    t.eq(ins2.byStatus, ins1.byStatus, "2a rodada nao altera marcas");
    t.eq((ins2.notifications.find((n) => n.type === "appointment_no_outcome") ?? { count: 0 }).count, notice, "aviso diario NAO repete");
    t.eq(st2.anyFailed.length, 0, "2a rodada sem funcao em failed");
  },
};
