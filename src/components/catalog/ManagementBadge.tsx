import { Trans } from "@lingui/react/macro";
import { Lock } from "lucide-react";
import { Badge } from "@/components/ui/Badge";

/** Marks an item that only the management (and who is in charge of it) sees. */
export function ManagementBadge() {
  return (
    <Badge variant="warning" className="gap-1">
      <Lock size={12} aria-hidden="true" />
      <Trans>Gestão</Trans>
    </Badge>
  );
}
