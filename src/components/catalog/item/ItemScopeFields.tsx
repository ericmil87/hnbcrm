import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { CatalogVisibility } from "../../../../convex/lib/catalogTypes";
import { Select } from "@/components/ui/Select";
import { COMPANY_OWNER, levelChoices, ownerOptions, visibilityLabel, withOwner, type ItemScopeState, type OwnerId } from "@/lib/catalogItemScope";
import type { CatalogAccess } from "@/lib/catalogList";

interface ItemScopeFieldsProps {
  organizationId: Id<"organizations">;
  access: CatalogAccess;
  me: OwnerId;
  value: ItemScopeState;
  /** How the item is stored; absent = new item. */
  stored?: ItemScopeState;
  ownerName?: string;
  onChange: (next: ItemScopeState) => void;
}

/** Anything for this person to choose here? Without it the section is not shown. */
export const hasScopeChoice = (access: CatalogAccess, value: ItemScopeState, me: OwnerId, stored?: ItemScopeState): boolean =>
  access.canEditAll || levelChoices(access, value, me, stored).length > 1;

/** Who answers for the item and who sees it, only with what the server accepts from this person. */
export function ItemScopeFields({ organizationId, access, me, value, stored, ownerName, onChange }: ItemScopeFieldsProps) {
  const people = useQuery(api.teamMembers.getTeamMembers, access.canEditAll ? { organizationId } : "skip");
  const levels = levelChoices(access, value, me, stored);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {access.canEditAll && (
        <Select
          label={t`Responsável`}
          value={value.owner ?? COMPANY_OWNER}
          disabled={people === undefined}
          onValueChange={(v) => onChange(withOwner(access, value, (v || null) as OwnerId, me))}
          options={ownerOptions(people ?? [], me, stored?.owner ? { id: stored.owner, name: ownerName } : undefined)}
        />
      )}
      {levels.length > 1 && (
        <Select
          label={t`Quem vê`}
          value={value.visibility}
          onValueChange={(v) => onChange({ ...value, visibility: v as CatalogVisibility })}
          options={levels.map((level) => ({ value: level, label: visibilityLabel(level) }))}
        />
      )}
      {value.visibility === "admins" && (
        <p className="text-xs text-text-muted sm:col-span-2"><Trans>Só a gestão e o responsável veem. A IA nunca usa.</Trans></p>
      )}
    </div>
  );
}
