import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Pencil, Plus, Puzzle, Trash2, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { traitTrigger, type PairingSuggestion } from "../../../convex/lib/catalogPairing";
import { foldForSearch } from "../../../convex/lib/searchFold";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { mutationErrorMessage } from "@/lib/errors";
import { formatMoney } from "@/lib/format";
import { catalogPriceLabel } from "@/lib/catalogForm";
import { useCatalogVocab } from "@/components/catalog/useCatalogVocab";

interface Rule {
  _id: Id<"catalogPairings">;
  trigger: string;
  suggestions: PairingSuggestion[];
  active: boolean;
  productNames: { code: string; name: string | null }[];
}

const labelOf = (suggestion: PairingSuggestion, names: Map<string, string>) =>
  suggestion.kind === "search" ? suggestion.term : (names.get(suggestion.code) ?? t`Cadastro excluído`);

/** Regras "quem leva X, oferecer Y": o sistema escolhe os produtos disponíveis. */
export function CatalogPairingsTab({
  organizationId,
  currency,
  canEdit,
}: {
  organizationId: Id<"organizations">;
  currency: string;
  canEdit: boolean;
}) {
  const rules = useQuery(api.catalogPairings.listPairings, { organizationId }) as Rule[] | undefined;
  const save = useMutation(api.catalogPairings.savePairing);
  const remove = useMutation(api.catalogPairings.removePairing);
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [removing, setRemoving] = useState<Rule | null>(null);

  const toggle = async (rule: Rule, active: boolean) => {
    try {
      await save({ organizationId, pairingId: rule._id, trigger: rule.trigger, suggestions: rule.suggestions, active });
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível alterar a regra.`));
    }
  };

  const removingName = removing?.trigger ?? "";

  if (rules === undefined) {
    return (
      <div className="flex justify-center py-12">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-text-secondary">
          <Trans>Diga o que oferecer junto. O sistema escolhe o que está disponível e o atendente apresenta com o preço do catálogo.</Trans>
        </p>
        {canEdit && rules.length > 0 && (
          <Button onClick={() => setEditing("new")}>
            <Trans><Plus size={16} aria-hidden="true" />
            Nova regra</Trans>
          </Button>
        )}
      </div>

      {rules.length === 0 ? (
        <EmptyState
          icon={Puzzle}
          title={t`Nenhuma combinação ainda`}
          description={t`Exemplo: quem leva cera, oferecer lenço depilatório e gel pós-depilação.`}
          action={canEdit ? { label: t`Criar a primeira regra`, onClick: () => setEditing("new") } : undefined}
        />
      ) : (
        <ul className="divide-y divide-border-subtle overflow-hidden rounded-card border border-border bg-surface-raised">
          {rules.map((rule) => {
            const names = new Map(rule.productNames.flatMap((p) => (p.name ? [[p.code, p.name] as const] : [])));
            const ruleName = rule.trigger;
            const offers = rule.suggestions.map((s) => labelOf(s, names)).join(" · ");
            return (
              <li key={rule._id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-text-primary"><Trans>Quem leva “{ruleName}”</Trans></p>
                  <p className="text-xs text-text-muted"><Trans>Oferecer: {offers}</Trans></p>
                </div>
                {canEdit && (
                  <div className="flex items-center justify-end gap-2">
                    <Switch label={t`Regra “${ruleName}” ligada`} hideLabel checked={rule.active} onCheckedChange={(v) => void toggle(rule, v)} />
                    <Button size="sm" variant="ghost" iconOnly aria-label={t`Editar a regra “${ruleName}”`} onClick={() => setEditing(rule)}>
                      <Pencil size={16} aria-hidden="true" />
                    </Button>
                    <Button size="sm" variant="ghost" iconOnly aria-label={t`Excluir a regra “${ruleName}”`} onClick={() => setRemoving(rule)}>
                      <Trash2 size={16} aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {editing !== null && (
        <PairingModal
          key={editing === "new" ? "new" : editing._id}
          organizationId={organizationId}
          currency={currency}
          rule={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          const rule = removing;
          setRemoving(null);
          if (!rule) return;
          void remove({ organizationId, pairingId: rule._id }).then(
            () => toast.success(t`Regra excluída`),
            (e) => toast.error(mutationErrorMessage(e, t`Não foi possível excluir a regra.`)),
          );
        }}
        title={t`Excluir esta regra?`}
        description={t`O atendente deixa de oferecer complementos para “${removingName}”.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />
    </div>
  );
}

function PairingModal({
  organizationId,
  currency,
  rule,
  onClose,
}: {
  organizationId: Id<"organizations">;
  currency: string;
  rule?: Rule;
  onClose: () => void;
}) {
  const save = useMutation(api.catalogPairings.savePairing);
  const vocab = useCatalogVocab(organizationId);
  const { one, many } = vocab;
  const [trigger, setTrigger] = useState(rule?.trigger ?? "");
  const traits = useQuery(api.catalogProfile.listTraits, { organizationId }) ?? [];
  const triggerTrait = traitTrigger(trigger);
  // Característica escolhida: a do gatilho salvo ("Ocasião: noite") ou a escolhida no seletor.
  const [traitKey, setTraitKey] = useState(() => (triggerTrait ? foldForSearch(triggerTrait.name) : ""));
  const byTrait = traitKey !== "";
  const selectedTrait = traits.find((t) => t.key === traitKey);
  const [suggestions, setSuggestions] = useState<PairingSuggestion[]>(() => rule?.suggestions ?? []);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(
    () => new Map((rule?.productNames ?? []).flatMap((p) => (p.name ? [[p.code, p.name] as const] : []))),
  );
  const [term, setTerm] = useState("");
  const [busy, setBusy] = useState(false);
  const found = useQuery(
    api.catalog.searchProducts,
    term.trim().length >= 2 ? { organizationId, query: term, limit: 5 } : "skip",
  );
  const preview = useQuery(
    api.catalogPairings.previewPairing,
    trigger.trim().length >= 2 ? { organizationId, trigger, suggestions } : "skip",
  );

  const typed = term.trim();
  const matching = preview?.matching ?? 0;
  const examples = preview?.examples.join("; ") ?? "";

  const add = (suggestion: PairingSuggestion) => {
    setSuggestions((list) => [...list, suggestion]);
    setTerm("");
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await save({ organizationId, ...(rule ? { pairingId: rule._id, active: rule.active } : {}), trigger, suggestions });
      toast.success(t`Regra salva`);
      onClose();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível salvar a regra.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={rule ? t`Editar combinação` : t`Nova combinação`} className="sm:max-w-2xl">
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        {traits.length > 0 && (
          <SegmentedControl
            ariaLabel={t`Quando a regra vale`}
            value={byTrait ? "perfil" : "palavras"}
            onValueChange={(next) => {
              setTrigger("");
              setTraitKey(next === "perfil" ? (traits[0]?.key ?? "") : "");
            }}
            options={[
              { value: "palavras", label: t`Por palavras do nome` },
              { value: "perfil", label: t`Por característica` },
            ]}
          />
        )}
        {byTrait ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={t`Quem leva algo com`}
              value={selectedTrait?.key ?? ""}
              onValueChange={(key) => {
                setTraitKey(key);
                setTrigger("");
              }}
              options={traits.map((t) => ({ value: t.key, label: t.name }))}
            />
            <Select
              label={t`Valor`}
              value={triggerTrait?.value ?? ""}
              placeholder={t`Escolha`}
              onValueChange={(value) => selectedTrait && setTrigger(`${selectedTrait.name}: ${value}`)}
              options={(selectedTrait?.values ?? []).map((v) => ({ value: v.value, label: v.value }))}
            />
          </div>
        ) : (
          <Input label={t`Quem leva algo com`} placeholder={t`Ex.: cera`} value={trigger} onChange={(e) => setTrigger(e.target.value)} />
        )}

        <div className="space-y-2">
          <p className="text-sm font-medium text-text-secondary"><Trans>Oferecer</Trans></p>
          {suggestions.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {suggestions.map((s) => {
                const offer = labelOf(s, names as Map<string, string>);
                return (
                <li key={s.kind === "search" ? `busca:${s.term}` : `produto:${s.code}`} className="flex items-center gap-1 rounded-full border border-border bg-surface-sunken pl-3 text-sm text-text-primary">
                  {offer}
                  <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Tirar ${offer}`} onClick={() => setSuggestions((list) => list.filter((x) => x !== s))}>
                    <X size={14} aria-hidden="true" />
                  </Button>
                </li>
                );
              })}
            </ul>
          )}
          <Input
            aria-label={t`O que oferecer`}
            placeholder={t`Digite um tipo (ex.: lenço depilatório) ou um nome do catálogo`}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && term.trim()) {
                e.preventDefault();
                add({ kind: "search", term: term.trim() });
              }
            }}
          />
          {term.trim().length >= 2 && (
            <ul className="divide-y divide-border-subtle rounded-card border border-border">
              <li>
                <button type="button" onClick={() => add({ kind: "search", term: term.trim() })} className="flex min-h-11 w-full items-center px-3 text-left text-sm font-medium text-brand-500 hover:bg-surface-overlay">
                  <Trans>Oferecer qualquer “{typed}” disponível</Trans>
                </button>
              </li>
              {(found ?? []).map(({ product }) => {
                const productName = product.name;
                return (
                <li key={product._id}>
                  <button
                    type="button"
                    onClick={() => {
                      setNames((current) => new Map(current).set(product.code, product.name));
                      add({ kind: "product", code: product.code });
                    }}
                    className="flex min-h-11 w-full items-center px-3 text-left text-sm text-text-primary hover:bg-surface-overlay"
                  >
                    <Trans>Somente {productName}</Trans>
                  </button>
                </li>
                );
              })}
            </ul>
          )}
        </div>

        {preview && (
          <div role="status" className="space-y-2 rounded-card border border-border bg-surface-sunken p-3 text-sm">
            <p className="text-text-secondary tabular-nums">
              {preview.matching === 0
                ? t`Nada visível corresponde a esse texto.`
                : preview.matching === 1
                  ? t`Vale para 1 ${one}: ${examples}.`
                  : t`Vale para ${matching} ${many}, como: ${examples}.`}
            </p>
            {preview.groups.map((group) => (
              <p key={group.label} className="text-text-muted">
                {group.label}: {group.products
                  .map((p) => `${p.name} (${catalogPriceLabel(p, (cents) => formatMoney(cents / 100, currency, { fractionDigits: 2 }))})`)
                  .join("; ")}
              </p>
            ))}
            {preview.matching > 0 && suggestions.length > 0 && preview.groups.length < suggestions.length && (
              <p className="text-semantic-warning"><Trans>Alguma oferta não encontrou nada disponível.</Trans></p>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button type="submit" loading={busy} disabled={!trigger.trim() || suggestions.length === 0}>
            <Trans>Salvar</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
