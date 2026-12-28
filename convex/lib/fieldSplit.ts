/**
 * Divisão por campo personalizado de SELEÇÃO SIMPLES do lead: a mesma regra no cartão de Relatórios
 * (`lib/leadSplit.ts`) e na ficha da pessoa (`lib/teamSnapshot.ts`). O que não é uma opção do cadastro vira "outros
 * valores", e o vazio vira "não preenchido": a soma dos grupos é sempre o total.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { chargeDocs, type ReadBudget } from "./readBudget";

export type SelectField = { key: string; name: string; options: readonly string[] };
export type FieldGroupKind = "option" | "other" | "empty";
/** `key`: "opt:<opção>" ou o próprio `kind`. `label: null` = texto da tela. */
export type FieldGroupId = { key: string; kind: FieldGroupKind; label: string | null };
export type FieldGroupCount = FieldGroupId & { count: number };

export function fieldGroup(raw: unknown, options: readonly string[]): FieldGroupId {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "") || (Array.isArray(raw) && raw.length === 0)) {
    return { key: "empty", kind: "empty", label: null };
  }
  const value = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : null;
  const option = options.find((o) => o.trim() === value);
  return option === undefined ? { key: "other", kind: "other", label: null } : { key: `opt:${option}`, kind: "option", label: option };
}

export const leadFieldGroup = (lead: Pick<Doc<"leads">, "customFields">, field: Pick<SelectField, "key" | "options">): FieldGroupId =>
  fieldGroup(lead.customFields[field.key], field.options);

/** Só os grupos com alguém: opções na ordem do cadastro, depois "outros valores" e "não preenchido". */
export function countByField(leads: readonly Pick<Doc<"leads">, "customFields">[], field: SelectField): FieldGroupCount[] {
  const groups = new Map<string, FieldGroupCount>();
  for (const lead of leads) {
    const id = leadFieldGroup(lead, field);
    const group = groups.get(id.key);
    if (group) group.count++;
    else groups.set(id.key, { ...id, count: 1 });
  }
  const keys = [...new Set(field.options.map((o) => fieldGroup(o, field.options).key)), "other", "empty"];
  return keys.flatMap((key) => {
    const group = groups.get(key);
    groups.delete(key);
    return group ?? [];
  });
}

// ── Cadastro dos campos ─────────────────────────────────────────────────────

type FieldDef = Doc<"fieldDefinitions">;
const toSelectField = (def: FieldDef): SelectField => ({ key: def.key, name: def.name, options: def.options ?? [] });

/** Campo de SELEÇÃO de lead cadastrado na conta. Contato e lead podem ter a mesma chave; sem entidade = lead. */
export async function loadSelectField(ctx: Pick<QueryCtx, "db">, organizationId: Id<"organizations">, fieldKey: string): Promise<SelectField> {
  const defs = await ctx.db
    .query("fieldDefinitions")
    .withIndex("by_organization_and_key", (q) => q.eq("organizationId", organizationId).eq("key", fieldKey))
    .take(20);
  const def = defs.find((d) => d.entityType !== "contact");
  if (!def) throw new ConvexError("Campo personalizado não encontrado.");
  if (def.type !== "select") throw new ConvexError("Só dá para dividir por campo de seleção.");
  return toSelectField(def);
}

const FIELD_DEFS_READ = 200;
/** Campos de seleção divididos por ficha. */
export const SELECT_FIELDS_CAP = 30;

/** Os campos de seleção de lead da conta, na ordem do cadastro. `truncated` = há mais do que os devolvidos. */
export async function loadSelectFields(
  ctx: Pick<QueryCtx, "db">,
  organizationId: Id<"organizations">,
  /** O orçamento de bytes da execução: os campos entram na soma (são poucos e pequenos, sem corte próprio). */
  budget?: ReadBudget,
): Promise<{ fields: SelectField[]; truncated: boolean }> {
  const defs = await ctx.db
    .query("fieldDefinitions")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(FIELD_DEFS_READ + 1);
  if (budget) chargeDocs(budget, defs);
  // Chave repetida (legado): vale a primeira cadastrada, a mesma que `loadSelectField` acha para a lista.
  const byKey = new Map<string, FieldDef>();
  for (const def of defs.slice(0, FIELD_DEFS_READ)) {
    if (def.entityType !== "contact" && !byKey.has(def.key)) byKey.set(def.key, def);
  }
  const fields = [...byKey.values()].filter((d) => d.type === "select").sort((a, b) => a.order - b.order);
  return {
    fields: fields.slice(0, SELECT_FIELDS_CAP).map(toSelectField),
    truncated: defs.length > FIELD_DEFS_READ || fields.length > SELECT_FIELDS_CAP,
  };
}
