import { Badge } from "@/components/ui/Badge";
import { SupportStatusBadge } from "@/components/support/SupportStatusBadge";
import { SUPPORT_PRIORITY_LABELS, type SupportPriority, type SupportStatus } from "../../../../convex/lib/supportTickets";
import { ADMIN_SUPPORT_STATUS_LABELS, PRIORITY_TONE } from "@/lib/adminSupport";

/** Status with the support-side wording. */
export function AdminSupportStatusBadge({ status }: { status: SupportStatus }) {
  return <SupportStatusBadge status={status} labels={ADMIN_SUPPORT_STATUS_LABELS} />;
}

export function PriorityBadge({ priority }: { priority: SupportPriority }) {
  return <Badge variant={PRIORITY_TONE[priority]}>{SUPPORT_PRIORITY_LABELS[priority]}</Badge>;
}
