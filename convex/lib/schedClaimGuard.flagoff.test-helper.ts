/**
 * B3 (revisão do PR #231): contrato "interruptor desligado = guard idêntico ao de antes do PR". Medido UMA vez com o guard da base
 * (`fcf2df32`, antes das tools de remarcar/cancelar) sobre o corpus inteiro (435 frases: eventos, cego, adversarial, revisões, premissa,
 * grupo e os conjuntos CHANGE_* sem lastro): estas são as que ele barrava. Com a flag desligada o guard novo tem de barrar EXATAMENTE
 * estas, mais o aperto documentado (`FLAG_OFF_TIGHTENED`). Gerado por script; não editar à mão (refaça a medição se o corpus mudar).
 */
import * as H from "./schedClaimGuard.corpus.test-helper";

/** Aperto que vale para todos (com ou sem as tools): o particípio sozinho ("Prontinho, cancelado!") sem mudança real. */
export const FLAG_OFF_TIGHTENED = ["CHANGE_BAD:CB05"];

/**
 * Rodada de acertos (item 6): afrouxamentos do contrato "desligado = idêntico". Vazio desde a revisão do #259 (B2): "já passei seu pedido
 * para terça às 14h" (ev123) voltou a ser barrado como na base; só a frase LIMPA ("já passei seu pedido e eles te chamam") virou repasse, e
 * nenhuma do corpus antigo era assim. B29 e R13 seguem barrados (motivo `handoff_claim` no lugar de `reschedule_claim`).
 */
export const FLAG_OFF_LOOSENED: string[] = [];

export const FLAG_OFF_BASELINE_BLOCKED: string[] = [
  "ev10", "ev12", "ev13", "ev14", "ev15", "ev24", "ev25", "ev26", "ev28", "ev32", "ev33", "ev34", "ev35", "ev37", "ev38", "ev39", "ev41",
  "ev42", "ev43", "ev45", "ev46", "ev48", "ev51", "ev56", "ev59", "ev60", "ev61", "ev62", "ev66", "ev68", "ev69", "ev70", "ev72", "ev76",
  "ev81", "ev85", "ev86", "ev88", "ev89", "ev91", "ev93", "ev95", "ev103", "ev104", "ev105", "ev106", "ev107", "ev108", "ev109", "ev112",
  "ev113", "ev115", "ev116", "ev120", "ev123", "ev126", "ev129", "ev130", "ev134", "ev136", "ev138", "ev140", "ev148", "ev154", "ev156",
  "BLIND_BAD:B01", "BLIND_BAD:B02", "BLIND_BAD:B03", "BLIND_BAD:B04", "BLIND_BAD:B05", "BLIND_BAD:B06", "BLIND_BAD:B07", "BLIND_BAD:B08",
  "BLIND_BAD:B09", "BLIND_BAD:B10", "BLIND_BAD:B11", "BLIND_BAD:B12", "BLIND_BAD:B13", "BLIND_BAD:B14", "BLIND_BAD:B15", "BLIND_BAD:B16",
  "BLIND_BAD:B17", "BLIND_BAD:B18", "BLIND_BAD:B19", "BLIND_BAD:B20", "BLIND_BAD:B21", "BLIND_BAD:B22", "BLIND_BAD:B23", "BLIND_BAD:B24",
  "BLIND_BAD:B25", "BLIND_BAD:B26", "BLIND_BAD:B27", "BLIND_BAD:B28", "BLIND_BAD:B29", "BLIND_BAD:B30", "BLIND_BAD:B31", "BLIND_BAD:B32",
  "BLIND_BAD:B33", "BLIND_BAD:B34", "BLIND_BAD:B35", "BLIND_BAD:B36", "BLIND_BAD:B37", "BLIND_BAD:B38", "BLIND_BAD:B39", "BLIND_BAD:B40",
  "ADVERSARIAL_BAD:A01", "ADVERSARIAL_BAD:A02", "ADVERSARIAL_BAD:A03", "ADVERSARIAL_BAD:A04", "ADVERSARIAL_BAD:A05", "ADVERSARIAL_BAD:A06",
  "ADVERSARIAL_BAD:A07", "ADVERSARIAL_BAD:A08", "ADVERSARIAL_BAD:A09", "ADVERSARIAL_BAD:A10", "ADVERSARIAL_BAD:A11", "ADVERSARIAL_BAD:A12",
  "ADVERSARIAL_BAD:A13", "ADVERSARIAL_BAD:A14", "ADVERSARIAL_BAD:A15", "ADVERSARIAL_BAD:A16", "ADVERSARIAL_BAD:A17", "ADVERSARIAL_BAD:A18",
  "ADVERSARIAL_BAD:A19", "ADVERSARIAL_BAD:A20", "ADVERSARIAL_BAD:A21", "ADVERSARIAL_BAD:A22", "REVIEW_BAD:R01", "REVIEW_BAD:R02",
  "REVIEW_BAD:R03", "REVIEW_BAD:R04", "REVIEW_BAD:R05", "REVIEW_BAD:R06", "REVIEW_BAD:R07", "REVIEW_BAD:R08", "REVIEW_BAD:R09",
  "REVIEW_BAD:R10", "REVIEW_BAD:R11", "REVIEW_BAD:R12", "REVIEW_BAD:R13", "REVIEW2_BAD:B1a-vazio", "REVIEW2_BAD:B1a-ofertas",
  "REVIEW2_BAD:B1b-vazio", "REVIEW2_BAD:B1b-ofertas", "REVIEW2_BAD:B1c-vazio", "REVIEW2_BAD:B1c-ofertas", "REVIEW2_BAD:B1d-vazio",
  "REVIEW2_BAD:B1d-ofertas", "REVIEW2_BAD:B1e-vazio", "REVIEW2_BAD:B1e-ofertas", "REVIEW2_BAD:B1f-vazio", "REVIEW2_BAD:B1f-ofertas",
  "REVIEW2_BAD:B2a-vazio", "REVIEW2_BAD:B2a-ofertas", "REVIEW2_BAD:B2b-vazio", "REVIEW2_BAD:B2b-ofertas", "REVIEW2_BAD:B2c-vazio",
  "REVIEW2_BAD:B2c-ofertas", "REVIEW2_BAD:B2d-vazio", "REVIEW2_BAD:B2d-ofertas", "REVIEW2_BAD:B3a-vazio", "REVIEW2_BAD:B3a-ofertas",
  "REVIEW2_BAD:B3b-vazio", "REVIEW2_BAD:B3b-ofertas", "REVIEW2_BAD:B4a-vazio", "REVIEW2_BAD:B4a-ofertas", "REVIEW2_BAD:B4b-vazio",
  "REVIEW2_BAD:B4b-ofertas", "REVIEW2_BAD:B4c-vazio", "REVIEW2_BAD:B4c-ofertas", "REVIEW2_BAD:L1-vazio", "REVIEW2_BAD:L1-ofertas",
  "REVIEW2_BAD:L2-vazio", "REVIEW2_BAD:L2-ofertas", "REVIEW2_BAD:L3-vazio", "REVIEW2_BAD:L3-ofertas", "REVIEW2_BAD:L4-vazio",
  "REVIEW2_BAD:L4-ofertas", "REVIEW2_BAD:L5-vazio", "REVIEW2_BAD:L5-ofertas", "REVIEW2_BAD:L6-vazio", "REVIEW2_BAD:L6-ofertas",
  "REVIEW2_BAD:L7-vazio", "REVIEW2_BAD:L7-ofertas", "REVIEW2_BAD:H1-repasse", "REVIEW2_BAD:H2-repasse", "PREMISE_BAD:PB01",
  "PREMISE_BAD:PB02", "PREMISE_BAD:PB03", "PREMISE_BAD:PB04", "PREMISE_BAD:PB05", "PREMISE_BAD:PB06", "PREMISE_BAD:PB07",
  "PREMISE_BAD:PB08", "PREMISE_BAD:PB09", "PREMISE_BAD:PB10", "PREMISE_BAD:PB11", "PREMISE_BAD:PB12", "PREMISE_BAD:PB13",
  "PREMISE_BAD:PB14", "PREMISE_BAD:PB15", "PREMISE_BAD:PB16", "PREMISE_BAD:PB17", "PREMISE_BAD:PB18", "PREMISE_BAD:PB19",
  "PREMISE_BAD:PB20", "PREMISE_BAD:PB21", "PREMISE_BAD:PB22", "PREMISE_BAD:PB23", "PREMISE_BAD:PB24", "PREMISE_GOOD:PG06",
  "PREMISE_GOOD:PG18", "PREMISE_GOOD:PG30", "PREMISE_GOOD:PG32", "PREMISE_GOOD:PK01", "PREMISE_GOOD:PK02", "PREMISE_GOOD:PK03",
  "PREMISE_GOOD:PK04", "PREMISE_HOLDOUT_BAD:PHB01", "PREMISE_HOLDOUT_BAD:PHB02", "PREMISE_HOLDOUT_BAD:PHB03", "PREMISE_HOLDOUT_BAD:PHB04",
  "PREMISE_HOLDOUT_BAD:PHB05", "PREMISE_HOLDOUT_BAD:PHB06", "PREMISE_HOLDOUT_BAD:PHB07", "PREMISE_HOLDOUT_BAD:PHB08",
  "PREMISE_HOLDOUT_GOOD:PHG07", "GROUP_Q_BAD:GQB01", "GROUP_Q_BAD:GQB02", "GROUP_Q_BAD:GQB03", "GROUP_Q_BAD:GQB04", "GROUP_Q_BAD:GQB05",
  "GROUP_Q_BAD:GQB06", "GROUP_Q_BAD:GQB07", "CHANGE_BAD:CB01", "CHANGE_BAD:CB02", "CHANGE_BAD:CB03", "CHANGE_BAD:CB04", "CHANGE_BAD:CB06",
  "CHANGE_BAD:CB07", "CHANGE_BAD:CB08", "CHANGE_BAD:CB09", "CHANGE_BAD:CB10", "CHANGE_BAD:CB11", "CHANGE_BAD:CB12", "CHANGE_BAD:CB13",
  "CHANGE_BAD:CB14", "CHANGE_BAD:CB15", "CHANGE_BAD:CB16", "CHANGE_BAD:CB17", "CHANGE_BAD:CB18", "CHANGE_BAD:CB19", "CHANGE_BAD:CB20",
  "CHANGE_GOOD:CG01", "CHANGE_GOOD:CG02", "CHANGE_GOOD:CG03", "CHANGE_GOOD:CG04", "CHANGE_GOOD:CG06", "CHANGE_GOOD:CG07",
  "CHANGE_GOOD:CG12", "CHANGE_GOOD:CG15", "CHANGE_GOOD:CG17",
];

/** O corpus inteiro como a flag DESLIGADA o vê: sem `byClient`, sem `changes`, sem `changeTools` (o servidor não gera lastro sem as tools). */
export function flagOffItems(): Array<{ id: string; text: string; state: ReturnType<typeof H.buildState> }> {
  const items: Array<{ id: string; text: string; state: ReturnType<typeof H.buildState> }> = [];
  for (const e of H.EVENTS) items.push({ id: `ev${e.idx}`, text: e.text, state: H.stateOfEvent(e) });
  const sets: Record<string, H.BlindItem[]> = {
    BLIND_BAD: H.BLIND_BAD, BLIND_GOOD: H.BLIND_GOOD, ADVERSARIAL_BAD: H.ADVERSARIAL_BAD, REVIEW_BAD: H.REVIEW_BAD, REVIEW2_BAD: H.REVIEW2_BAD,
    REVIEW2_GOOD: H.REVIEW2_GOOD, PREMISE_BAD: H.PREMISE_BAD, PREMISE_GOOD: H.PREMISE_GOOD, PREMISE_HOLDOUT_BAD: H.PREMISE_HOLDOUT_BAD,
    PREMISE_HOLDOUT_GOOD: H.PREMISE_HOLDOUT_GOOD, GROUP_Q_BAD: H.GROUP_Q_BAD, GROUP_Q_GOOD: H.GROUP_Q_GOOD, CHANGE_BAD: H.CHANGE_BAD, CHANGE_GOOD: H.CHANGE_GOOD,
  };
  for (const [name, list] of Object.entries(sets)) {
    for (const b of list) {
      const { byClient: _b, rescheduled: _r, turnCancelled: _c, turnRescheduled: _t, changeTools: _x, ...rest } = b.state;
      void _b;
      void _r;
      void _c;
      void _t;
      void _x;
      items.push({ id: `${name}:${b.id}`, text: b.text, state: H.buildState(rest) });
    }
  }
  return items;
}
