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

export interface CatalogReleaseTarget {
  organizationId: Id<"organizations">;
  name: string;
  /** State the company has when the dialog opens. */
  currentState: ModuleReleaseState;
  /** State the confirmation will write. */
  state: ModuleReleaseState;
  moduleEnabled: boolean;
  mode: ModuleReleaseMode;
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
        <span>{release.canEnable ? t`Esta empresa pode ligar o catálogo.` : t`Esta empresa não consegue ligar o catálogo.`}</span>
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

/** Snapshot of the confirmation data, taken when it opens. */
export function useCatalogReleaseSession() {
  const [snapshot, setSnapshot] = useState<CatalogReleaseTarget | null>(null);
  return { snapshot, open: (target: CatalogReleaseTarget) => setSnapshot(target), close: () => setSnapshot(null) };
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
          <p className="text-sm text-text-primary">{releaseConsequence(target.state, target.mode)}</p>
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
