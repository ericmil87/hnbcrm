import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { AlertTriangle, CircleCheck, CircleSlash, Package } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { SectionCard } from "@/components/ui/SectionCard";
import { Button } from "@/components/ui/Button";
import {
  MODE_COPY,
  RELEASE_ACTION_COPY,
  STATE_LABELS,
  releaseActionsFor,
  releaseConsequence,
  type ModuleReleaseMode,
  type ModuleReleaseState,
} from "@/lib/adminModules";
import { Facts } from "./adminUi";
import { ConfirmActionModal } from "./ConfirmActionModal";

export interface AdminCatalogRelease {
  state: ModuleReleaseState;
  moduleEnabled: boolean;
  canEnable: boolean;
  mode: ModuleReleaseMode;
}

/** What the confirmation shows. Only `state` is fixed when it opens; the rest follows the company as it is now. */
export interface CatalogReleaseTarget {
  organizationId: Id<"organizations">;
  name: string;
  /** State the company has now. */
  currentState: ModuleReleaseState;
  /** State the confirmation will write. */
  state: ModuleReleaseState;
  moduleEnabled: boolean;
  mode: ModuleReleaseMode;
}

function enableSentence({ moduleEnabled, canEnable }: AdminCatalogRelease): string {
  if (moduleEnabled) {
    return canEnable
      ? t`O catálogo está ligado. Se a empresa desligar, pode ligar de novo.`
      : t`O catálogo está ligado e continua ligado. Se a empresa desligar, não consegue ligar de novo.`;
  }
  return canEnable ? t`Esta empresa pode ligar o catálogo.` : t`Esta empresa não consegue ligar o catálogo.`;
}

/** "Catálogo" card of the company page. Without `onPick` no action is offered. */
export function AdminCatalogCard({ release, onPick }: { release: AdminCatalogRelease; onPick?: (state: ModuleReleaseState) => void }) {
  const Icon = release.canEnable ? CircleCheck : CircleSlash;
  return (
    <SectionCard title={t`Catálogo`} icon={<Package size={18} aria-hidden="true" />}>
      <Facts
        items={[
          { label: t`Módulo`, value: release.moduleEnabled ? t`Módulo ligado` : t`Módulo desligado` },
          { label: t`Liberação da empresa`, value: STATE_LABELS[release.state] },
          { label: t`Modo geral`, value: MODE_COPY[release.mode].label },
        ]}
      />
      <p className="mt-3 flex items-start gap-2 text-sm font-medium text-text-primary">
        <Icon size={18} aria-hidden="true" className={release.canEnable ? "mt-0.5 shrink-0 text-semantic-success" : "mt-0.5 shrink-0 text-text-muted"} />
        <span>{enableSentence(release)}</span>
      </p>
      {onPick && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {releaseActionsFor(release.state).map((state) => (
            <Button key={state} variant="secondary" className="min-h-11" onClick={() => onPick(state)}>
              {RELEASE_ACTION_COPY[state].button}
            </Button>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

/** Company the page is showing now. */
export interface CatalogReleaseOrg {
  _id: Id<"organizations">;
  name: string;
  catalogRelease: AdminCatalogRelease;
}

/**
 * Keeps only the state picked (and for which company). `snapshot` is rebuilt from `org` on every render, so the dialog
 * text follows a change made elsewhere while it is open.
 */
export function useCatalogReleaseSession(org: CatalogReleaseOrg | null | undefined) {
  const [picked, setPicked] = useState<Pick<CatalogReleaseTarget, "organizationId" | "state"> | null>(null);
  const snapshot: CatalogReleaseTarget | null =
    picked && org && org._id === picked.organizationId
      ? {
          organizationId: org._id,
          name: org.name,
          currentState: org.catalogRelease.state,
          state: picked.state,
          moduleEnabled: org.catalogRelease.moduleEnabled,
          mode: org.catalogRelease.mode,
        }
      : null;
  return {
    snapshot,
    open: ({ organizationId, state }: Pick<CatalogReleaseTarget, "organizationId" | "state">) => setPicked({ organizationId, state }),
    close: () => setPicked(null),
  };
}

export function CatalogReleaseModal({
  target,
  onClose,
  onConfirm,
}: {
  target: CatalogReleaseTarget | null;
  onClose: () => void;
  onConfirm: (target: CatalogReleaseTarget) => Promise<void>;
}) {
  const name = target?.name ?? "";
  return (
    <ConfirmActionModal
      open={target !== null}
      title={target ? RELEASE_ACTION_COPY[target.state].title : ""}
      confirmLabel={target ? RELEASE_ACTION_COPY[target.state].button : ""}
      variant={target?.state === "blocked" ? "danger" : "primary"}
      errorFallback={t`Não foi possível alterar a liberação do catálogo.`}
      onClose={onClose}
      onConfirm={async () => {
        if (target) await onConfirm(target);
      }}
    >
      {target && (
        <>
          <p className="break-words text-sm text-text-secondary">
            <Trans>
              Empresa: <span className="font-medium text-text-primary">{name}</span>
            </Trans>
          </p>
          <p className="text-sm text-text-primary">{releaseConsequence(target.state, target.mode, target.moduleEnabled)}</p>
          {target.state === "blocked" && target.currentState === "released" && (
            <p className="text-sm text-text-primary">
              <Trans>A liberação atual sai. Para devolver depois, use Liberar.</Trans>
            </p>
          )}
          {target.state === "default" && target.currentState === "blocked" && (
            <p className="text-sm text-text-primary">
              <Trans>Se ela estava liberada antes do bloqueio, a liberação não volta: libere de novo se for o caso.</Trans>
            </p>
          )}
          {target.state !== "released" && target.moduleEnabled && (
            <div role="note" className="flex gap-2 rounded-field border border-semantic-warning/40 bg-semantic-warning/10 p-3 text-sm text-text-primary">
              <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-semantic-warning" />
              <p>
                {target.state === "blocked" ? (
                  <Trans>O módulo já está ligado e continua ligado. O bloqueio só impede ligar de novo.</Trans>
                ) : (
                  <Trans>O módulo já está ligado e continua ligado.</Trans>
                )}
              </p>
            </div>
          )}
        </>
      )}
    </ConfirmActionModal>
  );
}

/** Container of the company confirmation: wires `platformModules.setOrgModuleRelease` and the success toast. */
export function CatalogReleaseDialog({ target, onClose }: { target: CatalogReleaseTarget | null; onClose: () => void }) {
  const setRelease = useMutation(api.platformModules.setOrgModuleRelease);
  return (
    <CatalogReleaseModal
      target={target}
      onClose={onClose}
      onConfirm={async (confirmed) => {
        await setRelease({ organizationId: confirmed.organizationId, module: "catalog", state: confirmed.state });
        toast.success(RELEASE_ACTION_COPY[confirmed.state].done);
      }}
    />
  );
}
