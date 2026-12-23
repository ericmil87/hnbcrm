import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, ListChecks, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SectionCard } from "@/components/ui/SectionCard";
import { moveField, type FieldDefLike, type FieldForm } from "@/lib/catalogSettingsForm";
import { MAX_FIELD_DEFS } from "../../../../convex/lib/catalogTypes";
import { FieldDefModal } from "./FieldDefModal";
import { fieldTypeLabels } from "./fieldTypeLabels";

interface FieldsSectionProps {
  /** Archived ones included, in screen order. */
  defs: FieldDefLike[];
  canEdit: boolean;
  /** Both return the server message when it refused. */
  onCreate: (form: FieldForm) => Promise<string | null>;
  onUpdate: (fieldId: string, form: FieldForm) => Promise<string | null>;
  onArchive: (fieldId: string) => Promise<void>;
  onRestore: (fieldId: string) => Promise<void>;
  onReorder: (fieldIds: string[]) => Promise<void>;
}

export function FieldsSection({ defs, canEdit, onCreate, onUpdate, onArchive, onRestore, onReorder }: FieldsSectionProps) {
  const [editing, setEditing] = useState<{ def?: FieldDefLike } | null>(null);
  const [busy, setBusy] = useState(false);
  const types = fieldTypeLabels();
  const active = defs.filter((d) => d.archivedAt === undefined);
  const archived = defs.filter((d) => d.archivedAt !== undefined);
  const ids = active.map((d) => d._id);
  const total = defs.length;
  const max = MAX_FIELD_DEFS;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const move = (id: string, step: -1 | 1) => {
    const next = moveField(ids, id, step);
    if (next) void run(() => onReorder(next));
  };

  const details = (def: FieldDefLike) =>
    [
      types[def.type],
      def.unit,
      def.required ? t`obrigatório` : null,
      def.aiVisible === false ? t`a IA não vê` : null,
      def.filterable ? t`filtro` : null,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <SectionCard
      title={t`Campos do ramo`}
      description={t`As informações próprias do que você vende, além de nome e preço.`}
      icon={<ListChecks size={20} aria-hidden="true" />}
    >
      <div className="space-y-4">
        {active.length === 0 ? (
          <p className="text-sm text-text-muted">
            <Trans>Nenhum campo criado.</Trans>
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {active.map((def, index) => {
              const name = def.label;
              return (
                <li key={def._id} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-text-primary">{name}</p>
                    <p className="text-caption text-text-secondary">{details(def)}</p>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 justify-end gap-1">
                      <Button variant="ghost" iconOnly aria-label={t`Subir ${name}`} disabled={busy || index === 0} onClick={() => move(def._id, -1)}>
                        <ArrowUp size={18} aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" iconOnly aria-label={t`Descer ${name}`} disabled={busy || index === active.length - 1} onClick={() => move(def._id, 1)}>
                        <ArrowDown size={18} aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" iconOnly aria-label={t`Editar ${name}`} disabled={busy} onClick={() => setEditing({ def })}>
                        <Pencil size={18} aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" iconOnly aria-label={t`Arquivar ${name}`} disabled={busy} onClick={() => void run(() => onArchive(def._id))}>
                        <Archive size={18} aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {archived.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-text-secondary">
              <Trans>Arquivados</Trans>
            </h3>
            <p className="text-caption text-text-muted">
              <Trans>Saem do cadastro; os valores já gravados continuam guardados.</Trans>
            </p>
            <ul className="divide-y divide-border">
              {archived.map((def) => {
                const name = def.label;
                return (
                  <li key={def._id} className="flex items-center gap-3 py-2">
                    <p className="min-w-0 flex-1 break-words text-sm text-text-muted">{name}</p>
                    {canEdit && (
                      <Button variant="ghost" iconOnly aria-label={t`Restaurar ${name}`} disabled={busy} onClick={() => void run(() => onRestore(def._id))}>
                        <ArchiveRestore size={18} aria-hidden="true" />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {canEdit && (
            <Button variant="secondary" onClick={() => setEditing({})} disabled={total >= max} className="min-h-11 w-full sm:w-auto">
              <Plus size={16} aria-hidden="true" />
              <Trans>Novo campo</Trans>
            </Button>
          )}
          <p className="text-caption text-text-muted tabular-nums">
            <Trans>{total} de {max} campos, contando os arquivados</Trans>
          </p>
        </div>
      </div>
      {editing && canEdit && (
        <FieldDefModal
          def={editing.def}
          defs={defs}
          onClose={() => setEditing(null)}
          onSave={(form) => (editing.def ? onUpdate(editing.def._id, form) : onCreate(form))}
        />
      )}
    </SectionCard>
  );
}
