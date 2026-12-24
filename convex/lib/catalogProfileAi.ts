// "Gerar perfil com IA": o modelo LÊ os produtos e SUGERE valores do vocabulário
// da empresa. Nada é gravado: a resposta passa por `validateProfileReply` e a
// pessoa revisa antes. Puro.
import { ENVELOPE_SYSTEM_NOTICE, wrapUntrustedJson } from "./promptEnvelope";
import { vocabularyLines, type Trait } from "./catalogProfile";

/** Produtos por chamada ao modelo (a ação aceita mais e divide). */
export const PROFILE_AI_BATCH = 10;
/** Produtos por clique na tela. */
export const PROFILE_AI_MAX = 20;
const DESCRIPTION_CHARS = 1500;

export type ProfileAiProduct = {
  code: string;
  name: string;
  brand?: string;
  category?: string;
  description?: string;
  tags: string[];
  attributes: { name: string; value: string }[];
};

export function buildProfilePrompt(traits: Trait[], products: ProfileAiProduct[]): { system: string; user: string } {
  const system = [
    "Você classifica produtos de um catálogo nas CARACTERÍSTICAS que a empresa definiu.",
    "Use SOMENTE as características e os valores da lista abaixo, escritos exatamente como estão. Nunca invente característica nem valor.",
    "Escolha um valor só quando o nome, a descrição, a categoria, as etiquetas ou os atributos do produto indicarem isso com clareza. Na dúvida, deixe a característica de fora.",
    'Característica marcada "(um valor só)" recebe no máximo um valor.',
    ENVELOPE_SYSTEM_NOTICE,
    "",
    "CARACTERÍSTICAS:",
    ...vocabularyLines(traits).map((line) => `- ${line}`),
    "",
    'Responda só com JSON: {"produtos":[{"codigo":"<código>","perfil":{"<Característica>":["<valor>"]}}]}. Um item por produto recebido, com o código exato.',
  ].join("\n");
  const user = wrapUntrustedJson(
    "produtos do catálogo",
    products.map((p) => ({
      codigo: p.code,
      nome: p.name,
      ...(p.brand ? { marca: p.brand } : {}),
      ...(p.category ? { categoria: p.category } : {}),
      ...(p.description ? { descricao: p.description.slice(0, DESCRIPTION_CHARS) } : {}),
      ...(p.tags.length > 0 ? { etiquetas: p.tags } : {}),
      ...(p.attributes.length > 0 ? { atributos: p.attributes } : {}),
    })),
  );
  return { system, user };
}
