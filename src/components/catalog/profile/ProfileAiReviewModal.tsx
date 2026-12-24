import { formatCount } from "@/lib/format";
import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation } from "convex/react";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { Profile, Trait } from "../../../../convex/lib/catalogProfile";
import { PROFILE_AI_MAX } from "../../../../convex/lib/catalogProfileAi";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import { batches } from "@/lib/catalogImportRun";
import { profileEntries } from "@/lib/catalogProfileForm";
import { convexErrorOr, mutationErrorMessage } from "@/lib/errors";
import { ProfileChips } from "./ProfileChips";
import { useCatalogVocab } from "@/components/catalog/useCatalogVocab";

interface ProfileAiReviewModalProps {
  organizationId: Id<"organizations">;
  traits: Trait[];
  productIds: Id<"catalogItems">[];
  onDone: () => void;
  onClose: () => void;
}

type Suggestion = { productId: Id<"catalogItems">; name: string; profile: Profile; accepted: boolean };

/**
 * "Gerar perfil com IA" para os selecionados: pede em lotes de 20, mostra o que
 * a IA sugeriu e só grava o que a pessoa aceitar (pode editar antes).
 */
export function ProfileAiReviewModal({ organizationId, traits, productIds, onDone, onClose }: ProfileAiReviewModalProps) {
  const suggest = useAction(api.catalogProfileAi.suggestProfiles);
  const apply = useMutation(api.catalog.applyProfiles);
  const vocab = useCatalogVocab(organizationId);
  const { one, many } = vocab;
  const [items, setItems] = useState<Suggestion[]>([]);
  const [done, setDone] = useState(0);
  const [failed, setFailed] = useState(0);
  /** Why suggestions are missing: the call threw, or the server said the AI could not answer. */
  const [problem, setProblem] = useState<string | null>(null);
  const [running, setRunning] = useState(true);
  const [saving, setSaving] = useState(false);
  const stop = useRef(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      for (const chunk of batches(productIds, PROFILE_AI_MAX)) {
        if (stop.current) break;
        try {
          const result = await suggest({ organizationId, productIds: chunk });
          setItems((current) => [
            ...current,
            ...result.suggestions
              .filter((s) => s.profile.length > 0)
              .map((s) => ({
                productId: s.productId,
                name: s.name,
                profile: Object.fromEntries(s.profile.map((e) => [e.key, e.values])),
                accepted: true,
              })),
          ]);
          setFailed((n) => n + result.failed);
          if (result.warning) setProblem(tServer(result.warning));
          setDone((n) => n + chunk.length);
        } catch (e) {
          // Only a ConvexError carries text meant for the person; anything else is technical.
          setProblem(convexErrorOr(e, t`Não foi possível gerar o perfil.`));
          break;
        }
      }
      setRunning(false);
    })();
  }, [organizationId, productIds, suggest]);

  const accepted = items.filter((i) => i.accepted);
  const acceptedCount = accepted.length;
  const total = productIds.length;
  /** Nothing was read, so there is no progress to show and nothing to save. */
  const nothingRead = problem !== null && !running && done === 0;

  const save = async () => {
    setSaving(true);
    try {
      let updated = 0;
      for (const chunk of batches(accepted, 100)) {
        const result = await apply({
          organizationId,
          mode: "replace",
          items: chunk.map((i) => ({ productId: i.productId, profile: profileEntries(i.profile) })),
        });
        updated += result.updated;
      }
      const count = formatCount(updated);
      toast.success(updated === 1 ? t`Perfil gravado em 1 ${one}` : t`Perfil gravado em ${count} ${many}`);
      onDone();
      onClose();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível gravar o perfil.`));
    } finally {
      setSaving(false);
    }
  };

  const update = (productId: Id<"catalogItems">, patch: (s: Suggestion) => Suggestion) =>
    setItems((current) => current.map((s) => (s.productId === productId ? patch(s) : s)));

  return (
    <Modal open onClose={() => (saving ? undefined : onClose())} title={t`Gerar perfil com IA`} className="sm:max-w-2xl">
      <div className="space-y-3">
        {!nothingRead && (
          <div className="space-y-1">
            <p className="text-sm text-text-secondary tabular-nums" role="status">
              {running ? t`Lendo o catálogo… ${done} de ${total}` : t`Leitura: ${done} de ${total}`}
              {failed > 0 ? t` · ${failed} sem sugestão` : ""}
            </p>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken">
              <div className="h-full bg-brand-500 transition-all" style={{ width: `${Math.round((done / Math.max(1, total)) * 100)}%` }} />
            </div>
            <p className="text-caption text-text-muted"><Trans>A IA só escolhe valores das suas características. Confira, ajuste e grave o que estiver certo.</Trans></p>
          </div>
        )}

        {problem !== null && (
          <p role="alert" className="text-sm text-semantic-error">{problem}</p>
        )}

        {items.length === 0 && !running ? (
          problem === null && <p className="py-6 text-center text-sm text-text-secondary"><Trans>A IA não encontrou características claras na seleção.</Trans></p>
        ) : (
          <ul className="max-h-[55vh] space-y-2 overflow-y-auto">
            {items.map((item) => (
              <li key={item.productId} className="space-y-2 rounded-card border border-border p-3">
                <Checkbox
                  id={`aceitar-${item.productId}`}
                  containerClassName="coarse:min-h-11 items-center"
                  checked={item.accepted}
                  onChange={(e) => update(item.productId, (s) => ({ ...s, accepted: e.target.checked }))}
                  label={<span className="font-medium text-text-primary">{item.name}</span>}
                />
                {item.accepted && (
                  <ProfileChips
                    traits={traits}
                    value={item.profile}
                    onChange={(key, values) => update(item.productId, (s) => ({ ...s, profile: { ...s.profile, [key]: values } }))}
                  />
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row">
          {running ? (
            <Button variant="secondary" className="sm:flex-1" onClick={() => (stop.current = true)}>
              <Trans>Parar</Trans>
            </Button>
          ) : (
            <Button variant="secondary" className="sm:flex-1" onClick={onClose} disabled={saving}>
              <Trans>Fechar sem gravar</Trans>
            </Button>
          )}
          {!nothingRead && (
            <Button className="sm:flex-1" loading={saving} disabled={running || accepted.length === 0} onClick={() => void save()}>
              <Sparkles size={16} aria-hidden="true" />
              {acceptedCount === 1 ? t`Gravar 1 perfil` : t`Gravar ${acceptedCount} perfis`}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
