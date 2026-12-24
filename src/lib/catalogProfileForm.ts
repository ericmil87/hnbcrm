// Perfil do produto na tela: o formulário guarda os atributos como texto
// ("nome: valor" por linha); os chips do perfil leem e regravam esse texto pelas
// mesmas regras do servidor (`convex/lib/catalogProfile.ts`). Puro.
import { readProfile, writeProfile, type Profile, type Trait } from "../../convex/lib/catalogProfile";

type Attribute = { name: string; value: string };

/** Linhas válidas "nome: valor"; as inválidas ficam para a validação do formulário. */
export function attributesFromText(text: string): Attribute[] {
  const out: Attribute[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (name && value) out.push({ name, value });
  }
  return out;
}

export const attributesToText = (attributes: Attribute[]) => attributes.map((a) => `${a.name}: ${a.value}`).join("\n");

export const profileFromText = (text: string, traits: Trait[]): Profile => readProfile(attributesFromText(text), traits).profile;

/**
 * Troca os valores de UMA característica no texto, mantendo as outras linhas.
 * Linhas inválidas são preservadas no fim (o formulário ainda mostra o erro).
 */
export function setTraitInText(text: string, traits: Trait[], key: string, values: string[]): string {
  const invalid = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && (l.indexOf(":") <= 0 || !l.slice(l.indexOf(":") + 1).trim()));
  const next = writeProfile(attributesFromText(text), { [key]: values }, traits, "replace");
  return [attributesToText(next), ...invalid].filter(Boolean).join("\n");
}

/** Liga ou desliga um valor (característica de um valor só troca). */
export function toggleValue(current: string[], value: string, multi: boolean): string[] {
  if (current.includes(value)) return current.filter((v) => v !== value);
  return multi ? [...current, value] : [value];
}

/** Perfil como lista (formato da mutation `applyProfiles`). */
export const profileEntries = (profile: Profile) =>
  Object.entries(profile)
    .filter(([, values]) => values.length > 0)
    .map(([key, values]) => ({ key, values }));

/** Resumo curto para listas ("Ocasião: noite, dia · Intensidade: marcante"). */
export function profileSummary(profile: Profile, traits: Trait[]): string {
  return traits
    .filter((t) => (profile[t.key]?.length ?? 0) > 0)
    .map((t) => `${t.name}: ${profile[t.key].join(", ")}`)
    .join(" · ");
}

/** Valores da característica como texto: um por linha, sinônimos depois de ":" ("noite: balada, noturno"). */
export const traitValuesToText = (values: { value: string; synonyms: string[] }[]) =>
  values.map((v) => (v.synonyms.length > 0 ? `${v.value}: ${v.synonyms.join(", ")}` : v.value)).join("\n");

export function traitValuesFromText(text: string): { value: string; synonyms: string[] }[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(":");
      if (at < 0) return { value: line, synonyms: [] };
      return {
        value: line.slice(0, at).trim(),
        synonyms: line
          .slice(at + 1)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      };
    })
    .filter((v) => v.value);
}
