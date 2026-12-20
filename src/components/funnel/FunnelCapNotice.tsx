import { Info } from "lucide-react";
import type { FunnelCapNotice as FunnelCapNoticeData } from "@/lib/funnelCap";

interface FunnelCapNoticeProps {
  notice: Pick<FunnelCapNoticeData, "text">;
}

/** Aviso discreto de que o funil tem mais leads do que a tela carrega (os mais antigos ficam fora). */
export function FunnelCapNotice({ notice }: FunnelCapNoticeProps) {
  return (
    <p
      role="status"
      className="mb-3 flex shrink-0 items-start gap-2 rounded-field border border-border bg-surface-sunken px-3 py-2 text-caption text-text-secondary"
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
      <span className="min-w-0 tabular-nums">{notice.text}</span>
    </p>
  );
}
