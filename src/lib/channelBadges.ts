import { t } from "@lingui/core/macro";

export type BridgeSessionState =
  | "connected"
  | "connecting"
  | "qr"
  | "disconnected"
  | "banned"
  | "logged_out"
  | "temporarily_banned"
  | "outdated";

export type ChannelStatus = "active" | "disabled" | "error";

export type BadgeVariant = "success" | "warning" | "info" | "error";

export function statusBadgeVariant(status: ChannelStatus) {
  if (status === "active") return "success" as const;
  if (status === "error") return "error" as const;
  return "default" as const;
}

export function statusLabel(status: ChannelStatus) {
  if (status === "active") return t`Ativo`;
  if (status === "error") return t`Erro`;
  return t`Desativado`;
}

// Fine-grained pairing badge for bridge configs (from the last health/QR check).
export function bridgeStateBadge(state: BridgeSessionState): {
  variant: BadgeVariant;
  label: string;
} {
  switch (state) {
    case "connected":
      return { variant: "success", label: t`Conectado` };
    case "connecting":
      return { variant: "warning", label: t`Reconectando` };
    case "qr":
      return { variant: "info", label: t`Aguardando QR` };
    case "banned":
      return { variant: "error", label: t`Banido` };
    case "temporarily_banned":
      return { variant: "error", label: t`Banimento temporário` };
    case "outdated":
      return { variant: "error", label: t`Conexão desatualizada` };
    case "logged_out":
      return { variant: "error", label: t`Deslogado` };
    case "disconnected":
    default:
      return { variant: "error", label: t`Deslogado` };
  }
}
