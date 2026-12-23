// Perfil do produto (módulo `catalog`): a empresa define as CARACTERÍSTICAS
// (ex.: "Ocasião": dia, noite, academia) e cada produto guarda os valores dela
// nos próprios `attributes`, uma entrada por característica, valores separados
// por ";" (o mesmo formato que a planilha já exporta e importa). Puro: serve ao
// servidor, à tela e ao atendente. Genérico: vale para qualquer segmento.
import { foldForSearch } from "./searchFold";

export const PROFILE_LIMITS = {
  traits: 15,
  values: 30,
  synonyms: 10,
  text: 60,
} as const;

export type TraitValue = { value: string; synonyms: string[] };
export type Trait = { name: string; key: string; values: TraitValue[]; multi: boolean };
export type TraitInput = { name: string; values: { value: string; synonyms?: string[] }[]; multi?: boolean };

/** Perfil de um produto: chave da característica → valores canônicos. */
export type Profile = Record<string, string[]>;

export class ProfileValidationError extends Error {}

const fail = (message: string): never => {
  throw new ProfileValidationError(message);
};

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

export const traitKey = (name: string) => foldForSearch(clean(name));

/** Mesma palavra, aceitando plural simples ("noite" × "noites"). */
const words = (text: string) => foldForSearch(text).split(/[^a-z0-9]+/).filter(Boolean);
const samePhrase = (a: string, b: string) => {
  const x = words(a).join(" ");
  const y = words(b).join(" ");
  return x.length > 0 && (x === y || x === `${y}s` || y === `${x}s`);
};

function shortText(raw: string, label: string): string {
  const text = clean(raw);
  if (!text) fail(`${label} vazio`);
  if (text.length > PROFILE_LIMITS.text) fail(`${label}: use no máximo ${PROFILE_LIMITS.text} caracteres`);
  if (text.includes(";")) fail(`${label}: não use ponto e vírgula`);
  return text;
}

/** Valida a característica: nome, valores e sinônimos sem repetir (acento e caixa não contam). */
export function normalizeTrait(input: TraitInput): Trait {
  const name = shortText(input.name, "Nome da característica");
  const seen = new Set<string>();
  const values: TraitValue[] = [];
  for (const raw of input.values) {
    if (!clean(raw.value)) continue;
    const value = shortText(raw.value, "Valor");
    const key = words(value).join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    const synonyms: string[] = [];
    for (const s of raw.synonyms ?? []) {
      if (!clean(s)) continue;
      const synonym = shortText(s, `Sinônimo de ${value}`);
      const sKey = words(synonym).join(" ");
      if (seen.has(sKey)) continue;
      seen.add(sKey);
      synonyms.push(synonym);
    }
    if (synonyms.length > PROFILE_LIMITS.synonyms) fail(`${value}: no máximo ${PROFILE_LIMITS.synonyms} sinônimos`);
    values.push({ value, synonyms });
  }
  if (values.length === 0) fail("Inclua pelo menos um valor");
  if (values.length > PROFILE_LIMITS.values) fail(`No máximo ${PROFILE_LIMITS.values} valores por característica`);
  return { name, key: traitKey(name), values, multi: input.multi ?? true };
}

/** Valor canônico a partir do valor ou de um sinônimo; `undefined` = fora da lista. */
export function resolveValue(trait: Pick<Trait, "values">, raw: string): string | undefined {
  for (const v of trait.values) {
    if (samePhrase(v.value, raw) || v.synonyms.some((s) => samePhrase(s, raw))) return v.value;
  }
  return undefined;
}

export const splitValues = (value: string) =>
  value
    .split(";")
    .map((part) => clean(part))
    .filter(Boolean);

type Attribute = { name: string; value: string };

/**
 * Lê o perfil a partir dos atributos. Valores fora da lista da característica
 * vão em `unknown` (a tela mostra; o atendente não usa para recomendar).
 */
export function readProfile(attributes: Attribute[], traits: Trait[]): { profile: Profile; unknown: Attribute[] } {
  const profile: Profile = {};
  const unknown: Attribute[] = [];
  const byKey = new Map(traits.map((t) => [t.key, t]));
  for (const attribute of attributes) {
    const trait = byKey.get(traitKey(attribute.name));
    if (!trait) continue;
    for (const raw of splitValues(attribute.value)) {
      const value = resolveValue(trait, raw);
      if (!value) {
        unknown.push({ name: trait.name, value: raw });
        continue;
      }
      const list = (profile[trait.key] ??= []);
      if (!list.includes(value)) list.push(value);
    }
  }
  return { profile, unknown };
}

/** Tem ao menos um valor conhecido de alguma característica. */
export const hasProfile = (attributes: Attribute[], traits: Trait[]) =>
  Object.keys(readProfile(attributes, traits).profile).length > 0;

/**
 * Grava o perfil nos atributos: troca (`replace`) ou soma (`add`) só as
 * características citadas; os demais atributos ficam como estão. Valor fora da
 * lista é descartado; característica de um valor só fica com o primeiro.
 */
export function writeProfile(
  attributes: Attribute[],
  profile: Profile,
  traits: Trait[],
  mode: "replace" | "add" = "replace",
): Attribute[] {
  const byKey = new Map(traits.map((t) => [t.key, t]));
  const current = readProfile(attributes, traits).profile;
  const touched = new Set<string>();
  const next: Profile = {};
  for (const [key, raw] of Object.entries(profile)) {
    const trait = byKey.get(key);
    if (!trait) continue;
    touched.add(key);
    const base = mode === "add" ? [...(current[key] ?? [])] : [];
    for (const r of raw) {
      const value = resolveValue(trait, r);
      if (value && !base.includes(value)) base.push(value);
    }
    next[key] = trait.multi ? base : base.slice(mode === "add" ? -1 : 0, mode === "add" ? undefined : 1);
  }
  const kept = attributes.filter((a) => !touched.has(traitKey(a.name)));
  const written = traits
    .filter((t) => touched.has(t.key) && (next[t.key]?.length ?? 0) > 0)
    .map((t) => ({ name: t.name, value: next[t.key].join("; ") }));
  return [...kept, ...written];
}

export type WantedTrait = { key: string; values: string[] };

/**
 * Quanto o produto atende ao perfil pedido. `reasons` = "Característica: valor"
 * de cada valor atendido (vai ao atendente como motivo da recomendação).
 */
export function matchProfile(
  productProfile: Profile,
  wanted: WantedTrait[],
  traits: Trait[],
): { matched: number; reasons: string[] } {
  const names = new Map(traits.map((t) => [t.key, t.name]));
  let matched = 0;
  const reasons: string[] = [];
  for (const want of wanted) {
    const have = productProfile[want.key] ?? [];
    const hits = want.values.filter((v) => have.includes(v));
    if (hits.length === 0) continue;
    matched++;
    reasons.push(`${names.get(want.key) ?? want.key}: ${hits.join(", ")}`);
  }
  return { matched, reasons };
}

/** Valida o pedido do modelo contra o vocabulário: o que não existe vai para `ignored`. */
export function resolveWanted(
  raw: { caracteristica?: unknown; valores?: unknown }[],
  traits: Trait[],
): { wanted: WantedTrait[]; ignored: string[] } {
  const wanted: WantedTrait[] = [];
  const ignored: string[] = [];
  for (const entry of raw.slice(0, PROFILE_LIMITS.traits)) {
    const name = typeof entry.caracteristica === "string" ? entry.caracteristica : "";
    const trait = traits.find((t) => t.key === traitKey(name) || samePhrase(t.name, name));
    const values = Array.isArray(entry.valores) ? entry.valores.filter((v): v is string => typeof v === "string") : [];
    if (!trait) {
      if (name) ignored.push(name.slice(0, PROFILE_LIMITS.text));
      continue;
    }
    const resolved: string[] = [];
    for (const v of values.slice(0, PROFILE_LIMITS.values)) {
      const value = resolveValue(trait, v);
      if (value) {
        if (!resolved.includes(value)) resolved.push(value);
      } else ignored.push(`${trait.name}: ${v.slice(0, PROFILE_LIMITS.text)}`);
    }
    if (resolved.length === 0) continue;
    const existing = wanted.find((w) => w.key === trait.key);
    if (existing) existing.values.push(...resolved.filter((v) => !existing.values.includes(v)));
    else wanted.push({ key: trait.key, values: resolved });
  }
  return { wanted, ignored };
}

/** Valores (e sinônimos) citados numa frase, já canônicos. Frase inteira, sem prefixo. */
export function detectProfile(text: string, traits: Trait[]): WantedTrait[] {
  const sentence = ` ${words(text).join(" ")} `;
  const found: WantedTrait[] = [];
  for (const trait of traits) {
    const values: string[] = [];
    for (const v of trait.values) {
      const forms = [v.value, ...v.synonyms].map((f) => words(f).join(" ")).filter(Boolean);
      const hit = forms.some((f) => sentence.includes(` ${f} `) || sentence.includes(` ${f}s `));
      if (hit && !values.includes(v.value)) values.push(v.value);
    }
    if (values.length > 0) found.push({ key: trait.key, values });
  }
  return found;
}

/** Vocabulário em texto para o prompt ("Ocasião: dia, noite, academia"). */
export const vocabularyLines = (traits: Trait[]) =>
  traits.map((t) => `${t.name}: ${t.values.map((v) => v.value).join(", ")}${t.multi ? "" : " (um valor só)"}`);

/** Ferramenta do atendente que recomenda pelo perfil (o servidor escolhe e escreve o motivo). */
export const RECOMMEND_TOOL = "recomendarProdutos";

/** Bloco do prompt do atendente, só com o catálogo ligado E vocabulário criado. */
export function recommendPromptBlock(traits: Trait[]): string {
  if (traits.length === 0) return "";
  return [
    "RECOMENDAÇÃO: quando o cliente descrever uso, ocasião, gosto ou necessidade (e não um nome do catálogo), chame recomendarProdutos SOZINHA com as características abaixo e espere o resultado. Se vier perfil_mencionado no contexto, use-o como ponto de partida.",
    "Apresente até 3 opções com {{pN.item}} e justifique SÓ com o campo motivo de cada um. Nunca afirme característica que não esteja em motivo ou atributos. Se vier parcial, diga que são as opções mais próximas; se não vier nada, pergunte mais detalhes ou chame a equipe.",
    "CARACTERÍSTICAS DA EMPRESA (escreva os valores exatamente assim):",
    ...vocabularyLines(traits).map((line) => `- ${line}`),
  ].join("\n");
}

/**
 * Lê a sugestão do modelo (`{"produtos":[{"codigo","perfil":{"Característica":["valor"]}}]}`):
 * só códigos pedidos, só características e valores do vocabulário; `multi:false` fica com o primeiro.
 */
export function validateProfileReply(raw: string, traits: Trait[], codes: string[]): Map<string, Profile> {
  const out = new Map<string, Profile>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  const list = (parsed as { produtos?: unknown })?.produtos;
  if (!Array.isArray(list)) return out;
  const allowed = new Set(codes);
  for (const item of list) {
    const code = (item as { codigo?: unknown })?.codigo;
    const perfil = (item as { perfil?: unknown })?.perfil;
    if (typeof code !== "string" || !allowed.has(code) || out.has(code) || !perfil || typeof perfil !== "object") continue;
    const profile: Profile = {};
    for (const [name, rawValues] of Object.entries(perfil as Record<string, unknown>)) {
      const trait = traits.find((t) => t.key === traitKey(name));
      if (!trait) continue;
      const values = (Array.isArray(rawValues) ? rawValues : [rawValues])
        .filter((v): v is string => typeof v === "string")
        .map((v) => resolveValue(trait, v))
        .filter((v): v is string => Boolean(v));
      const unique = [...new Set(values)];
      if (unique.length > 0) profile[trait.key] = trait.multi ? unique : unique.slice(0, 1);
    }
    out.set(code, profile);
  }
  return out;
}

export type ProfileTemplate = { id: string; label: string; traits: TraitInput[] };

const v = (value: string, ...synonyms: string[]) => ({ value, synonyms });

/** Modelos prontos: ponto de partida, a empresa edita à vontade. */
export const PROFILE_TEMPLATES: ProfileTemplate[] = [
  {
    id: "perfumaria",
    label: "Perfumaria",
    traits: [
      {
        name: "Ocasião",
        values: [
          v("dia", "diurno", "dia a dia"),
          v("noite", "noturno", "balada", "festa"),
          v("academia", "treino", "esporte"),
          v("trabalho", "escritório"),
          v("encontro", "romântico", "date"),
        ],
      },
      {
        name: "Família olfativa",
        values: [
          v("amadeirado", "madeira", "amadeirada"),
          v("cítrico", "citrico", "cítrica"),
          v("floral", "flores"),
          v("oriental", "especiado"),
          v("doce", "gourmand", "adocicado"),
          v("fresco", "refrescante", "leve"),
          v("aquático", "marinho"),
        ],
      },
      { name: "Intensidade", multi: false, values: [v("suave", "fraco"), v("moderada", "média"), v("marcante", "forte", "intensa")] },
      { name: "Público", values: [v("feminino", "mulher"), v("masculino", "homem"), v("unissex", "compartilhável")] },
    ],
  },
  {
    id: "cosmeticos",
    label: "Cosméticos e cuidados",
    traits: [
      { name: "Tipo de pele", values: [v("oleosa"), v("seca"), v("mista"), v("normal"), v("sensível", "sensivel")] },
      { name: "Tipo de cabelo", values: [v("liso"), v("ondulado"), v("cacheado", "cachos"), v("crespo"), v("com química", "quimica")] },
      {
        name: "Necessidade",
        values: [
          v("hidratação", "ressecamento"),
          v("oleosidade", "brilho"),
          v("anti-idade", "rugas", "linhas"),
          v("manchas", "clareamento"),
          v("queda", "fortalecimento"),
          v("frizz"),
        ],
      },
      { name: "Textura", values: [v("gel"), v("creme"), v("óleo", "oleo"), v("sérum", "serum"), v("spray")] },
    ],
  },
  {
    id: "moda",
    label: "Moda e acessórios",
    traits: [
      { name: "Estilo", values: [v("casual", "dia a dia"), v("social", "formal"), v("esportivo", "esporte"), v("festa", "balada")] },
      { name: "Ocasião", values: [v("trabalho", "escritório"), v("passeio"), v("festa", "evento"), v("praia")] },
      { name: "Estação", values: [v("verão", "calor"), v("inverno", "frio"), v("meia-estação", "outono", "primavera")] },
      { name: "Tecido", values: [v("algodão", "algodao"), v("linho"), v("jeans"), v("malha"), v("seda"), v("couro")] },
    ],
  },
  {
    id: "petshop",
    label: "Petshop",
    traits: [
      { name: "Espécie", values: [v("cão", "cachorro", "cao"), v("gato"), v("pássaro", "ave"), v("peixe")] },
      { name: "Porte", values: [v("pequeno"), v("médio", "medio"), v("grande")] },
      { name: "Idade", values: [v("filhote"), v("adulto"), v("idoso", "sênior", "senior")] },
      {
        name: "Necessidade",
        values: [v("pele sensível", "alergia"), v("controle de peso", "obesidade"), v("urinário", "rins"), v("castrado"), v("dentes", "tártaro")],
      },
    ],
  },
];

/** Junta um modelo ao vocabulário: característica nova entra, existente ganha os valores que faltam. */
export function mergeTemplate(current: Trait[], template: ProfileTemplate): { traits: Trait[]; added: number; extended: number } {
  const traits = current.map((t) => ({ ...t, values: t.values.map((x) => ({ ...x, synonyms: [...x.synonyms] })) }));
  let added = 0;
  let extended = 0;
  for (const input of template.traits) {
    const incoming = normalizeTrait(input);
    const existing = traits.find((t) => t.key === incoming.key);
    if (!existing) {
      traits.push(incoming);
      added++;
      continue;
    }
    let grew = false;
    for (const value of incoming.values) {
      if (existing.values.length >= PROFILE_LIMITS.values) break;
      if (resolveValue(existing, value.value)) continue;
      existing.values.push(value);
      grew = true;
    }
    if (grew) extended++;
  }
  return { traits, added, extended };
}
