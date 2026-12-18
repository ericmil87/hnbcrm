import { ShieldCheck } from "lucide-react";
import { Select } from "@/components/ui/Select";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { defineCopy } from "@/i18n/defineCopy";

// Tipos e seletores compartilhados do roteamento de modelos por produto.
export type ProductKey =
  | "copilot"
  | "attendant"
  | "vision"
  | "groupPosts"
  | "groupAgent"
  | "telegramCopilot"
  | "translation";

export type ModelOption = {
  id: string;
  route: { zdrCapable: boolean; dataResidency: string; retention: string };
};

export type VisionModelOption = {
  id: string;
  providers: string[];
  latencyMs: number;
  inputTokens: number;
  accuracy: string;
  note?: string;
};

export const PROVIDER_LABEL: Record<string, string> = {
  "opencode-go": "OpenCode Go",
  openrouter: "OpenRouter",
};

export function secondsLabel(ms: number): string {
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
  return `${(ms / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
}

/** Nota de privacidade da rota escolhida — a mesma linguagem do card de baixo. */
export function RouteNote({ route }: { route: ModelOption["route"] | undefined }) {
  if (!route) return null;
  const residencia = route.dataResidency;
  const retencao = route.retention;
  return (
    <p className="flex items-center gap-1.5 text-xs mt-1.5">
      {route.zdrCapable ? (
        <>
          <ShieldCheck size={13} className="text-semantic-success" />
          <span className="text-text-muted"><Trans>Zero-retention · residência {residencia}</Trans></span>
        </>
      ) : (
        <span className="text-semantic-warning">
          <Trans>Retém dados ({retencao}) · residência {residencia}</Trans>
        </span>
      )}
    </p>
  );
}

/** Seletor de rota por produto. "inherit" mostra qual padrão da org está herdando. */
export function RoutingSelect({
  value,
  orgOrder,
  byoProvider,
  onChange,
}: {
  value: string;
  orgOrder: string;
  byoProvider: string | null;
  onChange: (v: string) => void;
}) {
  const orgLabel =
    PLATFORM_ORDER_OPTIONS.find((o) => o.value === orgOrder)?.label ?? t`padrão da organização`;
  if (byoProvider) {
    return (
      <div>
        <label className="block text-[13px] font-medium text-text-secondary mb-1.5">
          <Trans>Roteamento</Trans>
        </label>
        <div className="rounded-field border border-border bg-surface-sunken px-3.5 py-2.5 text-sm text-text-muted">
          <Trans>Chave própria da organização ({byoProvider})</Trans>
        </div>
        <p className="text-xs text-text-muted mt-1.5">
          <Trans>No modo BYO a rota é uma só, para todos os produtos — e sem fallback.</Trans>
        </p>
      </div>
    );
  }
  return (
    <div>
      <label className="block text-[13px] font-medium text-text-secondary mb-1.5"><Trans>Roteamento</Trans></label>
      <Select
        value={value}
        onValueChange={onChange}
        options={[
          { value: "inherit", label: t`Herdar da organização — ${orgLabel}` },
          ...PLATFORM_ORDER_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
        ]}
      />
    </div>
  );
}

/** O mesmo seletor de rota, com um rótulo próprio (dois num só card). */
export function RoutingSelectLabeled({
  label,
  value,
  orgOrder,
  byoProvider,
  onChange,
}: {
  label: string;
  value: string;
  orgOrder: string;
  byoProvider: string | null;
  onChange: (v: string) => void;
}) {
  const orgLabel =
    PLATFORM_ORDER_OPTIONS.find((o) => o.value === orgOrder)?.label ?? t`padrão da organização`;
  if (byoProvider) return null;
  return (
    <div>
      <label className="block text-[13px] font-medium text-text-secondary mb-1.5">{label}</label>
      <Select
        value={value}
        onValueChange={onChange}
        options={[
          { value: "inherit", label: t`Herdar da organização — ${orgLabel}` },
          ...PLATFORM_ORDER_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
        ]}
      />
    </div>
  );
}

export const PLATFORM_ORDER_OPTIONS = defineCopy(() => [
  { value: "auto", label: t`Auto — OpenCode Go, fallback OpenRouter (padrão)` },
  { value: "openrouter-first", label: t`OpenRouter primeiro, fallback OpenCode Go` },
  { value: "openrouter-only", label: t`Somente OpenRouter (sem fallback)` },
  { value: "opencode-only", label: t`Somente OpenCode Go (sem fallback)` },
] as const);
