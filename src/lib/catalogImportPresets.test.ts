import { describe, expect, it } from "vitest";
import { UPDATE_FIELDS } from "../../convex/lib/catalogImportDiff";
import {
  DEFAULT_IMPORT_SETTINGS,
  IMPORT_PRESETS,
  applyPreset,
  describeSettings,
  detectPreset,
  importSettingsKey,
  loadImportSettings,
  saveImportSettings,
  type SettingsStorage,
} from "./catalogImportPresets";

const memory = (): SettingsStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};

describe("modos prontos", () => {
  it("cada modo é reconhecido como ele mesmo", () => {
    for (const preset of IMPORT_PRESETS) expect(detectPreset(preset.settings)).toBe(preset.id);
  });

  it("os quatro modos fazem o que dizem", () => {
    const by = (id: string) => IMPORT_PRESETS.find((p) => p.id === id)!.settings;
    expect(by("padrao")).toEqual(DEFAULT_IMPORT_SETTINGS);
    expect(by("precos").options).toMatchObject({ updateFields: ["price", "compareAtPrice", "availability"], creation: "skip", duplicates: "update" });
    expect(by("precos").missing).toBe("none");
    expect(by("sincronizar")).toMatchObject({ missing: "hide", options: { emptyCells: "clear", duplicates: "update" } });
    expect(by("novos").options).toMatchObject({ duplicates: "skip", creation: "hidden" });
    expect(by("novos").options.updateFields).toHaveLength(UPDATE_FIELDS.length);
  });

  it("mexer em uma opção vira Personalizado; o limite de reajuste não muda o modo", () => {
    const base = DEFAULT_IMPORT_SETTINGS;
    expect(detectPreset({ ...base, options: { ...base.options, priceAlertPercent: 10 } })).toBe("padrao");
    expect(detectPreset({ ...base, options: { ...base.options, creation: "create" } })).toBeNull();
    expect(detectPreset({ ...base, missing: "unavailable" })).toBeNull();
    expect(detectPreset({ ...base, options: { ...base.options, updateFields: ["price"] } })).toBeNull();
  });

  it("aplicar um modo guarda o limite de reajuste que a pessoa já tinha", () => {
    const current = { ...DEFAULT_IMPORT_SETTINGS, options: { ...DEFAULT_IMPORT_SETTINGS.options, priceAlertPercent: 12 } };
    const next = applyPreset("sincronizar", current);
    expect(next.options.priceAlertPercent).toBe(12);
    expect(next.missing).toBe("hide");
    expect(applyPreset("precos", current).options.creation).toBe("skip");
  });

  it("descreve as escolhas em frases", () => {
    expect(describeSettings(DEFAULT_IMPORT_SETTINGS)).toEqual([
      "O que já existe: atualizar.",
      "O que é novo: criar fora do atendimento.",
      "Célula vazia: mantém o que está no sistema.",
    ]);
    const lines = describeSettings(IMPORT_PRESETS.find((p) => p.id === "precos")!.settings);
    expect(lines).toContain("Só estes campos mudam: 3 de 19.");
    expect(lines).toContain("O que é novo: não criar.");
    expect(describeSettings(IMPORT_PRESETS.find((p) => p.id === "sincronizar")!.settings)).toContain("Fora da planilha: tirar do atendimento.");
  });
});

describe("últimas escolhas", () => {
  it("guarda e devolve por organização", () => {
    const storage = memory();
    const settings = { ...DEFAULT_IMPORT_SETTINGS, missing: "hide" as const, options: { ...DEFAULT_IMPORT_SETTINGS.options, creation: "skip" as const, updateFields: ["price" as const] } };
    saveImportSettings(storage, "org1", settings);
    expect(loadImportSettings(storage, "org1")).toEqual(settings);
    expect(loadImportSettings(storage, "org2")).toEqual(DEFAULT_IMPORT_SETTINGS);
    expect([...storage.data.keys()]).toEqual([importSettingsKey("org1")]);
  });

  it("escolha salva com todos os campos de antes ganha os que vieram depois; escolha parcial não", () => {
    const storage = memory();
    const before = UPDATE_FIELDS.filter((f) => !["itemType", "fields", "quantity", "visibility", "owner"].includes(f));
    storage.setItem(importSettingsKey("o"), JSON.stringify({ options: { ...DEFAULT_IMPORT_SETTINGS.options, updateFields: before } }));
    expect(loadImportSettings(storage, "o").options.updateFields).toEqual([...UPDATE_FIELDS]);
    storage.setItem(importSettingsKey("o"), JSON.stringify({ options: { ...DEFAULT_IMPORT_SETTINGS.options, updateFields: ["price"] } }));
    expect(loadImportSettings(storage, "o").options.updateFields).toEqual(["price"]);
  });

  it.each([
    [["itemType", "fields"]],
    [["itemType"]],
    [["fields"]],
    [["itemType", "quantity", "visibility", "owner", "fields"]],
  ])("recarregar preserva o que a pessoa desmarcou: %j", (unchecked) => {
    const storage = memory();
    const updateFields = UPDATE_FIELDS.filter((f) => !unchecked.includes(f));
    saveImportSettings(storage, "o", { ...DEFAULT_IMPORT_SETTINGS, options: { ...DEFAULT_IMPORT_SETTINGS.options, updateFields } });
    expect(loadImportSettings(storage, "o").options.updateFields).toEqual(updateFields);
  });

  it("escolha antiga, sem registro dos campos da época, não remarca uma desmarcação parcial", () => {
    const storage = memory();
    const updateFields = UPDATE_FIELDS.filter((f) => f !== "itemType" && f !== "fields");
    storage.setItem(importSettingsKey("o"), JSON.stringify({ options: { ...DEFAULT_IMPORT_SETTINGS.options, updateFields } }));
    expect(loadImportSettings(storage, "o").options.updateFields).toEqual(updateFields);
  });

  it("campo que surgir depois entra para quem tinha todos marcados", () => {
    const storage = memory();
    const known = UPDATE_FIELDS.filter((f) => f !== "fields");
    storage.setItem(importSettingsKey("o"), JSON.stringify({ knownFields: known, options: { ...DEFAULT_IMPORT_SETTINGS.options, updateFields: known } }));
    expect(loadImportSettings(storage, "o").options.updateFields).toEqual([...UPDATE_FIELDS]);
  });

  it("valor estranho volta ao padrão sem lançar erro", () => {
    const storage = memory();
    storage.setItem(importSettingsKey("o"), "não é json");
    expect(loadImportSettings(storage, "o")).toEqual(DEFAULT_IMPORT_SETTINGS);
    storage.setItem(importSettingsKey("o"), JSON.stringify({ missing: "apagar", options: { duplicates: "x", creation: 3, updateFields: ["price", "senha"], priceAlertPercent: -5 } }));
    const loaded = loadImportSettings(storage, "o");
    expect(loaded.missing).toBe("none");
    expect(loaded.options).toMatchObject({ duplicates: "update", creation: "hidden", updateFields: ["price"], priceAlertPercent: 30 });
  });

  it("sem armazenamento ou com armazenamento que falha, nada quebra", () => {
    expect(loadImportSettings(null, "o")).toEqual(DEFAULT_IMPORT_SETTINGS);
    expect(() => saveImportSettings(null, "o", DEFAULT_IMPORT_SETTINGS)).not.toThrow();
    const broken: SettingsStorage = {
      getItem: () => {
        throw new Error("bloqueado");
      },
      setItem: () => {
        throw new Error("cheio");
      },
    };
    expect(loadImportSettings(broken, "o")).toEqual(DEFAULT_IMPORT_SETTINGS);
    expect(() => saveImportSettings(broken, "o", DEFAULT_IMPORT_SETTINGS)).not.toThrow();
  });
});
