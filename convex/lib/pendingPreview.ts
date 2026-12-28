/**
 * Texto do cartão de confirmação do Copiloto (`pendingActions.preview`). Módulo
 * puro. O cartão traz o texto INTEIRO que será gravado ou enviado; o modelo
 * recebe só o `summary`, porque o corpo já está nos argumentos da chamada dele.
 */

const NAME_MAX = 100;

/**
 * Texto de terceiro (nome de lead, campanha, grupo, pessoa) em UMA linha: sem
 * quebra, controle nem inversão de direção, para não imitar uma linha do cartão.
 * `max: Infinity` quando o próprio valor vai ser gravado (não pode sair cortado).
 */
export function oneLine(text: string, max: number = NAME_MAX): string {
  const flat = text
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  const chars = Array.from(flat);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : flat;
}

/**
 * Cartão de mensagem ou instrução: cabeçalho (uma ou mais linhas, nenhuma em
 * branco), UMA linha em branco e o corpo literal. A tela separa na PRIMEIRA linha
 * em branco (contrato em `docs/architecture/ai-copilot.md`), então os nomes do
 * cabeçalho passam por `oneLine`.
 */
export function messageCard(header: string[], body: string): { preview: string; summary: string } {
  const head = header.join("\n");
  return {
    preview: `${head}\n\n${body}`,
    summary: `${head}\n(texto de ${body.length} caracteres, completo no cartão)`,
  };
}
