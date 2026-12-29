import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { ReplyTimeBucketKey } from "../../../../convex/lib/metricsCatalog";

/** Nome das faixas do tempo de resposta (o servidor só as tem em português). */
export const REPLY_BUCKET_LABELS: Record<ReplyTimeBucketKey, string> = defineCopy(() => ({
  lt1m: t`até 1 min`,
  lt5m: t`1 a 5 min`,
  lt15m: t`5 a 15 min`,
  lt1h: t`15 min a 1 h`,
  lt4h: t`1 a 4 h`,
  lt24h: t`4 a 24 h`,
  gte24h: t`mais de 24 h`,
}));

/** As 4 faixas de `fourBands`. */
export const FOUR_BAND_LABELS: readonly string[] = defineCopy(() => [t`até 5 min`, t`5 a 15 min`, t`15 min a 1 h`, t`mais de 1 h`]);

/** Um tom só, do claro ao forte: faixa é ordem, não nota. */
export const FOUR_BAND_CLASS = ["bg-brand-500/30", "bg-brand-500/50", "bg-brand-500/75", "bg-brand-500"] as const;
