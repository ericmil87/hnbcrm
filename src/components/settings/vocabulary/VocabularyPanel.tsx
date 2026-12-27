import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Spinner } from "@/components/ui/Spinner";
import { activeLocale } from "@/i18n";
import { mutationErrorMessage } from "@/lib/errors";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { OrgLabels } from "../../../../convex/lib/orgLabels";
import { VocabularyScreen } from "./VocabularyScreen";

export function VocabularyPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const orgs = useQuery(api.organizations.getUserOrganizations);
  const setOrgLabels = useMutation(api.organizations.setOrgLabels);
  const org = orgs?.find((o) => o?._id === organizationId);
  const [saving, setSaving] = useState(false);

  if (!org) {
    return (
      <div className="flex justify-center py-12">
        <Spinner size="lg" />
      </div>
    );
  }

  const save = async (labels: OrgLabels) => {
    setSaving(true);
    try {
      await setOrgLabels({ organizationId, labels });
      toast.success(t`Palavras salvas`);
      return true;
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível salvar as palavras.`));
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <VocabularyScreen
      key={organizationId}
      saved={org.settings?.labels ?? {}}
      industry={org.onboardingMeta?.industry}
      locale={activeLocale()}
      saving={saving}
      onSave={save}
    />
  );
}
