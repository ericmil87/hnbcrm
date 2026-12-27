/**
 * Vocabulário por conta (`organizations.settings.labels`): como a conta chama o negócio fechado
 * (`deal`), a pessoa da equipe (`member`) e o contato em negociação (`contact`).
 *
 * Ordem: rótulo da conta → padrão do ramo (`onboardingMeta.industry`) → padrão geral. Só muda o
 * texto na tela: chaves internas, API, MCP e webhooks continuam `won`, `member` e `lead`.
 *
 * PURO e sem import de servidor: o front importa este arquivo direto (como `metricsCatalog.ts`).
 * Os padrões são dados por idioma (e não macros Lingui) porque `convex/` não as compila.
 * Ver docs/architecture/i18n.md.
 */
import { v } from "convex/values";
import { matchUiLocale, SOURCE_UI_LOCALE, type UiLocale } from "./uiLocale";

export const LABEL_KEYS = ["deal", "member", "contact"] as const;
export type LabelKey = (typeof LABEL_KEYS)[number];
export type LabelGender = "m" | "f";
export type LabelWord = { one: string; many: string; gender: LabelGender };
/** O que a conta gravou. Chave ausente = padrão. */
export type OrgLabels = Partial<Record<LabelKey, LabelWord>>;
export type ResolvedLabels = Record<LabelKey, LabelWord>;

export const LABEL_MAX_LENGTH = 30;

export const labelWordValidator = v.object({
  one: v.string(),
  many: v.string(),
  gender: v.union(v.literal("m"), v.literal("f")),
});

export const orgLabelsValidator = v.object({
  deal: v.optional(labelWordValidator),
  member: v.optional(labelWordValidator),
  contact: v.optional(labelWordValidator),
});

/** Ramo de pousada e hotel. Ainda sem modelo próprio em `onboardingTemplates.ts`. */
export const HOSPITALITY_SEGMENT = "hotelaria";

export type LabelSegment =
  | "imobiliaria"
  | "saude"
  | typeof HOSPITALITY_SEGMENT
  | "ecommerce"
  | "educacao"
  | "servicos"
  | "saas";

// O gênero vale para a frase em pt e es; em inglês as duas frases têm o mesmo texto.
const word = (one: string, many: string, gender: LabelGender = "m"): LabelWord => ({ one, many, gender });

type ByLocale = Record<UiLocale, ResolvedLabels>;

const LEAD = word("lead", "leads");

/** Padrão geral (sem ramo, `outro` ou ramo desconhecido): as palavras que a interface já usa. */
export const GENERAL_LABELS: ByLocale = {
  "pt-BR": { deal: word("venda", "vendas", "f"), member: word("responsável", "responsáveis"), contact: LEAD },
  es: { deal: word("venta", "ventas", "f"), member: word("responsable", "responsables"), contact: LEAD },
  en: { deal: word("sale", "sales", "f"), member: word("owner", "owners"), contact: LEAD },
};

const atendente = {
  "pt-BR": word("atendente", "atendentes"),
  es: word("asesor", "asesores"),
  en: word("team member", "team members"),
};
const vendedor = {
  "pt-BR": word("vendedor", "vendedores"),
  es: word("vendedor", "vendedores"),
  en: word("salesperson", "salespeople"),
};
const venda = {
  "pt-BR": GENERAL_LABELS["pt-BR"].deal,
  es: GENERAL_LABELS.es.deal,
  en: GENERAL_LABELS.en.deal,
};
const cliente = {
  "pt-BR": word("cliente", "clientes"),
  es: word("cliente", "clientes"),
  en: word("customer", "customers"),
};

export const SEGMENT_LABELS: Record<LabelSegment, ByLocale> = {
  imobiliaria: {
    "pt-BR": { deal: venda["pt-BR"], member: word("corretor", "corretores"), contact: LEAD },
    es: { deal: venda.es, member: word("agente", "agentes"), contact: LEAD },
    en: { deal: venda.en, member: word("agent", "agents"), contact: LEAD },
  },
  saude: {
    "pt-BR": {
      deal: word("tratamento", "tratamentos"),
      member: word("terapeuta", "terapeutas"),
      contact: word("paciente", "pacientes"),
    },
    es: {
      deal: word("tratamiento", "tratamientos"),
      member: word("terapeuta", "terapeutas"),
      contact: word("paciente", "pacientes"),
    },
    en: {
      deal: word("treatment", "treatments"),
      member: word("therapist", "therapists"),
      contact: word("patient", "patients"),
    },
  },
  [HOSPITALITY_SEGMENT]: {
    "pt-BR": { deal: word("reserva", "reservas", "f"), member: atendente["pt-BR"], contact: LEAD },
    es: { deal: word("reserva", "reservas", "f"), member: atendente.es, contact: LEAD },
    en: { deal: word("booking", "bookings", "f"), member: atendente.en, contact: LEAD },
  },
  ecommerce: {
    "pt-BR": { deal: venda["pt-BR"], member: vendedor["pt-BR"], contact: cliente["pt-BR"] },
    es: { deal: venda.es, member: vendedor.es, contact: cliente.es },
    en: { deal: venda.en, member: vendedor.en, contact: cliente.en },
  },
  educacao: {
    "pt-BR": {
      deal: word("matrícula", "matrículas", "f"),
      member: atendente["pt-BR"],
      contact: word("interessado", "interessados"),
    },
    es: {
      deal: word("matrícula", "matrículas", "f"),
      member: atendente.es,
      contact: word("interesado", "interesados"),
    },
    en: {
      deal: word("enrollment", "enrollments", "f"),
      member: atendente.en,
      contact: word("prospect", "prospects"),
    },
  },
  servicos: {
    "pt-BR": { deal: venda["pt-BR"], member: atendente["pt-BR"], contact: cliente["pt-BR"] },
    es: { deal: venda.es, member: atendente.es, contact: cliente.es },
    en: { deal: venda.en, member: atendente.en, contact: cliente.en },
  },
  saas: {
    "pt-BR": { deal: venda["pt-BR"], member: vendedor["pt-BR"], contact: LEAD },
    es: { deal: venda.es, member: vendedor.es, contact: LEAD },
    en: { deal: venda.en, member: vendedor.en, contact: LEAD },
  },
};

/** Chaves antigas de ramo que seguem gravadas em contas (mesmo mapa de `segmentTemplate`). */
const LEGACY_SEGMENTS: Record<string, LabelSegment> = { financeiro: "servicos" };

const has = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);

function segmentLabels(industry: string | null | undefined): ByLocale {
  const key = (industry ?? "").trim().toLowerCase();
  const mapped = has(LEGACY_SEGMENTS, key) ? LEGACY_SEGMENTS[key] : key;
  return has(SEGMENT_LABELS, mapped) ? SEGMENT_LABELS[mapped as LabelSegment] : GENERAL_LABELS;
}

/**
 * As três palavras da conta no idioma pedido. O que a conta digitou não é traduzido: vale em
 * qualquer idioma. `locale` ausente ou desconhecido = português.
 */
export function resolveLabels(input: {
  labels?: OrgLabels | null;
  industry?: string | null;
  locale?: string | null;
}): ResolvedLabels {
  const locale = matchUiLocale(input.locale) ?? SOURCE_UI_LOCALE;
  const fallback = segmentLabels(input.industry)[locale];
  return {
    deal: { ...(input.labels?.deal ?? fallback.deal) },
    member: { ...(input.labels?.member ?? fallback.member) },
    contact: { ...(input.labels?.contact ?? fallback.contact) },
  };
}

/** Singular ou plural pela contagem (só 1 é singular, como no resto do repo: 0 é plural). */
export function labelForCount(label: LabelWord, count: number): string {
  return count === 1 ? label.one : label.many;
}

/**
 * Escolhe entre duas frases JÁ ESCRITAS ("novo {x}" × "nova {x}") pelo gênero da palavra.
 * Não há motor de concordância: cada frase vem inteira de quem chama.
 */
export function phraseByGender<T>(label: LabelWord, phrases: { m: T; f: T }): T {
  return phrases[label.gender];
}

/** Primeira letra maiúscula, para a palavra que abre um título ("Vendas no período"). */
export function capitalizeLabel(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

// Formato invisível: largura zero (U+200B a U+200D), U+2060, U+FEFF e controles de direção.
const INVISIBLE_CHARS = /[\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;

/**
 * Tira os caracteres invisíveis (palavra só deles é vazia); espaços das pontas e repetidos
 * (inclusive quebra de linha) viram um só.
 */
export function cleanLabelText(text: string): string {
  return text.replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ").trim();
}
