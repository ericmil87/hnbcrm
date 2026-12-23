/**
 * Catalog settings screen: which tabs exist, what each control patches and how the field form is validated. Pure.
 * The server is the real gate (`convex/catalogSettings.ts`, `convex/catalogFields.ts`); these rules only keep the
 * screen from offering what would be refused.
 */
import { t } from "@lingui/core/macro";
import { shopExtensionRule } from "../../convex/lib/catalogSettings";
import { foldFieldText } from "../../convex/lib/catalogFieldValues";
import {
  CATALOG_TEXT_LIMITS,
  MAX_FIELD_DEFS,
  MAX_FIELD_OPTIONS,
  type CatalogFieldType,
  type CatalogTemplate,
} from "../../convex/lib/catalogTypes";

// ── Shop extension and tabs ───────────────────────────────────────────────

/**
 * `stored` is the raw `settings.catalog.extensions.shop` of the organization. Never chosen and not released by the
 * platform = the catalog was on before the extension existed (turning it on now requires the release), so the shop
 * screens stay. Anyone released starts without them until the switch or the "Loja" template turns it on.
 */
export function shopExtensionOn(stored: boolean | undefined, released: boolean): boolean {
  return shopExtensionRule(stored, released);
}

export const CATALOG_TABS = ["produtos", "pedidos", "perfil", "combinacoes", "integracoes"] as const;
export type CatalogTab = (typeof CATALOG_TABS)[number];
const SHOP_TABS: ReadonlySet<CatalogTab> = new Set<CatalogTab>(["pedidos", "perfil", "combinacoes"]);

/** `shop: undefined` = still loading: no shop tab yet, so nothing of the extension is read. */
export function catalogTabs({ shop, canSeeOrders }: { shop: boolean | undefined; canSeeOrders: boolean }): CatalogTab[] {
  return CATALOG_TABS.filter((tab) => {
    if (SHOP_TABS.has(tab) && shop !== true) return false;
    return tab !== "pedidos" || canSeeOrders;
  });
}

/**
 * Tab to render for `?aba=`. `null` = a shop tab was asked for and the settings have not arrived yet.
 * "pedidos" without access keeps its own "no access" message while the extension is on.
 */
export function activeCatalogTab(requested: CatalogTab, shop: boolean | undefined): CatalogTab | null {
  if (!SHOP_TABS.has(requested)) return requested;
  if (shop === undefined) return null;
  return shop ? requested : "produtos";
}

// ── Item names ────────────────────────────────────────────────────────────

export type LabelsForm = { singular: string; plural: string };

export function labelsFormOf(settings: { labels: LabelsForm; customLabels: boolean }): LabelsForm {
  return settings.customLabels ? { ...settings.labels } : { singular: "", plural: "" };
}

export function labelsError(form: LabelsForm): string | null {
  const singular = form.singular.trim();
  const plural = form.plural.trim();
  if (Boolean(singular) !== Boolean(plural)) {
    return t`Preencha o singular e o plural, ou deixe os dois em branco para usar o padrão.`;
  }
  const max = CATALOG_TEXT_LIMITS.itemLabel;
  if (singular.length > max || plural.length > max) return t`Cada nome pode ter até ${max} caracteres.`;
  return null;
}

export function labelsChanged(form: LabelsForm, stored: LabelsForm): boolean {
  return form.singular.trim() !== stored.singular || form.plural.trim() !== stored.plural;
}

export function labelsPatch(form: LabelsForm) {
  return { labels: { singular: form.singular.trim(), plural: form.plural.trim() } };
}

// ── Team rules ────────────────────────────────────────────────────────────

export type ItemVisibility = "team" | "admins";

export type MemberItemsRules = {
  enabled: boolean;
  allowAdmins: boolean;
  allowTeam: boolean;
  defaultVisibility: ItemVisibility;
  teamUpdatesAvailability: boolean;
};

/**
 * What to send for one change. With members' items on, the server requires at least one level and an allowed default,
 * so the patch carries the adjustment along (turning the rule on starts with "team").
 */
export function memberItemsPatch(current: MemberItemsRules, change: Partial<MemberItemsRules>) {
  const next = { ...current, ...change };
  const patch: Partial<MemberItemsRules> = { ...change };
  if (next.enabled) {
    if (!next.allowTeam && !next.allowAdmins) {
      next.allowTeam = true;
      patch.allowTeam = true;
    }
    const allowed = next.defaultVisibility === "team" ? next.allowTeam : next.allowAdmins;
    if (!allowed) patch.defaultVisibility = next.allowTeam ? "team" : "admins";
  }
  return { memberItems: patch };
}

/** The only allowed level cannot be turned off while members' items are on. */
export function isLastLevel(rules: MemberItemsRules, level: "allowTeam" | "allowAdmins"): boolean {
  const other = level === "allowTeam" ? "allowAdmins" : "allowTeam";
  return rules.enabled && rules[level] && !rules[other];
}

// ── Industry fields ───────────────────────────────────────────────────────

export type FieldDefLike = {
  _id: string;
  key: string;
  label: string;
  type: CatalogFieldType;
  options?: string[];
  unit?: string;
  required?: boolean;
  aiVisible?: boolean;
  filterable?: boolean;
  archivedAt?: number;
};

export type FieldForm = {
  label: string;
  type: CatalogFieldType;
  /** One option per line. */
  optionsText: string;
  unit: string;
  required: boolean;
  aiVisible: boolean;
  filterable: boolean;
};

export type FieldFormErrors = Partial<Record<"label" | "options" | "unit", string>>;

export const hasOptions = (type: CatalogFieldType) => type === "select" || type === "multiselect";

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

export function fieldFormOf(def?: FieldDefLike): FieldForm {
  return {
    label: def?.label ?? "",
    type: def?.type ?? "text",
    optionsText: def?.options?.join("\n") ?? "",
    unit: def?.unit ?? "",
    required: def?.required ?? false,
    aiVisible: def ? def.aiVisible !== false : true,
    filterable: def?.filterable ?? false,
  };
}

export function parseOptions(text: string): string[] {
  return text.split("\n").map(collapse).filter(Boolean);
}

function optionsError(form: FieldForm): string | undefined {
  const options = parseOptions(form.optionsText);
  if (options.length === 0) return t`Informe ao menos uma opção, uma por linha.`;
  const maxOptions = MAX_FIELD_OPTIONS;
  if (options.length > maxOptions) return t`Use no máximo ${maxOptions} opções.`;
  const maxLength = CATALOG_TEXT_LIMITS.fieldOption;
  const seen = new Set<string>();
  for (const option of options) {
    if (option.length > maxLength) return t`Cada opção pode ter até ${maxLength} caracteres.`;
    if (form.type === "multiselect" && /[;,]/.test(option)) {
      return t`Em lista de várias escolhas, a opção não pode ter vírgula nem ponto e vírgula.`;
    }
    const folded = foldFieldText(option);
    if (seen.has(folded)) return t`Opção repetida: ${option}`;
    seen.add(folded);
  }
  return undefined;
}

export function validateFieldForm(form: FieldForm, defs: FieldDefLike[], editingId?: string): FieldFormErrors {
  const errors: FieldFormErrors = {};
  const label = collapse(form.label);
  const maxLabel = CATALOG_TEXT_LIMITS.fieldLabel;
  const editingArchived = defs.some((d) => d._id === editingId && d.archivedAt !== undefined);
  if (!label) errors.label = t`Dê um nome ao campo.`;
  else if (label.length > maxLabel) errors.label = t`O nome pode ter até ${maxLabel} caracteres.`;
  else if (
    !editingArchived &&
    defs.some((d) => d._id !== editingId && d.archivedAt === undefined && foldFieldText(d.label) === foldFieldText(label))
  ) {
    errors.label = t`Já existe um campo com esse nome.`;
  }
  if (hasOptions(form.type)) {
    const options = optionsError(form);
    if (options) errors.options = options;
  }
  const maxUnit = CATALOG_TEXT_LIMITS.fieldUnit;
  if (form.type === "number" && form.unit.trim().length > maxUnit) errors.unit = t`A unidade pode ter até ${maxUnit} caracteres.`;
  return errors;
}

export function createFieldArgs(form: FieldForm) {
  const unit = form.unit.trim();
  return {
    label: collapse(form.label),
    type: form.type,
    ...(hasOptions(form.type) ? { options: parseOptions(form.optionsText) } : {}),
    ...(form.type === "number" && unit ? { unit } : {}),
    required: form.required,
    aiVisible: form.aiVisible,
    filterable: form.filterable,
  };
}

/** The type never changes. An empty unit clears it. */
export function updateFieldArgs(form: FieldForm) {
  return {
    label: collapse(form.label),
    ...(hasOptions(form.type) ? { options: parseOptions(form.optionsText) } : {}),
    ...(form.type === "number" ? { unit: form.unit.trim() } : {}),
    required: form.required,
    aiVisible: form.aiVisible,
    filterable: form.filterable,
  };
}

/** New order of the active fields after moving one step, or `null` at the edge. */
export function moveField<T extends string>(ids: T[], id: T, step: -1 | 1): T[] | null {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

// ── Templates ─────────────────────────────────────────────────────────────

export type TemplateLike = {
  template: CatalogTemplate;
  itemLabels: LabelsForm;
  enablesShop: boolean;
  fields: { key: string; label: string; type: CatalogFieldType }[];
};

/** What `applyTemplate` will do, mirrored from the server: it only adds, never changes or removes a field. */
export function templatePreview(
  model: TemplateLike,
  defs: FieldDefLike[],
  settings: { customLabels: boolean; shop: boolean },
) {
  const toCreate: string[] = [];
  const kept: string[] = [];
  const conflicts: string[] = [];
  for (const field of model.fields) {
    const existing = defs.find((d) => d.key === field.key);
    if (existing) (existing.type === field.type ? kept : conflicts).push(field.label);
    else if (defs.some((d) => d.archivedAt === undefined && foldFieldText(d.label) === foldFieldText(field.label))) {
      conflicts.push(field.label);
    } else toCreate.push(field.label);
  }
  return {
    toCreate,
    kept,
    conflicts,
    /** Archived fields count towards the limit; the server refuses the whole template. */
    overLimit: defs.length + toCreate.length > MAX_FIELD_DEFS,
    labels: !settings.customLabels && model.template !== "outro" ? model.itemLabels : null,
    turnsShopOn: model.enablesShop && !settings.shop,
  };
}
