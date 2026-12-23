import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Lightbulb, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { mutationErrorMessage } from "@/lib/errors";
import { TraitModal, type TraitDraft } from "./TraitModal";
import { useCatalogVocab } from "@/components/catalog/useCatalogVocab";

interface CatalogProfileTabProps {
  organizationId: Id<"organizations">;
  canEdit: boolean;
}

const EMPTY_DRAFT: TraitDraft = { name: "", values: [], multi: true };

/**
 * Aba "Perfil": as características que a empresa usa para descrever os produtos
 * (livres por segmento). O atendente recomenda a partir delas.
 */
export function CatalogProfileTab({ organizationId, canEdit }: CatalogProfileTabProps) {
  const vocab = useCatalogVocab(organizationId);
  const { one, many } = vocab;
  const traits = useQuery(api.catalogProfile.listTraits, { organizationId });
  const templates = useQuery(api.catalogProfile.listTemplates, {}) ?? [];
  const coverage = useQuery(api.catalogProfile.profileCoverage, { organizationId });
  const [showSuggestions, setShowSuggestions] = useState(false);
  const suggestions = useQuery(api.catalogProfile.suggestTraitsFromCatalog, showSuggestions ? { organizationId } : "skip");
  const applyTemplate = useMutation(api.catalogProfile.applyTemplate);
  const removeTrait = useMutation(api.catalogProfile.removeTrait);
  const reorder = useMutation(api.catalogProfile.reorderTraits);
  const [template, setTemplate] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<TraitDraft | null>(null);
  const [removing, setRemoving] = useState<{ id: Id<"catalogProfileTraits">; name: string } | null>(null);

  const withProfile = coverage?.withProfile ?? 0;
  const total = coverage?.total ?? 0;
  const removingName = removing?.name ?? "";

  if (traits === undefined) {
    return (
      <div className="flex justify-center py-12">
        <Spinner size="lg" />
      </div>
    );
  }

  const applyChosenTemplate = async () => {
    if (!template) return;
    setBusy(true);
    try {
      const result = await applyTemplate({ organizationId, templateId: template });
      const { added, extended } = result;
      toast.success(
        result.added + result.extended === 0
          ? t`Seu vocabulário já tinha tudo deste modelo`
          : result.extended > 0
            ? t`Modelo aplicado: ${added} características novas, ${extended} ampliadas`
            : t`Modelo aplicado: ${added} características novas`,
      );
      setTemplate("");
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível aplicar o modelo.`));
    } finally {
      setBusy(false);
    }
  };

  const move = async (index: number, delta: -1 | 1) => {
    const ids = traits.map((t) => t._id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved);
    try {
      await reorder({ organizationId, traitIds: ids });
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível mudar a ordem.`));
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      await removeTrait({ traitId: removing.id });
      toast.success(t`Característica apagada`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível apagar a característica.`));
    }
  };

  return (
    <div className="space-y-4">
      <section className="space-y-1 rounded-card border border-border bg-surface-raised p-4">
        <h2 className="text-base font-semibold text-text-primary"><Trans>Perfil de {many}</Trans></h2>
        <p className="text-sm text-text-secondary">
          <Trans>Defina as características que descrevem o que você vende (ex.: ocasião, tipo de pele, porte). Com elas, o atendente
          recomenda pelo que a cliente quer, não só pelo nome.</Trans>
        </p>
        {coverage && traits.length > 0 && (
          <p className="pt-1 text-sm text-text-primary tabular-nums">
            <Trans>{withProfile} de {total} {many} com perfil</Trans>
            {coverage.partial ? ` ${t`(primeiros 2.000)`}` : ""}
          </p>
        )}
      </section>

      {canEdit && (
        <div className="flex flex-col gap-2 rounded-card border border-border bg-surface-raised p-4 sm:flex-row sm:items-end">
          <div className="flex-1">
            <Select
              label={t`Começar por um modelo pronto`}
              value={template}
              onValueChange={setTemplate}
              placeholder={t`Escolha um segmento`}
              options={templates.map((t) => ({ value: t.id, label: `${tServer(t.label)} (${t.traits.join(", ")})` }))}
            />
          </div>
          <Button variant="secondary" disabled={!template} loading={busy} onClick={() => void applyChosenTemplate()}>
            <Trans><Sparkles size={16} aria-hidden="true" />
            Usar modelo</Trans>
          </Button>
          <Button variant="secondary" onClick={() => setShowSuggestions((v) => !v)} aria-expanded={showSuggestions}>
            <Trans><Lightbulb size={16} aria-hidden="true" />
            Sugerir do catálogo</Trans>
          </Button>
          <Button onClick={() => setEditing(EMPTY_DRAFT)}>
            <Trans><Plus size={16} aria-hidden="true" />
            Nova característica</Trans>
          </Button>
        </div>
      )}

      {canEdit && showSuggestions && (
        <section aria-labelledby="perfil-sugestoes" className="space-y-2 rounded-card border border-border bg-surface-raised p-4">
          <h3 id="perfil-sugestoes" className="text-sm font-semibold text-text-primary">
            <Trans>Atributos que já estão em uso</Trans>
          </h3>
          {suggestions === undefined ? (
            <Spinner />
          ) : suggestions.suggestions.length === 0 ? (
            <p className="text-sm text-text-secondary"><Trans>Nenhum atributo em uso ainda. Use um modelo pronto ou crie do zero.</Trans></p>
          ) : (
            <ul className="divide-y divide-border">
              {suggestions.suggestions.map((s) => {
                const productCount = s.products;
                return (
                <li key={s.name} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-text-primary">
                      {s.name} <span className="font-normal text-text-muted tabular-nums">· {productCount === 1 ? t`1 ${one}` : `${productCount} ${many}`}</span>
                    </p>
                    <p className="truncate text-caption text-text-secondary" title={s.values.map((v) => v.value).join(", ")}>
                      {s.values.map((v) => v.value).join(", ")}
                    </p>
                  </div>
                  {s.exists ? (
                    <Badge variant="success"><Trans>Já é característica</Trans></Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setEditing({ name: s.name, values: s.values.map((v) => ({ value: v.value, synonyms: [] })), multi: true })}
                    >
                      <Trans>Usar</Trans>
                    </Button>
                  )}
                </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {traits.length === 0 ? (
        <EmptyState
          icon={Sparkles}
          title={t`Nenhuma característica ainda`}
          description={t`Comece por um modelo pronto do seu segmento ou crie as suas. Elas são livres: valem para qualquer tipo de negócio.`}
          size="sm"
        />
      ) : (
        <ul className="space-y-2">
          {traits.map((trait, index) => {
            const traitName = trait.name;
            return (
            <li key={trait._id} className="rounded-card border border-border bg-surface-raised p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="text-sm font-semibold text-text-primary">
                    {trait.name}
                    {!trait.multi && <span className="ml-1 text-caption font-normal text-text-muted"><Trans>(um valor)</Trans></span>}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {trait.values.map((v) => (
                      <span key={v.value} className="inline-flex items-center rounded-full bg-surface-sunken px-2.5 py-1 text-caption text-text-secondary">
                        {v.value}
                        {v.synonyms.length > 0 && <span className="ml-1 text-text-muted">({v.synonyms.join(", ")})</span>}
                      </span>
                    ))}
                  </div>
                </div>
                {canEdit && (
                  <div className="flex shrink-0 items-center">
                    <Button size="sm" variant="ghost" iconOnly aria-label={t`Subir ${traitName}`} disabled={index === 0} onClick={() => void move(index, -1)}>
                      <ArrowUp size={16} aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      aria-label={t`Descer ${traitName}`}
                      disabled={index === traits.length - 1}
                      onClick={() => void move(index, 1)}
                    >
                      <ArrowDown size={16} aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      aria-label={t`Editar ${traitName}`}
                      onClick={() => setEditing({ traitId: trait._id, name: trait.name, values: trait.values, multi: trait.multi })}
                    >
                      <Pencil size={16} aria-hidden="true" />
                    </Button>
                    <Button size="sm" variant="ghost" iconOnly aria-label={t`Apagar ${traitName}`} onClick={() => setRemoving({ id: trait._id, name: trait.name })}>
                      <Trash2 size={16} aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
            </li>
            );
          })}
        </ul>
      )}
      {!canEdit && <p className="text-xs text-text-muted"><Trans>Só quem gerencia as configurações altera o perfil.</Trans></p>}

      {editing && <TraitModal organizationId={organizationId} initial={editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
        title={t`Apagar esta característica?`}
        description={t`"${removingName}" sai do vocabulário. Os valores já gravados continuam como atributos comuns.`}
        confirmLabel={t`Apagar`}
        variant="danger"
      />
    </div>
  );
}
