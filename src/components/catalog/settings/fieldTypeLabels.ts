import { t } from "@lingui/core/macro";
import type { CatalogFieldType } from "../../../../convex/lib/catalogTypes";

export function fieldTypeLabels(): Record<CatalogFieldType, string> {
  return {
    text: t`Texto`,
    number: t`Número`,
    boolean: t`Sim ou não`,
    date: t`Data`,
    select: t`Lista (uma escolha)`,
    multiselect: t`Lista (várias escolhas)`,
  };
}
