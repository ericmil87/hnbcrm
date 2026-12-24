import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { profileFromText, setTraitInText } from "@/lib/catalogProfileForm";
import { mutationErrorMessage } from "@/lib/errors";
import { ProfileChips } from "../profile/ProfileChips";

interface ItemProfileProps {
  organizationId: Id<"organizations">;
  /** Absent = new item, which the AI cannot read yet. */
  itemId?: Id<"catalogItems">;
  canSuggest: boolean;
  /** The profile lives in the text of the attributes. */
  attributes: string;
  onChange: (update: (attributes: string) => string) => void;
}

/** Profile of the item. Shop extension only: mounting it is what reads the vocabulary. */
export function ItemProfile({ organizationId, itemId, canSuggest, attributes, onChange }: ItemProfileProps) {
  const traits = useQuery(api.catalogProfile.listTraits, { organizationId }) ?? [];
  const suggest = useAction(api.catalogProfileAi.suggestProfiles);
  const [suggesting, setSuggesting] = useState(false);
  if (traits.length === 0) return null;

  /** Preenche os chips com a sugestão da IA; só grava ao salvar. */
  const suggestProfile = async (productId: Id<"catalogItems">) => {
    setSuggesting(true);
    try {
      const result = await suggest({ organizationId, productIds: [productId] });
      const found = result.suggestions[0];
      if (!found || found.profile.length === 0) {
        toast.info(tServer(result.warning) || t`A IA não encontrou características claras neste cadastro.`);
        return;
      }
      onChange((current) => found.profile.reduce((text, entry) => setTraitInText(text, traits, entry.key, entry.values), current));
      toast.success(t`Perfil sugerido. Confira e salve.`);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível sugerir o perfil.`));
    } finally {
      setSuggesting(false);
    }
  };

  return (
    <section aria-labelledby="produto-perfil" className="space-y-2 rounded-card border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <h4 id="produto-perfil" className="text-sm font-semibold text-text-primary"><Trans>Perfil</Trans></h4>
        {itemId && canSuggest && (
          <Button type="button" size="sm" variant="ghost" loading={suggesting} onClick={() => void suggestProfile(itemId)}>
            <Sparkles size={16} aria-hidden="true" />
            <Trans>Sugerir com IA</Trans>
          </Button>
        )}
      </div>
      <p className="text-caption text-text-muted"><Trans>O atendente usa estas características para recomendar.</Trans></p>
      <ProfileChips
        traits={traits}
        value={profileFromText(attributes, traits)}
        disabled={suggesting}
        onChange={(key, values) => onChange((current) => setTraitInText(current, traits, key, values))}
      />
    </section>
  );
}
