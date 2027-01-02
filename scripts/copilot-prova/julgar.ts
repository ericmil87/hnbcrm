/** Veredito de um caso a partir da evidência gravada. Puro: `executar.ts` usa na rodada, `comparar.ts` usa de novo depois. */
import { type EvidenciaProva, verificarCasoProva } from "./verificadores.ts";

/** `falha_tecnica` (rede, provedor, teto) não é erro do modelo: fica fora da taxa de acerto. */
export type Desfecho = "acerto" | "erro" | "falha_tecnica";
export type Veredito = { caso: string; desfecho: Desfecho; falhas: string[] };

/** Encerramentos do turno que são culpa do modelo; qualquer outro erro é técnico. */
const ERRO_DO_MODELO = /Limite de ferramentas|filtro de conteúdo/;

export function julgar(caso: string, evidencia: EvidenciaProva, ultimoTurno: { status: string; erro?: string }): Veredito {
  const { falhas } = verificarCasoProva(caso, evidencia);
  if (ultimoTurno.status === "done") return { caso, desfecho: falhas.length === 0 ? "acerto" : "erro", falhas };
  const doModelo = ERRO_DO_MODELO.test(ultimoTurno.erro ?? "");
  return { caso, desfecho: doModelo ? "erro" : "falha_tecnica", falhas: [`turno terminou em erro: ${ultimoTurno.erro}`, ...(doModelo ? falhas : [])] };
}
