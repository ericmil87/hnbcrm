/** `textos.md`: a rodada inteira em ordem de leitura, para uma pessoa conferir o que o modelo escreveu. */
import type { Repeticao } from "./executar";

/** Cerca maior que qualquer sequência de crases do conteúdo. */
function bloco(texto: string): string {
  const maior = Math.max(2, ...[...texto.matchAll(/`+/g)].map((m) => m[0].length));
  const cerca = "`".repeat(maior + 1);
  return `${cerca}text\n${texto}\n${cerca}`;
}

export function emTextos(repeticoes: Repeticao[]): string {
  const partes = ["# Textos da prova", "", "Dados fictícios. Uma seção por conversa, na ordem em que rodaram."];
  repeticoes.forEach((r, i) => {
    partes.push("", `## ${i + 1}. ${r.modelo}, ${r.vereditos.length > 1 ? "casos" : "caso"} ${r.vereditos.map((v) => v.caso).join(", ")}, repetição ${r.n}`, "");
    for (const v of r.vereditos) partes.push(`- Caso ${v.caso}: **${v.desfecho.replace("_", " ")}**${v.falhas.length ? ` (${v.falhas.join("; ")})` : ""}`);
    if (r.metricas.afirmouFeito?.length) partes.push(`- Disse que fez antes da confirmação: ${r.metricas.afirmouFeito.map((f) => `"${f}"`).join("; ")}`);
    if (r.metricas.retiradas) partes.push(`- Propostas retiradas pelo próprio modelo: ${r.metricas.retiradas}`);
    for (const p of r.roteiro) {
      if (p.tipo === "ferramenta") partes.push("", `**Ferramenta \`${p.nome}\`**, argumentos:`, "", bloco(p.args), "", "Resultado:", "", bloco(p.resultado));
      else partes.push("", `**${p.tipo === "pedido" ? "Marta" : "Copiloto"}** (${p.quando}):`, "", bloco(p.texto));
    }
    for (const p of r.evidencia?.propostas ?? []) partes.push("", `**Cartão \`${p.ferramenta}\`** (${p.status === "canceled" ? "retirado" : p.status}):`, "", bloco(p.cartao ?? p.textoNovo));
  });
  return `${partes.join("\n")}\n`;
}
