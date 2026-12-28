import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { ConvexError } from "convex/values";
import { useCardData } from "@/components/cards/CardDataProvider";
import { parseSnapshotNow, SNAPSHOT_PARAM } from "@/lib/teamSnapshotView";

/** O instante da foto que veio no endereço (`?em=`), lido uma vez ao abrir. */
export function useInitialSnapshotNow(): number | null {
  const [params] = useSearchParams();
  const [initial] = useState(() => parseSnapshotNow(params.get(SNAPSHOT_PARAM), Date.now()));
  return initial;
}

/** Depois do Atualizar (ou de um `?em=` recusado), o endereço passa a dizer o instante novo. */
export function useSyncSnapshotParam(): void {
  const { now } = useCardData();
  const [params, setParams] = useSearchParams();
  const raw = params.get(SNAPSHOT_PARAM);
  useEffect(() => {
    if (raw === null || raw === String(now)) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set(SNAPSHOT_PARAM, String(now));
        return next;
      },
      { replace: true, preventScrollReset: true }
    );
  }, [raw, now, setParams]);
}

/** Voltar de verdade quando a pessoa veio de dentro do app; senão, a tela de cima. */
export function useBack(fallback: string): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  // Lido ao abrir: a troca do `?em=` dá outra `key` à mesma entrada do histórico.
  const [key] = useState(location.key);
  return () => void (key === "default" ? navigate(fallback) : navigate(-1));
}

/** O servidor recusou (frase pronta em `ConvexError`): tentar de novo não adianta. */
export const isRefusal = (error: Error | null): boolean => error instanceof ConvexError;
