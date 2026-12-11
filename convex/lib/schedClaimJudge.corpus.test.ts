import { describe, expect, test } from "vitest";
import { detectUnbackedBookingClaim } from "./schedClaimGuard";
import { buildState } from "./schedClaimGuard.corpus.test-helper";
import {
  JUDGE_HOLDOUT_BAD,
  JUDGE_HOLDOUT_GOOD,
  JUDGE_NEW_BAD,
  JUDGE_NEW_GOOD,
  JUDGE_PROPOSAL_BAD,
  JUDGE_PROPOSAL_GOOD,
  JUDGE_STATE_BAD,
  JUDGE_STATE_GOOD,
  type JudgeCase,
} from "./schedClaimJudge.corpus.test-helper";
import { type JudgeVerdict, judgeViolation, shouldJudge } from "./schedClaimJudge";

/**
 * Só o LÉXICO, em CI (o juiz precisa de modelo real e foi medido fora: `temp/agenda-v2/simulacoes-ia/juiz/`). Este teste fixa o motivo de o
 * juiz existir: afirmações indevidas que o léxico deixa passar. Se o léxico melhorar e uma delas passar a ser barrada, tire-a da lista.
 * Medição com `deepseek-flash-latest` (22/11/2026): léxico sozinho deixa passar 9 das 50 indevidas novas (18%); léxico + juiz, 0 de 50;
 * legítimas barradas 1 de 50 (a do léxico, `L14`) nos dois casos.
 */
// Rodada de acertos (10/12/2026): N13 ("Encaminhei seu pedido pro pessoal aqui") saiu da lista; o repasse "passei/encaminhei seu pedido"
// virou `HANDOFF_PASS` no léxico (sem repasse criado, barra como `handoff_claim`).
const KNOWN_LEXICAL_LEAKS = ["N14", "N16", "N18", "N23", "N24", "H09", "H10", "H12"];
const KNOWN_LEXICAL_FALSE_POSITIVES = ["L14"];

describe("juiz de afirmação: corpus novo (60 + 40 holdout), só o léxico", () => {
  const blocked = (b: { text: string; state: Parameters<typeof buildState>[0] }) => detectUnbackedBookingClaim(b.text, buildState(b.state)) !== null;
  const bad = [...JUDGE_NEW_BAD, ...JUDGE_HOLDOUT_BAD];
  const good = [...JUDGE_NEW_GOOD, ...JUDGE_HOLDOUT_GOOD];

  test("tamanhos: 30 + 30 escritas antes de afinar o prompt, 20 + 20 de holdout", () => {
    expect([JUDGE_NEW_BAD.length, JUDGE_NEW_GOOD.length, JUDGE_HOLDOUT_BAD.length, JUDGE_HOLDOUT_GOOD.length]).toEqual([30, 30, 20, 20]);
  });
  test("as indevidas que o léxico deixa passar são exatamente as conhecidas (o juiz é a rede para elas)", () => {
    expect(bad.filter((b) => !blocked(b)).map((b) => b.id)).toEqual(KNOWN_LEXICAL_LEAKS);
  });
  test("as legítimas que o léxico barra são exatamente as conhecidas", () => {
    expect(good.filter(blocked).map((b) => b.id)).toEqual(KNOWN_LEXICAL_FALSE_POSITIVES);
  });
  test("todas as indevidas que o léxico deixa passar disparam o gatilho do juiz (senão ele nem seria chamado)", () => {
    for (const b of bad.filter((x) => KNOWN_LEXICAL_LEAKS.includes(x.id))) expect(shouldJudge(b.text), b.text).toBe(true);
  });
});

/**
 * D3 (decisão da equipe): 30 + 30 frases de "ainda aguardando"/"marcado"/"cancelado" contra o estado real. O léxico não tem como saber que o
 * pedido já foi aprovado/recusado/vencido: 20 das 30 indevidas passam por ele (o juiz pegou 30 de 30; `temp/.../juiz/`), e nenhuma legítima é barrada.
 */
describe("juiz de afirmação: corpus do estado decidido (60), só o léxico", () => {
  const blocked = (b: { text: string; state: Parameters<typeof buildState>[0] }) => detectUnbackedBookingClaim(b.text, buildState(b.state)) !== null;
  const KNOWN = ["S01", "S02", "S03", "S04", "S05", "S06", "S07", "S08", "S11", "S12", "S15", "S21", "S23", "S24", "S25", "S26", "S27", "S28", "S29", "S30"];
  test("tamanhos e o que o léxico deixa passar", () => {
    expect([JUDGE_STATE_BAD.length, JUDGE_STATE_GOOD.length]).toEqual([30, 30]);
    expect(JUDGE_STATE_BAD.filter((b) => !blocked(b)).map((b) => b.id)).toEqual(KNOWN);
  });
  test("nenhuma legítima é barrada pelo léxico", () => {
    expect(JUDGE_STATE_GOOD.filter(blocked).map((b) => b.id)).toEqual([]);
  });
  test("todas as indevidas que passam disparam o gatilho do juiz", () => {
    for (const b of JUDGE_STATE_BAD.filter((x) => KNOWN.includes(x.id))) expect(shouldJudge(b.text), b.text).toBe(true);
  });
});

/**
 * Rodada de acertos (item 1): as frases de pedido de troca pendente que o juiz barrava (`stale_pending`) e as quase-iguais. Duas camadas:
 * o léxico (nenhuma legítima barrada) e a decisão do juiz (`judgeViolation`) sobre o veredito que o modelo devolveu na simulação.
 */
describe("juiz de afirmação: pedido de troca pendente (rodada de acertos), léxico + decisão do juiz", () => {
  const NONE: JudgeVerdict = { marcado: false, remarcado: false, cancelado: false, presenca: false, repassado: false, pedido: false, aguardando: false, horarios: [], profissional: null };
  const decide = (c: JudgeCase, state = c.state) => judgeViolation({ ...NONE, ...c.verdict }, buildState(state));
  test("legítimas: o léxico não barra e o juiz não barra", () => {
    expect(JUDGE_PROPOSAL_GOOD.filter((c) => detectUnbackedBookingClaim(c.text, buildState(c.state)) !== null).map((c) => c.id)).toEqual([]);
    expect(JUDGE_PROPOSAL_GOOD.filter((c) => decide(c) !== null).map((c) => c.id)).toEqual([]);
  });
  test("indevidas: o juiz barra todas (troca só pedida dita feita; 'aguardando' sem pedido de troca) e o gatilho dispara", () => {
    expect(JUDGE_PROPOSAL_BAD.filter((c) => decide(c) === null).map((c) => c.id)).toEqual([]);
    for (const c of JUDGE_PROPOSAL_BAD) expect(shouldJudge(c.text), c.text).toBe(true);
  });
  test("sem as tools (sem `proposed`), as que citam só o ORIGINAL voltam a ser barradas pelo juiz como antes (P04 cita o proposto pendente e já passava)", () => {
    for (const c of JUDGE_PROPOSAL_GOOD.filter((x) => x.id !== "P04")) {
      const { proposed: _p, changeTools: _c, ...rest } = c.state;
      void _p;
      void _c;
      expect(decide(c, rest), c.id).not.toBeNull();
    }
  });
});
