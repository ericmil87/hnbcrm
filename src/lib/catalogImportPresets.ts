// Importação do catálogo: modos prontos e as últimas escolhas da pessoa. Puro (o armazenamento é injetado).
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { UPDATE_FIELDS, type UpdateField } from "../../convex/lib/catalogImportDiff";
import { DEFAULT_IMPORT_OPTIONS, DEFAULT_PRICE_ALERT_PERCENT, type ImportOptions, type MissingAction } from "./catalogImportRun";

/** Tudo o que a pessoa escolhe antes de importar (menos o arquivo e a cópia de segurança). */
export interface ImportSettings {
  options: ImportOptions;
  missing: MissingAction;
}

export const DEFAULT_IMPORT_SETTINGS: ImportSettings = { options: DEFAULT_IMPORT_OPTIONS, missing: "none" };

export type PresetId = "padrao" | "precos" | "sincronizar" | "novos";

export interface ImportPreset {
  id: PresetId;
  label: string;
  description: string;
  settings: ImportSettings;
}

const withOptions = (over: Partial<ImportOptions>): ImportOptions => ({ ...DEFAULT_IMPORT_OPTIONS, ...over });

const PRESET_COPY = defineCopy(() => ({
  padrao: {
    label: t`Atualizar e adicionar`,
    description: t`Atualiza o que já existe e cria o que é novo, fora do atendimento até você revisar.`,
  },
  precos: {
    label: t`Só atualizar preços e disponibilidade`,
    description: t`Mexe apenas no preço, no preço original e na disponibilidade. Não cria cadastros nem muda mais nada.`,
  },
  sincronizar: {
    label: t`Sincronizar com a planilha`,
    description: t`O catálogo passa a ser igual à planilha: atualiza, apaga o que ficou vazio e tira do atendimento o que não está nela.`,
  },
  novos: {
    label: t`Só adicionar o que é novo`,
    description: t`Cria o que ainda não existe (fora do atendimento) e deixa o que já existe como está.`,
  },
}));

/** O texto é lido na hora (idioma ativo); as escolhas são dados puros. */
const preset = (id: PresetId, settings: ImportSettings): ImportPreset => ({
  id,
  settings,
  get label() {
    return PRESET_COPY[id].label;
  },
  get description() {
    return PRESET_COPY[id].description;
  },
});

export const IMPORT_PRESETS: readonly ImportPreset[] = [
  preset("padrao", DEFAULT_IMPORT_SETTINGS),
  preset("precos", {
    options: withOptions({ updateFields: ["price", "compareAtPrice", "availability"], creation: "skip" }),
    missing: "none",
  }),
  preset("sincronizar", { options: withOptions({ emptyCells: "clear" }), missing: "hide" }),
  preset("novos", { options: withOptions({ duplicates: "skip" }), missing: "none" }),
];

const sameFields = (a: readonly UpdateField[], b: readonly UpdateField[]) => a.length === b.length && a.every((field) => b.includes(field));

export const sameSettings = (a: ImportSettings, b: ImportSettings) =>
  a.missing === b.missing &&
  a.options.duplicates === b.options.duplicates &&
  a.options.emptyCells === b.options.emptyCells &&
  a.options.creation === b.options.creation &&
  a.options.priceAlertPercent === b.options.priceAlertPercent &&
  sameFields(a.options.updateFields, b.options.updateFields);

/** O modo pronto que as escolhas atuais formam, ou `null` ("Personalizado"). O alerta de reajuste não muda o modo. */
export function detectPreset(settings: ImportSettings): PresetId | null {
  const normalized: ImportSettings = { ...settings, options: { ...settings.options, priceAlertPercent: DEFAULT_PRICE_ALERT_PERCENT } };
  return IMPORT_PRESETS.find((preset) => sameSettings(normalized, preset.settings))?.id ?? null;
}

/** Aplica um modo pronto mantendo o limite de reajuste que a pessoa já escolheu. */
export function applyPreset(id: PresetId, current: ImportSettings): ImportSettings {
  const preset = IMPORT_PRESETS.find((item) => item.id === id) ?? IMPORT_PRESETS[0];
  return { ...preset.settings, options: { ...preset.settings.options, priceAlertPercent: current.options.priceAlertPercent } };
}

/** Frase curta com o que as escolhas fazem (para conferir antes de gravar). */
export function describeSettings({ options, missing }: ImportSettings): string[] {
  const lines: string[] = [];
  lines.push(options.duplicates === "update" ? t`O que já existe: atualizar.` : t`O que já existe: fica como está.`);
  if (options.duplicates === "update" && options.updateFields.length < UPDATE_FIELDS.length) {
    const chosen = options.updateFields.length;
    const total = UPDATE_FIELDS.length;
    lines.push(chosen === 0 ? t`Nenhum campo será alterado.` : t`Só estes campos mudam: ${chosen} de ${total}.`);
  }
  lines.push(options.creation === "create" ? t`O que é novo: criar como a planilha diz.` : options.creation === "hidden" ? t`O que é novo: criar fora do atendimento.` : t`O que é novo: não criar.`);
  lines.push(options.emptyCells === "clear" ? t`Célula vazia: apaga o que está no sistema.` : t`Célula vazia: mantém o que está no sistema.`);
  if (missing !== "none") lines.push(missing === "hide" ? t`Fora da planilha: tirar do atendimento.` : t`Fora da planilha: marcar como indisponível.`);
  return lines;
}

// ── Últimas escolhas (por aparelho e organização) ────────────────────────

export const importSettingsKey = (organizationId: string) => `hnbcrm.catalogImport.${organizationId}`;

export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const isOneOf = <T extends string>(value: unknown, list: readonly T[]): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

/**
 * Escolha salva antes de `knownFields` existir: só dá para saber que era "todos" quando o que falta é exatamente o
 * conjunto que ainda não existia na época. Qualquer outra combinação foi a pessoa que desmarcou.
 */
const LEGACY_LATER_FIELDS: readonly (readonly UpdateField[])[] = [
  ["itemType", "quantity", "visibility", "owner", "fields"],
  ["quantity", "visibility", "owner", "fields"],
];

/** Escolha que tinha TODOS os campos da época continua "todos" (ganha os novos); escolha parcial fica como está. */
function withLaterFields(fields: UpdateField[], knownFields: unknown): UpdateField[] {
  const missing = UPDATE_FIELDS.filter((f) => !fields.includes(f));
  if (Array.isArray(knownFields)) {
    return missing.every((f) => !knownFields.includes(f)) ? [...UPDATE_FIELDS] : fields;
  }
  const legacy = LEGACY_LATER_FIELDS.some((later) => later.length === missing.length && later.every((f) => missing.includes(f)));
  return legacy ? [...UPDATE_FIELDS] : fields;
}

/** Lê as últimas escolhas; qualquer coisa estranha volta ao padrão (nunca lança). */
export function loadImportSettings(storage: SettingsStorage | null, organizationId: string): ImportSettings {
  try {
    const raw = storage?.getItem(importSettingsKey(organizationId));
    if (!raw) return DEFAULT_IMPORT_SETTINGS;
    const data = JSON.parse(raw) as Record<string, unknown>;
    const o = (data.options ?? {}) as Record<string, unknown>;
    const fields = Array.isArray(o.updateFields) ? o.updateFields.filter((f): f is UpdateField => isOneOf(f, UPDATE_FIELDS)) : null;
    const percent = typeof o.priceAlertPercent === "number" && Number.isFinite(o.priceAlertPercent) && o.priceAlertPercent >= 0 ? Math.min(o.priceAlertPercent, 100_000) : DEFAULT_PRICE_ALERT_PERCENT;
    return {
      missing: isOneOf(data.missing, ["none", "hide", "unavailable"] as const) ? data.missing : "none",
      options: {
        duplicates: isOneOf(o.duplicates, ["update", "skip"] as const) ? o.duplicates : DEFAULT_IMPORT_OPTIONS.duplicates,
        emptyCells: isOneOf(o.emptyCells, ["keep", "clear"] as const) ? o.emptyCells : DEFAULT_IMPORT_OPTIONS.emptyCells,
        creation: isOneOf(o.creation, ["create", "hidden", "skip"] as const) ? o.creation : DEFAULT_IMPORT_OPTIONS.creation,
        updateFields: fields ? withLaterFields(fields, data.knownFields) : [...UPDATE_FIELDS],
        priceAlertPercent: percent,
      },
    };
  } catch {
    return DEFAULT_IMPORT_SETTINGS;
  }
}

export function saveImportSettings(storage: SettingsStorage | null, organizationId: string, settings: ImportSettings): void {
  try {
    // `knownFields`: os campos que existiam quando a pessoa escolheu (ver `withLaterFields`).
    storage?.setItem(importSettingsKey(organizationId), JSON.stringify({ ...settings, knownFields: UPDATE_FIELDS }));
  } catch {
    // Sem armazenamento (modo privado, cheio): só não lembra.
  }
}
