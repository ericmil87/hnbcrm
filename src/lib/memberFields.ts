/**
 * Cartão "Pelos seus campos" da ficha: que campos aparecem e em que ordem. Os números vêm prontos de
 * `team.getMemberFields`; a escolha é de quem olha e fica no navegador, por conta.
 */
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";

export type MemberFields = FunctionReturnType<typeof api.team.getMemberFields>;
export type MemberField = MemberFields["fields"][number];
export type MemberFieldGroup = MemberField["groups"][number];

/** Campos no cartão ao mesmo tempo. */
export const MAX_SHEET_FIELDS = 4;

export const emptyCount = (field: MemberField): number => field.groups.find((g) => g.kind === "empty")?.count ?? 0;

/** O campo escolhido ainda existe? Escolha só com campos apagados vale como nenhuma. */
export const validChoice = (data: MemberFields, chosen: readonly string[] | null): string[] =>
  data.fields.map((f) => f.key).filter((key) => chosen?.includes(key)).slice(0, MAX_SHEET_FIELDS);

/** Os escolhidos ou, sem escolha, os mais preenchidos nestes leads. Sempre na ordem do cadastro. */
export function shownFields(data: MemberFields, chosen: readonly string[] | null): MemberField[] {
  const picked = validChoice(data, chosen);
  const keys =
    picked.length > 0
      ? picked
      : data.fields
          .filter((f) => f.groups.some((g) => g.kind !== "empty"))
          .sort((a, b) => emptyCount(a) - emptyCount(b))
          .slice(0, MAX_SHEET_FIELDS)
          .map((f) => f.key);
  return data.fields.filter((f) => keys.includes(f.key));
}

const choiceKey = (organizationId: string) => `hnbcrm.memberSheetFields.${organizationId}`;

export function readFieldChoice(organizationId: string): string[] | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(choiceKey(organizationId)) ?? "null");
    return Array.isArray(raw) && raw.length > 0 && raw.every((k) => typeof k === "string") ? raw : null;
  } catch {
    return null;
  }
}

export function writeFieldChoice(organizationId: string, keys: readonly string[]): void {
  try {
    if (keys.length === 0) localStorage.removeItem(choiceKey(organizationId));
    else localStorage.setItem(choiceKey(organizationId), JSON.stringify(keys));
  } catch {
    // Armazenamento indisponível: a escolha vale só nesta sessão.
  }
}
