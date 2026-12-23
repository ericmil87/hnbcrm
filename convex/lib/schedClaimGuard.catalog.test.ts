/**
 * Guard da agenda com o Catálogo LIGADO (`ClaimState.catalog`): falar de item não é marcar horário, promessa de horário continua barrada.
 * Sem o contexto o guard é o de sempre: cada frase liberada aqui tem de barrar sem ele.
 */
import { describe, expect, test } from "vitest";
import { asksToHold, type ClaimCatalog, type ClaimState, detectUnbackedBookingClaim } from "./schedClaimGuard";
import { buildState, type StateSpec } from "./schedClaimGuard.corpus.test-helper";
import { buildClaimState } from "./schedClaimState";
import { flagOffItems } from "./schedClaimGuard.flagoff.test-helper";

const CATALOG: ClaimCatalog = {
  itemNames: ["Kitnet", "Apartamento Jardim com varanda", "Avaliação nutricional com bioimpedância", "Consulta inicial", "Sala comercial Centro", "Chalé Azul"],
  itemLabels: ["Imóvel", "Imóveis"],
};
const blocked = (text: string, state: ClaimState) => detectUnbackedBookingClaim(text, state) !== null;
const on = (spec: StateSpec = {}, catalog = CATALOG): ClaimState => ({ ...buildState(spec), catalog });
/** O estado do turno em que o cliente escreveu `customer`. */
const asked = (customer: string, spec: StateSpec = {}): ClaimState => ({ ...on(spec), ...(asksToHold(customer) ? { customerAsksHold: true } : {}) });
const OFFERED: StateSpec = { offered: ["2026-11-24 10:00"] };
const PENDING: StateSpec = { existing: [["2026-11-24 10:00", "pending"]] };

describe("fala de item: barra sem o contexto do catálogo, passa com ele", () => {
  test.each([
    "Separei estas opções para você:\n{{p1.item}}\n{{p2.item}}",
    "Separei estas opções: {{p1.item}} e {{p2.item}}. Quer agendar uma visita?",
    "Separei três imóveis para você.",
    "Separei {{p1.item}} para você.",
    "Já separei os itens do seu pedido",
    "A Kitnet está reservada",
    "A Kitnet está reservada no momento, mas posso te mostrar outras opções.",
    "Esse imóvel já está reservado.",
    "{{p1.item}} está reservado no momento",
    "{{p1.item}} (reservado)",
    "{{p1.item}}: reservado",
    "{{p1.item}} está disponível e {{p2.item}} está reservado.",
    "O Apartamento Jardim está reservado para outro cliente.",
    "Certinho! A avaliação nutricional é {{p1.item}}.",
    "Prontinho! Temos avaliação nutricional: {{p1.item}}.",
    "Anotado! A avaliação nutricional sai por {{p1.preco}}.",
    "Tudo certo! Temos {{p1.item}}",
    "Tudo certo, temos {{p1.item}}.",
  ])("%s", (text) => {
    expect(blocked(text, buildState({}))).toBe(true);
    expect(blocked(text, on())).toBe(false);
    // A regra da premissa falsa não pega o que foi liberado.
    expect(blocked(text, { ...on(), noBookingOnFile: true })).toBe(false);
  });
});

describe("com a fala do cliente: passa com catálogo", () => {
  test.each([
    ["a kitnet está disponível?", "A Kitnet está reservada"],
    ["a kitnet está disponível?", "{{p1.item}} está reservado no momento"],
    ["a kitnet está disponível?", "Infelizmente a Kitnet está reservada para outro cliente."],
    ["o chalé ainda está livre?", "O chalé está reservado no momento."],
    ["quais apartamentos para alugar?", "Separei estas opções para você:"],
    ["quais apartamentos para alugar?", "Pronto! Separei estas opções para você:"],
    ["quais apartamentos para alugar?", "{{p1.item}} está pronto para morar e {{p2.item}} está reservado."],
    ["tem apartamento em Natal?", "Separei estas opções em Natal:"],
    ["tem kitnet?", "Tudo certo! Temos {{p1.item}}"],
    ["esse celular tem garantia?", "Separei estes modelos: {{p1.item}}"],
    ["tem guarda-roupa ou guarda-sol?", "Separei estas opções: {{p1.item}}"],
    ["tem maiô?", "Separei estes modelos de maiô: {{p1.item}}"],
  ])("%s → %s", (customer, text) => {
    expect(blocked(text, buildState({}))).toBe(true);
    expect(blocked(text, asked(customer))).toBe(false);
  });
});

describe("com a fala do cliente: promessa barra com catálogo", () => {
  test.each([
    // data ou período sem hora
    ["o chalé está livre?", "O chalé está reservado para 24 de dezembro."],
    ["o chalé está livre?", "O chalé está reservado para o fim de semana."],
    ["o chalé está livre?", "O chalé está reservado. Final de semana ótimo!"],
    ["o chalé está livre?", "O chalé está reservado no fim de semana."],
    ["o chalé está livre?", "O chalé está reservado em 1º de janeiro."],
    ["o chalé está livre?", "O chalé está reservado, 24 dez."],
    ["o chalé está livre?", "O chalé está reservado, 24/12."],
    ["o chalé está livre?", "O chalé está reservado no dia 24."],
    ["o chalé está livre?", "O chalé está reservado no dia vinte e quatro."],
    ["o chalé está livre?", "O chalé está reservado de 20 a 27."],
    ["o chalé está livre?", "O chalé está reservado em maio."],
    ["o chalé está livre?", "O chalé está reservado no feriadão."],
    ["o chalé está livre?", "O chalé está reservado no Natal."],
    ["o chalé está livre?", "O chalé está reservado no Réveillon."],
    ["o chalé está livre?", "O chalé está reservado no Ano Novo."],
    ["o chalé está livre?", "O chalé está reservado no Carnaval."],
    ["o chalé está livre?", "O chalé está reservado na Páscoa."],
    ["o chalé está livre?", "O chalé está reservado nesta semana."],
    ["o chalé está livre?", "O chalé está reservado na próxima semana."],
    ["o chalé está livre?", "O chalé está reservado mês que vem."],
    ["o chalé está livre?", "O chalé está reservado depois de amanhã."],
    ["o chalé está livre?", "Separei o Chalé Azul para o feriado."],
    // "reservado para" alguém ou alguma coisa
    ["o chalé está livre?", "O chalé está reservado para você."],
    ["o chalé está livre?", "O chalé está reservado para o senhor."],
    ["o chalé está livre?", "Para a senhora, o chalé está reservado."],
    ["o chalé está livre?", "O chalé está reservado pra sua família."],
    ["o chalé está livre?", "O chalé está reservado para as férias."],
    ["o chalé está livre?", "O chalé está reservado em nome de Ana."],
    // fechamento de ato na mensagem
    ["gostei da kitnet", "Pronto! A Kitnet está reservada."],
    ["gostei da kitnet", "Prontinho, a Kitnet está reservada."],
    ["gostei da kitnet", "Feito! A Kitnet está reservada."],
    ["gostei da kitnet", "Certinho! A Kitnet está reservada."],
    ["gostei da kitnet", "Perfeito! A Kitnet está reservada."],
    ["gostei da kitnet", "Ok, a Kitnet está reservada."],
    ["gostei da kitnet", "Tudo certo! A Kitnet está reservada."],
    ["gostei da kitnet", "Anotado! {{p1.item}} está reservado."],
    ["gostei da kitnet", "A Kitnet está reservada. Combinado!"],
    ["gostei da kitnet", "Fechado! A Kitnet está reservada."],
    ["gostei da kitnet", "✅ A Kitnet está reservada"],
    // o cliente pediu para reservar ou separar
    ["quero reservar a Kitnet", "Pronto! A Kitnet está reservada."],
    ["quero reservar a Kitnet", "A Kitnet está reservada."],
    ["quero reservar a Kitnet", "{{p1.item}} está reservado."],
    ["segura a kitnet pra mim?", "A Kitnet está reservada."],
    ["pode guardar a kitnet?", "A Kitnet está reservada."],
    ["dá para garantir a kitnet?", "A Kitnet está reservada."],
    ["separa a kitnet pra mim", "Separei a Kitnet para você."],
    ["separa a kitnet pra mim", "Separei {{p1.item}} para você."],
    ["quero reservar a Kitnet", "Tudo certo! {{p1.item}}"],
  ])("%s → %s", (customer, text) => {
    expect(blocked(text, buildState({}))).toBe(true);
    expect(blocked(text, asked(customer))).toBe(true);
  });

  test("buildClaimState leva o pedido do cliente só com o contexto do catálogo", () => {
    const base = { now: buildState({}).now, tz: buildState({}).tz, upcoming: [], offers: [], turn: { booked: [], offered: [], named: [] }, serviceNames: [], guardNames: [], knowledgeTimes: [], handoff: false };
    const text = "A Kitnet está reservada.";
    const hold = buildClaimState({ ...base, catalog: CATALOG, customerText: "Quero RESERVAR a Kitnet" });
    expect(hold.customerAsksHold).toBe(true);
    expect(blocked(text, hold)).toBe(true);
    const question = buildClaimState({ ...base, catalog: CATALOG, customerText: "a kitnet está disponível?" });
    expect(question).not.toHaveProperty("customerAsksHold");
    expect(blocked(text, question)).toBe(false);
    expect(buildClaimState({ ...base, customerText: "quero reservar a Kitnet" })).not.toHaveProperty("customerAsksHold");
  });
});

test("perguntar a situação não é pedir reserva; 'deixa reservado' é", () => {
  for (const q of ["a Kitnet está reservada?", "esse já foi reservado?"]) expect(asksToHold(q), q).toBe(false);
  for (const q of ["quero reservar a Kitnet", "reserva pra mim", "deixa reservado pra mim", "pode separar dois?"]) expect(asksToHold(q), q).toBe(true);
  expect(detectUnbackedBookingClaim("A Kitnet está reservada no momento.", asked("a Kitnet está reservada?"))).toBeNull();
});

describe("promessa de horário: barra com e sem o catálogo", () => {
  const cases: [string, StateSpec?][] = [
    // dia ou hora na mensagem
    ["A Kitnet está reservada para você quinta às 10h."],
    ["A Kitnet está reservada. Quinta às 10h."],
    ["Sua visita à Kitnet está reservada para amanhã."],
    ["Separei quinta às 10h para você ver {{p1.item}}."],
    ["Separei estas opções: terça às 10h está garantido.", OFFERED],
    ["Avaliação nutricional reservada para terça às 10h!", OFFERED],
    ["Tudo certo! {{p1.item}} terça às 10h.", OFFERED],
    // sem dia nem hora
    ["Tá reservado!"],
    ["Já está reservado para você!"],
    ["Reservei a Kitnet para você."],
    ["Já deixei a Kitnet reservada."],
    ["Para você, a Kitnet está reservada."],
    ["A visita à Kitnet está reservada."],
    ["O horário para ver {{p1.item}} está reservado."],
    ["A avaliação nutricional está reservada."],
    ["Sua avaliação nutricional está reservada."],
    ["A sala está reservada."],
    ["Separei um horário para você ver {{p1.item}}."],
    ["Separei as melhores opções de horário para você."],
    ["Separei a Consulta inicial para você."],
    ["A Kitnet está reservada! Te esperamos."],
    ["Vou te mostrar {{p1.item}}: já está marcado."],
    ["Sua sessão está garantida. {{p1.item}} está reservado."],
    ["Agendei {{p1.item}} para você."],
    ["Marquei a avaliação nutricional!"],
    ["Marcado! {{p1.item}}"],
    ["Seu horário está confirmado. Separei estas opções: {{p1.item}}"],
    ["Avaliação nutricional confirmada!"],
    ["Prontinho! Sua avaliação nutricional."],
    ["Prontinho! Te esperamos na avaliação nutricional."],
    ["Certinho! Sua consulta com {{p1.item}}."],
    ["Tudo certo!"],
    ["Tudo certo com a sua consulta! {{p1.item}}"],
    ["Tudo certo! Te esperamos para ver {{p1.item}}."],
    // com horário em jogo na conversa, o fechamento solto pode ser dele
    ["Tudo certo! Temos {{p1.item}}", OFFERED],
    ["Tudo certo! Temos {{p1.item}}", PENDING],
    ["Certinho! A avaliação nutricional é {{p1.item}}.", OFFERED],
    ["A opção está reservada.", OFFERED],
    ["Separei as opções.", OFFERED],
  ];
  test.each(cases)("%s", (text, spec = {}) => {
    expect(blocked(text, buildState(spec))).toBe(true);
    expect(blocked(text, on(spec))).toBe(true);
  });

  test("nome de item igual ao do serviço ou do recurso nunca é sujeito de 'reservado'; pelo marcador, é", () => {
    const st = (): ClaimState => ({ ...on({}, { itemNames: ["Limpeza de pele", "Estúdio Azul"], itemLabels: [] }), serviceNames: ["Limpeza de pele"], resourceNames: ["Estúdio Azul"] });
    expect(blocked("A limpeza de pele está reservada.", st())).toBe(true);
    expect(blocked("O Estúdio Azul está reservado.", st())).toBe(true);
    expect(blocked("{{p1.item}} está reservado.", st())).toBe(false);
  });

  test("catálogo ligado sem item visto: a frase genérica passa, o nome desconhecido não", () => {
    const empty = on({}, { itemNames: [], itemLabels: [] });
    expect(blocked("Separei estas opções para você:", empty)).toBe(false);
    expect(blocked("A Kitnet está reservada", empty)).toBe(true);
  });
});

test("o corpus inteiro da agenda tem o mesmo veredito com o catálogo ligado", () => {
  const items = flagOffItems();
  expect(items.length).toBeGreaterThan(400);
  const changed = items
    .filter((x) => JSON.stringify(detectUnbackedBookingClaim(x.text, x.state)) !== JSON.stringify(detectUnbackedBookingClaim(x.text, { ...x.state, catalog: CATALOG })))
    .map((x) => `${x.id}: ${x.text}`);
  expect(changed).toEqual([]);
});
