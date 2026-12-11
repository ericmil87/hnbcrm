import { Badge } from "@/components/ui/Badge";
import { statusVariant } from "@/lib/supportUi";
import { SUPPORT_STATUS_LABELS, type SupportStatus } from "../../../convex/lib/supportTickets";

interface SupportStatusBadgeProps {
  status: SupportStatus;
  className?: string;
  /** Rótulos alternativos (o painel do suporte fala do ponto de vista de quem atende). */
  labels?: Record<SupportStatus, string>;
}

/** Selo do status do chamado (rótulos do backend: "Aguardando suporte", "Aguardando você"...). */
export function SupportStatusBadge({ status, className, labels = SUPPORT_STATUS_LABELS }: SupportStatusBadgeProps) {
  return (
    <Badge variant={statusVariant(status)} className={className}>
      {labels[status]}
    </Badge>
  );
}
