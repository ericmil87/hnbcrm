/**
 * Fecha limpo os jobs agendados que sobram no fim de um teste convex-test (ex.: o `internalBump` do
 * painel /admin, agendado por canal conectado/primeiro pagamento/heartbeat). Sem isto, o job dispara
 * depois do teste ("Write outside of transaction ...;_scheduled_functions"). Padrão do projeto:
 * cancelar os `pending` em `t.run` e então `finishInProgressScheduledFunctions`.
 *
 * Uso: `import { trackT } from "./lib/pendingJobs.test-helper";` e `const t = trackT(convexTest(schema, modules));`.
 * O `afterEach` é registrado aqui, na importação.
 */
import { afterEach } from "vitest";
import type { TestConvex } from "convex-test";

const tracked = new Set<TestConvex<any>>();

export function trackT<T extends TestConvex<any>>(t: T): T {
  tracked.add(t);
  return t;
}

/** Cancela os jobs `pending` de um `t` e deixa terminar o que já estava em andamento. */
export async function cancelPendingJobs(t: TestConvex<any>): Promise<void> {
  await t.run(async (ctx: any) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
}

afterEach(async () => {
  const list = [...tracked];
  tracked.clear();
  for (const t of list) {
    try {
      await cancelPendingJobs(t);
    } catch {
      // `t` já descartado ou teste que usou outro mecanismo: nada a limpar.
    }
  }
});
