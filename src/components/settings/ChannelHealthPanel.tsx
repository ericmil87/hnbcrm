import { useCallback, useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { useNow } from "@/hooks/useNow";
import { canRefresh, statsWindowStart } from "@/lib/channelHealthRefresh";
import {
  ChannelHealthPanelView,
  type ChannelHealthStats,
  type ChannelHealthStatus,
} from "./ChannelHealthPanelView";

interface State {
  stats: ChannelHealthStats | null;
  status: ChannelHealthStatus;
  updatedAt: number | null;
}

const INITIAL: State = { stats: null, status: "loading", updatedAt: null };

/**
 * Consulta única sob demanda (sem assinatura): `getChannelStats` lê mensagens, que mudam a cada
 * envio/recibo; assinada, reexecutaria a cada mensagem enquanto a tela ficasse aberta. Busca ao
 * montar, ao trocar de org/canal e no botão "Atualizar" (piso de 60 s). Sem timer de busca.
 */
export function ChannelHealthPanel({
  organizationId,
  configId,
  className,
}: {
  organizationId: Id<"organizations">;
  /** Canal Meta específico (Instagram / Messenger); sem ele, o painel do WhatsApp. */
  configId?: Id<"channelConfigs">;
  className?: string;
}) {
  const convex = useConvex();
  const [state, setState] = useState<State>(INITIAL);
  const now = useNow(true, 15_000);
  // Ciclo atual (muda a cada org/canal): resposta de um ciclo antigo ou após desmontar é ignorada.
  const cycle = useRef<{ cancelled: boolean; inFlight: boolean } | null>(null);

  const load = useCallback(async () => {
    const c = cycle.current;
    if (!c || c.cancelled || c.inFlight) return;
    c.inFlight = true;
    setState((s) => ({ ...s, status: "loading" }));
    try {
      const fetchedAt = Date.now();
      const since = statsWindowStart(fetchedAt);
      const stats = await convex.query(
        api.channelConfigs.getChannelStats,
        configId ? { organizationId, since, configId } : { organizationId, since }
      );
      if (c.cancelled) return;
      setState({ stats, status: "ready", updatedAt: Date.now() });
    } catch {
      if (!c.cancelled) setState((s) => ({ ...s, status: "error" }));
    } finally {
      c.inFlight = false;
    }
  }, [convex, organizationId, configId]);

  useEffect(() => {
    const c = { cancelled: false, inFlight: false };
    cycle.current = c;
    setState(INITIAL);
    void load();
    return () => {
      c.cancelled = true;
    };
  }, [load]);

  return (
    <ChannelHealthPanelView
      stats={state.stats}
      status={state.status}
      updatedAt={state.updatedAt}
      now={Math.max(now, state.updatedAt ?? 0)}
      canRefresh={state.status === "error" || canRefresh(state.updatedAt, Math.max(now, state.updatedAt ?? 0))}
      onRefresh={() => void load()}
      className={className}
    />
  );
}
