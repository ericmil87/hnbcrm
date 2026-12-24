// Owner and visibility controls: only what the server said it accepts (`getViewerAccess().allowedNewItem`). Pure.
import { t } from "@lingui/core/macro";
import type { Id } from "../../convex/_generated/dataModel";
import type { CatalogVisibility } from "../../convex/lib/catalogTypes";
import type { CatalogAccess } from "./catalogList";

export type OwnerId = Id<"teamMembers"> | null;
/** `owner: null` = the company's item. */
export interface ItemScopeState {
  owner: OwnerId;
  visibility: CatalogVisibility;
}

type ScopeAccess = Pick<CatalogAccess, "canEditAll" | "allowedNewItem" | "memberItems">;
export type TeamPerson = { _id: Id<"teamMembers">; name: string; type?: string; removed?: boolean };

export function visibilityLabel(visibility: CatalogVisibility): string {
  if (visibility === "team") return t`Toda a equipe`;
  return visibility === "admins" ? t`Só a gestão` : t`Privado`;
}

/** Levels the server accepts for this owner. Someone else's item follows the company's levels (only `edit_all` reaches it). */
export function allowedLevels(access: ScopeAccess, owner: OwnerId, me: OwnerId): CatalogVisibility[] {
  if (owner !== null && owner === me) return access.allowedNewItem.own;
  return access.allowedNewItem.company;
}

/** What to list for the person to choose; the item's current level stays even when it is no longer allowed. */
export function levelChoices(access: ScopeAccess, state: ItemScopeState, me: OwnerId, stored?: ItemScopeState): CatalogVisibility[] {
  const levels = allowedLevels(access, state.owner, me);
  const keepsStored = stored && stored.owner === state.owner && !levels.includes(stored.visibility);
  return keepsStored ? [...levels, stored.visibility] : levels;
}

/** Same defaults as the server (`resolveNewItemScope`). */
export function newItemScope(access: ScopeAccess, me: OwnerId): ItemScopeState {
  if (access.canEditAll) return { owner: null, visibility: "team" };
  const levels = access.allowedNewItem.own;
  const standard = access.memberItems.defaultVisibility;
  return { owner: me, visibility: levels.includes(standard) ? standard : (levels[0] ?? "team") };
}

export const canCreateItem = (access: ScopeAccess): boolean =>
  access.allowedNewItem.own.length > 0 || access.allowedNewItem.company.length > 0;

/** New owner; the level follows when the current one does not exist for that owner. */
export function withOwner(access: ScopeAccess, state: ItemScopeState, owner: OwnerId, me: OwnerId): ItemScopeState {
  const levels = allowedLevels(access, owner, me);
  return { owner, visibility: levels.includes(state.visibility) ? state.visibility : (levels[0] ?? state.visibility) };
}

/** Value of the "company" option in a `<Select>`. */
export const COMPANY_OWNER = "";

/** Company, the person and the rest of the team; whoever left the team only shows while still the owner. */
export function ownerOptions(people: readonly TeamPerson[], me: OwnerId, current?: { id: OwnerId; name?: string }) {
  const active = people.filter((person) => person.type !== "ai" && !person.removed);
  const mine = active.find((person) => person._id === me);
  const myName = mine?.name ?? "";
  const missing = current?.id && !active.some((person) => person._id === current.id) ? current : undefined;
  return [
    { value: COMPANY_OWNER, label: t`Empresa (sem responsável)` },
    ...(mine ? [{ value: mine._id as string, label: t`${myName} (você)` }] : []),
    ...active
      .filter((person) => person._id !== me)
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"))
      .map((person) => ({ value: person._id as string, label: person.name })),
    ...(missing ? [{ value: missing.id as string, label: missing.name ?? t`Fora da equipe` }] : []),
  ];
}

/** Arguments for the server: only what changed (`stored` absent = new item, always explicit). */
export function scopeArgs(state: ItemScopeState, stored?: ItemScopeState): { ownerMemberId?: OwnerId; visibility?: CatalogVisibility } {
  return {
    ...(!stored || stored.owner !== state.owner ? { ownerMemberId: state.owner } : {}),
    ...(!stored || stored.visibility !== state.visibility ? { visibility: state.visibility } : {}),
  };
}
