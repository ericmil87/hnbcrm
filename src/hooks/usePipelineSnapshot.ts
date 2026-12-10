import { useCallback, useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { shouldRefreshSnapshot } from "@/lib/dashboardOverview";

export type PipelineSnapshot = FunctionReturnType<typeof api.dashboard.getPipelineOverview>;

interface SnapshotState {
  data: PipelineSnapshot | null;
  fetchedAt: number | null;
  loading: boolean;
  failed: boolean;
}

const EMPTY: SnapshotState = { data: null, fetchedAt: null, loading: true, failed: false };

/**
 * Estoque do funil SEM assinatura ("foto"): `getPipelineOverview` lê os leads do funil, e lead é
 * regravado a cada mensagem; assinado, rodaria de novo a cada mensagem da conta. Aqui ele é pedido
 * ao abrir, a cada 5 min com a aba visível, ao voltar para a aba depois disso e no `refresh()`.
 * Cada org tem o seu ciclo: trocar de org descarta a resposta atrasada da anterior.
 */
export function usePipelineSnapshot(organizationId: Id<"organizations">) {
  const convex = useConvex();
  const [state, setState] = useState<SnapshotState>(EMPTY);
  // Ciclo atual (muda a cada org/efeito): resposta de um ciclo antigo é ignorada.
  const cycle = useRef<{ org: Id<"organizations">; cancelled: boolean; inFlight: boolean; fetchedAt: number | null } | null>(null);

  const load = useCallback(async () => {
    const c = cycle.current;
    if (!c || c.cancelled || c.inFlight) return;
    c.inFlight = true;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await convex.query(api.dashboard.getPipelineOverview, { organizationId: c.org });
      if (c.cancelled) return;
      const fetchedAt = Date.now();
      c.fetchedAt = fetchedAt;
      setState({ data, fetchedAt, loading: false, failed: false });
    } catch {
      if (!c.cancelled) setState((s) => ({ ...s, loading: false, failed: true }));
    } finally {
      c.inFlight = false;
    }
  }, [convex]);

  useEffect(() => {
    const c = { org: organizationId, cancelled: false, inFlight: false, fetchedAt: null as number | null };
    cycle.current = c;
    setState(EMPTY);
    void load();
    const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
    const maybeRefresh = () => {
      if (shouldRefreshSnapshot(c.fetchedAt, Date.now(), visible())) void load();
    };
    // Confere a cada minuto (só no cliente); o servidor só é chamado quando passou o intervalo.
    const timer = setInterval(maybeRefresh, 60_000);
    document.addEventListener("visibilitychange", maybeRefresh);
    return () => {
      c.cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", maybeRefresh);
    };
  }, [load, organizationId]);

  return { ...state, refresh: load };
}
