import { useQuery } from "convex/react";
import { Link } from "react-router";
import { Plus } from "lucide-react";
import { buttonClassName } from "@/components/ui/Button";
import { ADD_CHANNEL_PATH } from "@/lib/billingFeatures";
import { channelLimitReached } from "@/lib/channelLimit";
import { cn } from "@/lib/utils";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useTrackOnce } from "@/lib/analytics/after";
import { Trans } from "@lingui/react/macro";

export interface ChannelLimitCtaViewProps {
  active: number;
  limit: number | null;
}

/** Limite de canais do plano atingido: leva para "Adicionar canal" em Uso e fatura. */
export function ChannelLimitCtaView({ active, limit }: ChannelLimitCtaViewProps) {
  const reached = channelLimitReached(active, limit);
  useTrackOnce(reached, "channels", "upgrade_wall_shown", { feature: "channels" });
  if (!reached) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm">
      <p className="min-w-0 flex-1 text-text-primary">
        {limit === 1
          ? <Trans>Seu plano inclui {limit} canal e todos estão em uso. Adicione um canal para conectar outro número.</Trans>
          : <Trans>Seu plano inclui {limit} canais e todos estão em uso. Adicione um canal para conectar outro número.</Trans>}
      </p>
      <Link to={ADD_CHANNEL_PATH} className={cn(buttonClassName("secondary", "sm"), "w-full sm:w-auto")}>
        <Plus size={14} aria-hidden="true" />
        <Trans>Adicionar canal</Trans>
      </Link>
    </div>
  );
}

/** Container: só consulta o uso quando o fluxo novo está ligado e a pessoa pode ver o plano. */
export function ChannelLimitCta({ organizationId, canView }: { organizationId: Id<"organizations">; canView: boolean }) {
  // Fluxo novo só com a flag do cartão ligada para a org (o servidor diz por `subscription.cardAvailable`).
  const ent = useQuery(api.billing.getMyEntitlements, canView ? { organizationId } : "skip");
  const fair = ent?.subscription?.cardAvailable === true;
  const usage = useQuery(api.billing.getChannelAndGroupUsage, fair ? { organizationId } : "skip");
  if (!fair || !usage) return null;
  return <ChannelLimitCtaView active={usage.channels.active} limit={usage.channels.limit} />;
}
