import { useCallback, useState } from "react";
import { readFieldChoice, writeFieldChoice } from "@/lib/memberFields";

/** Os campos que quem olha escolheu para o cartão da ficha; `null` = automático. */
export function useFieldChoice(organizationId: string): [string[] | null, (keys: string[]) => void] {
  const [state, setState] = useState(() => ({ organizationId, keys: readFieldChoice(organizationId) }));
  const keys = state.organizationId === organizationId ? state.keys : readFieldChoice(organizationId);
  const choose = useCallback(
    (next: string[]) => {
      writeFieldChoice(organizationId, next);
      setState({ organizationId, keys: next.length > 0 ? next : null });
    },
    [organizationId]
  );
  return [keys, choose];
}
