import { describe, expect, test } from "vitest";
import { INJECTED_PARAM_NAMES } from "./agentTools";
import {
  AI_CHANGES_PER_CONTACT_PER_DAY,
  bookedResult,
  buildSchedPromptBlock,
  cancelledResult,
  CANCEL_PROMPT_REPLY_HINT,
  cancelPromptText,
  cancelQuestionResult,
  changeAbilityOf,
  changeBlockedResult,
  changeHandoffReason,
  type ChangeFacts,
  type ChangePolicy,
  parseConfirmCancelArgs,
  parseFindRescheduleArgs,
  parseRefArg,
  rescheduledResult,
  whichAppointmentResult,
  FIND_TOOL,
  BOOK_TOOL,
  formatOfferLine,
  formatSlotText,
  matchService,
  parseBookArgs,
  parseFindArgs,
  SCHED_ATTENDANT_TOOLS,
  upcomingForEnvelope,
} from "./schedAttendantTools";

const TZ = "America/Sao_Paulo";
const NOW = new Date("2026-11-21T12:00:00Z").getTime(); // sábado
const at = (iso: string) => new Date(iso).getTime();

describe("specs das tools", () => {
  test("nomes em inglês camelCase, sem 'Agenda', nenhum parâmetro de escopo nem id", () => {
    expect(SCHED_ATTENDANT_TOOLS.map((t) => t.name)).toEqual([FIND_TOOL, BOOK_TOOL, "findRescheduleTimes", "rescheduleToOfferedTime", "requestCancel", "askPresenceConfirmation", "confirmCancel"]);
    for (const tool of SCHED_ATTENDANT_TOOLS) {
      expect(tool.name).toMatch(/^[a-z][A-Za-z]+$/);
      expect(tool.name).not.toMatch(/agenda/i);
      expect(tool.audience).toBe("attendant");
      const props = Object.keys((tool.parameters as { properties: Record<string, unknown> }).properties);
      for (const injected of INJECTED_PARAM_NAMES) expect(props).not.toContain(injected);
      expect(tool.resultFields).toEqual(["status", "resultado", "error", "proximo_passo", "ha_mais"]);
    }
  });

  test("bookOfferedTime só aceita o código da oferta: nunca data nem hora", () => {
    const book = SCHED_ATTENDANT_TOOLS.find((t) => t.name === BOOK_TOOL)!;
    expect(Object.keys((book.parameters as { properties: object }).properties)).toEqual(["offer"]);
    expect((book.parameters as { additionalProperties: boolean }).additionalProperties).toBe(false);
    expect(book.effect).toBe("write");
    expect(SCHED_ATTENDANT_TOOLS.find((t) => t.name === FIND_TOOL)!.effect).toBe("read");
  });

  test("a lista de ids proibidos como parâmetro inclui os da agenda", () => {
    for (const name of ["appointmentId", "serviceId", "resourceId", "offerId"]) expect(INJECTED_PARAM_NAMES).toContain(name);
  });
});

describe("parseFindArgs", () => {
  test("válido, com padrões", () => {
    expect(parseFindArgs('{"service":" Consulta ","dateRef":"amanha"}')).toEqual({
      ok: true,
      args: { service: "Consulta", dateRef: "amanha", period: undefined, people: 1, peopleOmitted: true },
    });
    expect(parseFindArgs('{"service":"Consulta","dateRef":"2026-11-26","period":"tarde","people":3}')).toMatchObject({
      ok: true,
      args: { period: "tarde", people: 3 },
    });
  });
  test.each([
    ["", "servico_desconhecido"], // sem argumentos = objeto vazio
    ["[]", "argumentos_invalidos"],
    ["não é json", "argumentos_invalidos"],
    ['{"dateRef":"hoje"}', "servico_desconhecido"],
    ['{"service":"x","dateRef":""}', "data_invalida"],
    [`{"service":"x","dateRef":"${"9".repeat(21)}"}`, "data_invalida"],
    [`{"service":"${"a".repeat(81)}","dateRef":"hoje"}`, "servico_desconhecido"],
    ['{"service":"x","dateRef":"hoje","period":"cedo"}', "periodo_invalido"],
    ['{"service":"x","dateRef":"hoje","people":1.5}', "pessoas_invalido"],
    ['{"service":"x","dateRef":"hoje","people":5}', "pessoas_invalido"],
    ['{"service":"x","dateRef":"hoje","people":-1}', "pessoas_invalido"],
  ])("%s → %s", (json, code) => {
    const r = parseFindArgs(json);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe(code);
      expect(r.proximo_passo.length).toBeGreaterThan(10);
    }
  });
});

describe("parseBookArgs", () => {
  test.each([["h1", "h1"], [" H12 ", "h12"]])("aceita %s", (raw, code) => {
    expect(parseBookArgs(JSON.stringify({ offer: raw }))).toEqual({ ok: true, offer: code });
  });
  test.each(["h0", "h", "x1", "h01", "h12345", "2026-06-15T10:00", "h1; delete", "10:00"])("recusa %s", (raw) => {
    const r = parseBookArgs(JSON.stringify({ offer: raw }));
    expect(r.ok).toBe(false);
  });
  test("ignora campos extras (data/hora livre nunca chega à reserva)", () => {
    const r = parseBookArgs('{"offer":"h2","startTime":123,"date":"2026-11-26","time":"10:00"}');
    expect(r).toEqual({ ok: true, offer: "h2" });
  });
  test("sem oferta, recusa", () => {
    expect(parseBookArgs("{}").ok).toBe(false);
    expect(parseBookArgs("").ok).toBe(false);
  });
});

describe("matchService", () => {
  const list = [
    { id: "1", name: "Consulta", durationMin: 60 },
    { id: "2", name: "Sessão de massagem", durationMin: 45 },
  ];
  test("nome exato, sem acento nem caixa", () => {
    expect(matchService(list, "sessao de MASSAGEM")?.id).toBe("2");
    expect(matchService(list, "consulta")?.id).toBe("1");
  });
  test("aceita o nome copiado da lista do contexto, com a duração entre parênteses", () => {
    expect(matchService(list, "Consulta (1 h)")?.id).toBe("1");
    expect(matchService(list, "Sessão de massagem (45 min)")?.id).toBe("2");
    expect(matchService(list, "Massagem (45 min)")).toBeNull();
    expect(matchService(list, "(1 h)")).toBeNull();
    // cadastro que já tem parênteses no nome: o exato vence
    expect(matchService([...list, { id: "3", name: "Consulta (retorno)", durationMin: 30 }], "Consulta (retorno)")?.id).toBe("3");
  });
  test("parêntese só é ignorado quando é duração (com ou sem o preço da lista): 'Massagem (casal)' não vira 'Massagem'", () => {
    const both = [{ id: "a", name: "Massagem", durationMin: 60 }, { id: "b", name: "Massagem de casal", durationMin: 60 }];
    for (const x of ["Massagem (casal)", "Massagem (retorno)", "Massagem (1 h, casal)", "Massagem (4 mãos)"]) expect(matchService(both, x), x).toBeNull();
    for (const x of ["Massagem (1 h)", "Massagem (1 h 30 min)", "Massagem (1h30)", "Massagem (90 min)", "Massagem (1 h, R$ 150,00)"]) expect(matchService(both, x)?.id, x).toBe("a");
    expect(matchService(both, "Massagem de casal (1 h)")?.id).toBe("b");
  });
  test("nome parcial só vale com a lista cortada (> 15 serviços)", () => {
    expect(matchService(list, "massagem")).toBeNull();
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, name: `Serviço ${i}X`, durationMin: 30 }));
    many.push({ id: "m", name: "Massagem relaxante", durationMin: 50 });
    expect(matchService(many, "relaxante")?.id).toBe("m");
    expect(matchService(many, "serviço")).toBeNull(); // ambíguo
  });
  test("vazio e nome duplicado não casam", () => {
    expect(matchService(list, "  ")).toBeNull();
    expect(matchService([...list, { id: "3", name: "consulta", durationMin: 30 }], "Consulta")).toBeNull();
  });
});

describe("textos em PT-BR", () => {
  test("linha da oferta: código, dia da semana, data e hora local por extenso", () => {
    // 26/11/2026 é quinta-feira; 13:00Z = 10:00 em São Paulo
    expect(formatOfferLine("h1", at("2026-11-26T13:00:00Z"), NOW, TZ)).toBe("h1 — quinta-feira, 26/11, às 10:00");
    expect(formatSlotText(at("2026-11-26T17:30:00Z"), NOW, TZ)).toBe("quinta-feira, 26/11, às 14:30");
  });
  test("ano só quando difere do atual", () => {
    expect(formatSlotText(at("2027-01-05T13:00:00Z"), NOW, TZ)).toBe("terça-feira, 05/01/2027, às 10:00");
  });
  test("hora no fuso da org, não no do servidor (virada de dia)", () => {
    // 02:00Z de sexta 27 = 23:00 de quinta 26 em São Paulo
    expect(formatSlotText(at("2026-11-27T02:00:00Z"), NOW, TZ)).toBe("quinta-feira, 26/11, às 23:00");
  });
  test("resultado da reserva: pending nunca diz 'marcado'; scheduled diz", () => {
    const pending = bookedResult("pending", "quinta-feira, 26/11, às 10:00", false);
    expect(pending.status).toBe("reservado_aguardando_equipe");
    expect(pending.resultado).toContain("aguardando confirmação da equipe");
    expect(pending.resultado).not.toMatch(/\bMarcado\b/);
    expect(pending.resultado).toBe("Pedido registrado para quinta-feira, 26/11, às 10:00, aguardando confirmação da equipe.");
    const done = bookedResult("scheduled", "quinta-feira, 26/11, às 10:00", false);
    expect(done.status).toBe("marcado");
    expect(done.resultado).toBe("Marcado para quinta-feira, 26/11, às 10:00.");
    expect(done.proximo_passo).toContain(done.resultado!);
    expect(pending.proximo_passo).toContain(pending.resultado!);
  });
});

describe("bloco do prompt", () => {
  const services = [{ name: "Consulta", durationMin: 60, priceLabel: "R$ 150,00" }, { name: "Sessão", durationMin: 45 }];
  test("lista nome, duração e só o preço cadastrado", () => {
    const block = buildSchedPromptBlock({ services, moreServices: false, tools: { find: true, book: true }, book: "propose" });
    expect(block).toContain("- Consulta (1 h, R$ 150,00)");
    expect(block).toContain("- Sessão (45 min)");
    expect(block).not.toMatch(/Sessão \(45 min,/);
    expect(block).toContain("no máximo 3");
    expect(block).toContain("NUNCA mostre o código");
    expect(block).toContain("requestHandoff");
  });
  test("política propose manda dizer 'aguardando a equipe'; auto condiciona ao status", () => {
    const propose = buildSchedPromptBlock({ services, moreServices: false, tools: { find: true, book: true }, book: "propose" });
    expect(propose).toContain("a equipe aprova cada horário");
    const auto = buildSchedPromptBlock({ services, moreServices: false, tools: { find: true, book: true }, book: "auto" });
    expect(auto).toContain('só diga "marcado" quando o status for "marcado"');
  });
  test("sem a tool de reserva o bloco não fala de reservar", () => {
    const block = buildSchedPromptBlock({ services, moreServices: false, tools: { find: true, book: false }, book: "propose" });
    expect(block).not.toContain("bookOfferedTime");
  });
  test("muitos serviços: avisa que há outros", () => {
    expect(buildSchedPromptBlock({ services, moreServices: true, tools: { find: true, book: true }, book: "propose" })).toContain("Há outros serviços");
  });
  test("próximos horários do contato vão com referência curta, sem id", () => {
    const rows = upcomingForEnvelope([{ ref: "a1", label: "quinta-feira, 26/11, às 10:00", startTime: 1, serviceName: "Consulta", status: "pending_approval" }]);
    expect(rows).toEqual([{ ref: "a1", horario: "quinta-feira, 26/11, às 10:00", servico: "Consulta", situacao: "aguardando confirmação da equipe", o_que_dizer: expect.stringMatching(/não diga que está marcado/) }]);
  });
  test("decisões recentes vão com situação fechada e o que dizer, sem motivo nem quem decidiu", () => {
    const rows = upcomingForEnvelope(
      [{ ref: "a1", label: "quinta, 26/11, às 10:00", startTime: 1, serviceName: "Consulta", status: "scheduled" }],
      [
        { ref: "d1", label: "quarta, 25/11, às 14:00", startTime: 2, serviceName: "Consulta", kind: "declined" },
        { ref: "d2", label: "terça, 24/11, às 10:00", startTime: 3, serviceName: "Consulta", kind: "expired" },
        { ref: "d3", label: "sexta, 27/11, às 9:00", startTime: 4, serviceName: "Consulta", kind: "cancelled" },
      ]
    );
    expect(rows.map((r) => r.situacao)).toEqual(["marcado", "recusado pela equipe", "venceu sem resposta da equipe", "cancelado"]);
    expect(rows[0].o_que_dizer).toBe("pode confirmar ao cliente: está marcado para quinta, 26/11, às 10:00");
    expect(rows[1].o_que_dizer).toMatch(/peça desculpas.*ofereça consultar outros horários/);
    expect(rows[2].o_que_dizer).toMatch(/venceu sem resposta.*consultar os horários de novo/);
    expect(rows[3].o_que_dizer).toMatch(/não está mais marcado/);
    expect(JSON.stringify(rows)).not.toMatch(/motivo|decidiu|aprovado por|staff/);
  });
  test("o prompt manda seguir a situação de horarios_do_cliente e não proíbe mais 'marcado' depois da decisão", () => {
    const block = buildSchedPromptBlock({ services, moreServices: false, tools: { find: true, book: true }, book: "propose" });
    expect(block).toContain("horarios_do_cliente (quando houver) cada horário traz a situação REAL");
    expect(block).toContain("Logo depois de bookOfferedTime NUNCA diga");
    expect(block).not.toMatch(/responda com a frase do resultado[^.]*\. NUNCA diga "confirmado"/);
  });
});

// ── D2: hora pedida, profissional pedido, contagem, prompt ──
import { findSlotsResult, matchResource, noSlotsResult, parseTimeArg, shortProfessionalName } from "./schedAttendantTools";

describe("D2 — hora e profissional nos argumentos", () => {
  test.each([
    ["14:00", 840], ["14h", 840], ["14h30", 870], ["9", 540], ["9:30", 570], ["às 14h", 840], ["08h", 480], ["0:00", 0], ["23:59", 1439],
  ])("hora %s → %i minutos", (raw, min) => {
    expect(parseTimeArg(raw)).toBe(min);
  });
  test.each(["", "24:00", "14:60", "tarde", "14 horas e meia", "1430", "-1", "14:5"])("hora inválida %j", (raw) => {
    expect(parseTimeArg(raw)).toBeNull();
  });
  test("parseFindArgs: time e professional entram; vazio é omitido; lixo vira erro acionável", () => {
    expect(parseFindArgs('{"service":"Corte","dateRef":"amanha","time":"14h","professional":" o Léo "}')).toMatchObject({ ok: true, args: { timeMin: 840, professional: "o Léo" } });
    expect(parseFindArgs('{"service":"Corte","dateRef":"amanha","time":"","professional":""}')).toMatchObject({ ok: true, args: { timeMin: undefined, professional: undefined } });
    expect(parseFindArgs('{"service":"Corte","dateRef":"amanha","time":"tarde"}')).toMatchObject({ ok: false, error: "hora_invalida" });
    expect(parseFindArgs('{"service":"Corte","dateRef":"amanha","time":1400}')).toMatchObject({ ok: false, error: "hora_invalida" });
    expect(parseFindArgs('{"service":"Corte","dateRef":"amanha","professional":42}')).toMatchObject({ ok: false, error: "profissional_invalido" });
  });
  test("a spec da busca expõe time e professional (nunca id) e a reserva continua só com o código", () => {
    const find = SCHED_ATTENDANT_TOOLS.find((x) => x.name === FIND_TOOL)!;
    const props = Object.keys((find.parameters as { properties: Record<string, unknown> }).properties);
    expect(props).toEqual(["service", "dateRef", "period", "people", "time", "professional"]);
    const book = SCHED_ATTENDANT_TOOLS.find((x) => x.name === BOOK_TOOL)!;
    expect(Object.keys((book.parameters as { properties: Record<string, unknown> }).properties)).toEqual(["offer"]);
  });
});

describe("D2 — matchResource (o servidor resolve o nome para um recurso)", () => {
  const rs = [
    { id: "r1", name: "Dra. Helena" },
    { id: "r2", name: "Léo Silva" },
    { id: "r3", name: "Léo Souza" },
    { id: "r4", name: "Tato" },
    { id: "r5", name: "Sala Rosa" },
  ];
  test.each([
    ["Tato", "r4"], ["o tato", "r4"], ["com o TATO", "r4"], ["Helena", "r1"], ["dra helena", "r1"], ["doutora Helena", "r1"],
    ["Léo Silva", "r2"], ["leo souza", "r3"], ["Souza", "r3"], ["sala rosa", "r5"], ["barbeiro Tato", "r4"],
  ])("%s → %s", (input, id) => {
    expect(matchResource(rs, input)).toEqual({ kind: "found", resource: expect.objectContaining({ id }) });
  });
  test("ambíguo, desconhecido e vazio: sem filtro", () => {
    expect(matchResource(rs, "Léo")).toEqual({ kind: "ambiguous" });
    expect(matchResource(rs, "Zeca")).toEqual({ kind: "none" });
    expect(matchResource(rs, "o")).toEqual({ kind: "none" });
    expect(matchResource(rs, "")).toEqual({ kind: "none" });
    expect(matchResource([], "Tato")).toEqual({ kind: "none" });
  });
  test("nome parcial de palavra não casa ('Hel' não é 'Helena')", () => {
    expect(matchResource(rs, "Hel")).toEqual({ kind: "none" });
  });
});

describe("D2 — textos da busca", () => {
  const base = { echo: "seg, 15/06/2026", period: undefined, people: 1, lines: ["h1 — a", "h2 — b", "h3 — c"], hasMore: true };
  test("contagem em FAIXAS (não expõe a ocupação) e 'todos' sem número", () => {
    expect(findSlotsResult({ ...base, total: 5 }).resultado).toContain("Há alguns outros horários livres neste pedido além destes");
    expect(findSlotsResult({ ...base, total: 11 }).resultado).toContain("Há vários outros horários livres");
    expect(findSlotsResult({ ...base, total: 40 }).resultado).toContain("Há muitos outros horários livres");
    expect(findSlotsResult({ ...base, hasMore: false, total: 3 }).resultado).toContain("Estes são TODOS os horários livres neste pedido;");
    for (const t of [5, 11, 40, 3]) expect(findSlotsResult({ ...base, total: t }).resultado).not.toMatch(new RegExp(`\\b${t} horários`));
  });
  test("busca por turno avisa o que NÃO olhou (18h não é 'à tarde'); sem turno, ou com a hora pedida livre, não avisa", () => {
    const tarde = { ...base, period: "tarde" as const, hasMore: false, total: 3 };
    expect(findSlotsResult(tarde).resultado).toContain("18h e depois (fim do dia) NÃO foi consultado");
    expect(findSlotsResult({ ...tarde, wanted: { timeMin: 1140, available: false } }).resultado).toContain("consulte de novo SEM period");
    expect(noSlotsResult({ echo: "x", period: "manha", people: 1 }).resultado).toContain("de 12h em diante NÃO foi consultado");
    expect(findSlotsResult({ ...tarde, wanted: { timeMin: 840, available: true } }).resultado).not.toContain("NÃO foi consultado");
    for (const period of [undefined, "qualquer"] as const) expect(findSlotsResult({ ...tarde, period }).resultado).not.toContain("NÃO foi consultado");
  });
  test("sem vaga no dia INTEIRO já consultado: não manda consultar de novo sem o turno", () => {
    const r = noSlotsResult({ echo: "x", period: "noite", people: 1, wholeDaySeen: true }).resultado;
    expect(r).not.toMatch(/NÃO foi consultado|SEM period/);
    expect(r).toContain("Não há horário livre nesse pedido.");
  });
  test("hora pedida: disponível × indisponível", () => {
    expect(findSlotsResult({ ...base, total: 5, wanted: { timeMin: 840, available: true } }).resultado).toContain("Horário pedido (14:00) DISPONÍVEL: é o primeiro da lista");
    const no = findSlotsResult({ ...base, total: 5, wanted: { timeMin: 840, available: false } }).resultado!;
    expect(no).toContain("Horário pedido (14:00) INDISPONÍVEL neste pedido");
    expect(no).toContain("alternativas mais próximas");
    expect(noSlotsResult({ echo: "x", period: undefined, people: 1, wanted: { timeMin: 870 } }).resultado).toContain("Horário pedido (14:30) INDISPONÍVEL");
  });
  test("profissional: achou = 'SÃO com X'; todos os motivos de não achar dão a MESMA resposta (não revela quem trabalha nem a ocupação)", () => {
    const r = (professional: Parameters<typeof findSlotsResult>[0]["professional"]) => findSlotsResult({ ...base, total: 3, professional }).resultado!;
    expect(r({ kind: "filtered", name: "Léo" })).toContain("SÃO com Léo");
    const same = r({ kind: "not_found" });
    expect(same).toContain("Não consegui esse profissional nesse período");
    for (const n of [{ kind: "ambiguous" }, { kind: "not_available", name: "Léo" }, { kind: "not_for_service", name: "Léo" }] as const) expect(r(n)).toBe(same);
    expect(same).not.toContain("Léo");
    expect(r({ kind: "ignored_group" })).toContain("grupo não escolhe profissional");
  });
  test("linha da oferta só ganha '(com Nome)' quando o servidor nomeou", () => {
    expect(formatOfferLine("h1", at("2026-11-26T13:00:00Z"), NOW, TZ)).toBe("h1 — quinta-feira, 26/11, às 10:00");
    expect(formatOfferLine("h1", at("2026-11-26T13:00:00Z"), NOW, TZ, "Léo")).toBe("h1 — quinta-feira, 26/11, às 10:00 (com Léo)");
  });
  test("reserva de grupo e de profissional dizem isso na frase (e nunca 'marcado' com pedido pendente)", () => {
    const g = bookedResult("pending", "terça-feira, 24/11, às 10:00", false, { people: 2 });
    expect(g.resultado).toContain("para 2 pessoas, aguardando confirmação da equipe");
    expect(bookedResult("pending", "x", false, { professional: "Léo" }).resultado).toContain("com Léo, aguardando");
    expect(g.proximo_passo).toContain('NUNCA diga "confirmado"');
  });
});

describe("D2 — o prompt traz as regras medidas", () => {
  const block = buildSchedPromptBlock({ services: [{ name: "Corte", durationMin: 30 }], moreServices: false, tools: { find: true, book: true }, book: "propose" });
  test("profissional: não atribuir horário a quem a oferta não trouxe; passar professional; dizer quando não pôde atender", () => {
    expect(block).toContain("NUNCA atribua um horário a um profissional");
    expect(block).toContain("professional");
    expect(block).toContain("ofereça só as alternativas que vieram");
  });
  test("hora pedida, grupo, remarcar e códigos", () => {
    expect(block).toContain("Hora pedida");
    expect(block).toContain("Nunca diga que um horário não existe sem ter consultado com time");
    expect(block).toContain("Grupo: para 2 a 4 pessoas");
    expect(block).toContain("REMARCAR ou CANCELAR");
    expect(block).toContain("NÃO ofereça horários novos");
    expect(block).toContain("nunca escreva códigos de oferta (h1)");
  });
});

describe("2ª revisão — nome de exibição quando o cliente só disse o papel", () => {
  test("o fallback pelo cadastro nunca devolve só o título ('Dra.')", () => {
    expect(shortProfessionalName("a doutora")).toBe("");
    expect(shortProfessionalName("Dra. Helena Souza").split(/\s+/)[0]).toBe("Helena");
    expect(shortProfessionalName("Dr. Marcos Silva")).toBe("Marcos Silva");
  });
});

describe("D2 — nome de exibição curto (o que o cliente disse)", () => {
  test.each([["o Léo", "Léo"], ["com a Dra. Helena", "Helena"], ["  barbeiro Tato ", "Tato"], ["Terapeuta Carla", "Carla"]])("%j → %s", (i, o) => {
    expect(shortProfessionalName(i)).toBe(o);
  });
});

// ---------------------------------------------------------------------------
// B3: remarcar e cancelar (regra única, argumentos, envelope, prompt, frases)
// ---------------------------------------------------------------------------

describe("B3: o que a IA pode fazer com um horário (changeAbilityOf)", () => {
  const HOUR = 3_600_000;
  const facts = (x: Partial<ChangeFacts> = {}): ChangeFacts => ({
    status: "scheduled",
    startTime: NOW + 72 * HOUR,
    proposal: false,
    hasPendingChange: false,
    party: false,
    conflict: false,
    serviceBlocked: false,
    clientCanCancel: true,
    clientCanReschedule: true,
    rescheduleNoticeMin: 0,
    ...x,
  });
  const policy = (x: Partial<ChangePolicy> = {}): ChangePolicy => ({ reschedule: "propose", cancel: true, withdraw: true, cancelMinNoticeHours: 24, ...x });

  test("marcado, longe, política ligada: remarcar e cancelar", () => {
    expect(changeAbilityOf(facts(), policy(), NOW)).toEqual({ reschedule: { ok: true }, cancel: { ok: true, kind: "cancel" } });
  });
  test("dentro da antecedência mínima: cancelar é com a equipe (prazo); 0 = sem mínimo", () => {
    const near = facts({ startTime: NOW + 5 * HOUR });
    expect(changeAbilityOf(near, policy(), NOW).cancel).toEqual({ ok: false, why: "prazo", noticeHours: 24 });
    expect(changeAbilityOf(near, policy({ cancelMinNoticeHours: 0 }), NOW).cancel).toEqual({ ok: true, kind: "cancel" });
  });
  test("pedido pendente: remarcar não (desistir e marcar outro); desistir sim, mesmo com `ai.cancel` em repasse", () => {
    const pend = changeAbilityOf(facts({ status: "pending_approval" }), policy({ cancel: false }), NOW);
    expect(pend.reschedule).toEqual({ ok: false, why: "pedido_pendente" });
    expect(pend.cancel).toEqual({ ok: true, kind: "withdraw" });
    // desistir não depende do prazo de cancelamento (não há compromisso firme)
    expect(changeAbilityOf(facts({ status: "pending_approval", startTime: NOW + HOUR }), policy(), NOW).cancel).toEqual({ ok: true, kind: "withdraw" });
    // sem `ai.book` (withdraw false): repasse
    expect(changeAbilityOf(facts({ status: "pending_approval" }), policy({ withdraw: false }), NOW).cancel).toEqual({ ok: false, why: "politica" });
  });
  test("pedido de troca: o original não remarca de novo (troca pendente); o pedido pode ser desistido", () => {
    expect(changeAbilityOf(facts({ hasPendingChange: true }), policy(), NOW).reschedule).toEqual({ ok: false, why: "troca_pendente" });
    const prop = changeAbilityOf(facts({ status: "pending_approval", proposal: true }), policy(), NOW);
    expect(prop.reschedule).toEqual({ ok: false, why: "troca_pendente" });
    expect(prop.cancel).toEqual({ ok: true, kind: "withdraw" });
  });
  test("grupo, conflito, serviço que não permite, já começou e política desligada", () => {
    expect(changeAbilityOf(facts({ party: true }), policy(), NOW)).toEqual({ reschedule: { ok: false, why: "grupo" }, cancel: { ok: false, why: "grupo" } });
    // grupo PENDENTE: desistir vale (a porta cancela os irmãos pendentes junto)
    expect(changeAbilityOf(facts({ party: true, status: "pending_approval" }), policy(), NOW).cancel).toEqual({ ok: true, kind: "withdraw" });
    expect(changeAbilityOf(facts({ conflict: true }), policy(), NOW).reschedule).toEqual({ ok: false, why: "conflito" });
    expect(changeAbilityOf(facts({ clientCanReschedule: false }), policy(), NOW).reschedule).toEqual({ ok: false, why: "servico" });
    expect(changeAbilityOf(facts({ rescheduleNoticeMin: 6000 }), policy(), NOW).reschedule).toEqual({ ok: false, why: "servico" });
    expect(changeAbilityOf(facts({ clientCanCancel: false }), policy(), NOW).cancel).toEqual({ ok: false, why: "servico" });
    expect(changeAbilityOf(facts({ startTime: NOW - 1 }), policy(), NOW).cancel).toEqual({ ok: false, why: "ja_comecou" });
    expect(changeAbilityOf(facts(), policy({ reschedule: "off", cancel: false }), NOW)).toEqual({ reschedule: { ok: false, why: "politica" }, cancel: { ok: false, why: "politica" } });
  });
});

describe("B3: argumentos (a IA nunca manda id)", () => {
  test("ref curta a1…; ausente = implícita; id ou texto livre recusados", () => {
    expect(parseRefArg(undefined)).toEqual({ ok: true, ref: undefined });
    expect(parseRefArg("A2")).toEqual({ ok: true, ref: "a2" });
    expect(parseRefArg("k57abc123").ok).toBe(false);
    expect(parseRefArg("o horário da Maria").ok).toBe(false);
  });
  test("busca de remarcação: as regras de data/hora da busca normal; serviço nunca vem do modelo", () => {
    expect(parseFindRescheduleArgs(JSON.stringify({ appointment: "a1", dateRef: "amanha", time: "14h" }))).toEqual({ ok: true, args: { ref: "a1", dateRef: "amanha", period: undefined, timeMin: 14 * 60 } });
    expect(parseFindRescheduleArgs(JSON.stringify({ appointment: "a1" })).ok).toBe(false);
  });
  test("confirmação só com o código c…", () => {
    expect(parseConfirmCancelArgs(JSON.stringify({ code: "c3" }))).toEqual({ ok: true, code: "c3" });
    expect(parseConfirmCancelArgs(JSON.stringify({ code: "h3" })).ok).toBe(false);
    expect(parseConfirmCancelArgs(JSON.stringify({ appointmentId: "x" })).ok).toBe(false);
  });
});

describe("B3: envelope e prompt", () => {
  const base = { ref: "a1", label: "terça-feira, 24/11, às 10:00", startTime: at("2026-11-24T13:00:00Z"), serviceName: "Consulta" };
  test("sem `change` (tools desligadas) o envelope é o de antes; com ele, pode_remarcar/pode_cancelar escritos pelo servidor", () => {
    const off = upcomingForEnvelope([{ ...base, status: "scheduled" }]);
    expect(Object.keys(off[0])).toEqual(["ref", "horario", "servico", "situacao", "o_que_dizer"]);
    const on = upcomingForEnvelope([{ ...base, status: "scheduled", change: { reschedule: { ok: true }, cancel: { ok: false, why: "prazo", noticeHours: 24 } } }]);
    expect(on[0].pode_remarcar).toBe("sim");
    expect(on[0].pode_cancelar).toMatch(/^não: .*requestHandoff.*não fale de multa/);
  });
  test("pedido de troca: situação e o_que_dizer dizem que o original continua valendo", () => {
    const [prop, orig] = upcomingForEnvelope([
      { ...base, ref: "a2", label: "quinta-feira, 26/11, às 15:00", status: "pending_approval", rescheduleOf: "terça-feira, 24/11, às 10:00" },
      { ...base, status: "scheduled", pendingChangeTo: "quinta-feira, 26/11, às 15:00" },
    ]);
    expect(prop.situacao).toBe("pedido de troca aguardando a equipe");
    expect(prop.o_que_dizer).toMatch(/não diga que foi remarcado.*terça-feira, 24\/11, às 10:00 continua valendo/);
    expect(orig.o_que_dizer).toMatch(/pedido de troca para quinta-feira, 26\/11, às 15:00 aguardando a equipe: este horário continua valendo/);
  });
  test("prompt: sem `change` idêntico ao de antes (repasse); com ele, as instruções de remarcar/cancelar em duas fases", () => {
    const services = [{ name: "Consulta", durationMin: 30 }];
    const off = buildSchedPromptBlock({ services, moreServices: false, tools: { find: true, book: true }, book: "propose" });
    expect(off).toMatch(/REMARCAR ou CANCELAR .*chame requestHandoff/);
    expect(off).not.toMatch(/findRescheduleTimes|requestCancel/);
    const on = buildSchedPromptBlock({ services, moreServices: false, tools: { find: true, book: true, change: { reschedule: "propose", cancel: true, withdraw: true, cancelMinNoticeHours: 24 } }, book: "propose" });
    expect(on).toMatch(/findRescheduleTimes/);
    expect(on).toMatch(/NUNCA diga "remarcado"/);
    expect(on).toMatch(/requestCancel.*confirmCancel/);
    expect(on).toMatch(/horário de outra pessoa é recusado/);
  });
  test("prompt (rodada de acertos, item 5): sem `presenceConfirm` idêntico ao de antes; com ele, uma linha de perguntar de volta à resposta vaga", () => {
    const services = [{ name: "Consulta", durationMin: 30 }];
    const base = { services, moreServices: false, tools: { find: true, book: true }, book: "propose" as const };
    const off = buildSchedPromptBlock(base);
    expect(buildSchedPromptBlock({ ...base, presenceConfirm: false })).toBe(off);
    expect(off).not.toContain("Lembrete com pedido de confirmação");
    const on = buildSchedPromptBlock({ ...base, presenceConfirm: true });
    expect(on).toMatch(/resposta ao lembrete vier vaga.*NÃO chame requestHandoff só por isso.*pergunte de volta/);
    expect(on).toMatch(/NUNCA diga que a presença foi confirmada/);
    // só acrescenta a linha (nada some do prompt de antes)
    for (const line of off.split("\n")) expect(on).toContain(line);
    expect(on.split("\n").length).toBe(off.split("\n").length + 1);
  });
});

describe("B3: frases dos resultados", () => {
  test("troca feita × pedida (o original continua valendo)", () => {
    expect(rescheduledResult("done", "terça", "quinta", false)).toMatchObject({ status: "remarcado", resultado: "Remarcado: seu horário de terça passou para quinta." });
    const p = rescheduledResult("proposed", "terça", "quinta", false);
    expect(p.status).toBe("troca_pedida_aguardando_equipe");
    expect(p.resultado).toBe("Pedi a troca para quinta e a equipe confirma. Por enquanto, seu horário de terça continua valendo.");
    expect(p.proximo_passo).toMatch(/NUNCA diga "remarcado"/);
  });
  test("pergunta de confirmação: frase CANÔNICA do servidor (serviço, dia, hora, instrução de resposta); nada cancelado, código só para a IA", () => {
    const prompt = cancelPromptText({ kind: "cancel", label: "terça às 10:00", serviceName: "Corte" });
    expect(prompt).toBe(`Você confirma o cancelamento do seu horário de terça às 10:00 (Corte)? ${CANCEL_PROMPT_REPLY_HINT}`);
    expect(CANCEL_PROMPT_REPLY_HINT).toBe("Responda SIM para cancelar ou NÃO para manter.");
    const q = cancelQuestionResult({ code: "c1", prompt });
    expect(q.status).toBe("confirmar_com_cliente");
    expect(q.resultado).toMatch(/Nada foi cancelado ainda/);
    expect(q.proximo_passo).toContain(`O sistema envia ao cliente, no lugar da sua resposta desta rodada, a pergunta: "${prompt}"`);
    expect(cancelPromptText({ kind: "withdraw", label: "quinta", serviceName: "Corte", originalLabel: "terça" })).toBe(
      `Você confirma que quer desistir do pedido de troca para quinta (Corte)? Seu horário de terça continua valendo. ${CANCEL_PROMPT_REPLY_HINT}`
    );
    expect(cancelPromptText({ kind: "withdraw", label: "quinta" })).toBe(`Você confirma que quer desistir do pedido de quinta? ${CANCEL_PROMPT_REPLY_HINT}`);
  });
  test("cancelado / desistido e bloqueado (nunca cita multa nem diz que mudou)", () => {
    expect(cancelledResult({ kind: "cancel", label: "terça", duplicate: false }).resultado).toBe("O horário de terça foi cancelado, como você pediu.");
    expect(cancelledResult({ kind: "withdraw", label: "quinta", duplicate: false }).resultado).toBe("Seu pedido de quinta foi retirado, como você pediu.");
    const b = changeBlockedResult("cancelar", "prazo", { handoff: true, noticeHours: 24 });
    expect(b.error).toBe("cancelamento_dentro_do_prazo");
    expect(b.proximo_passo).toMatch(/menos de 24 h/);
    expect(b.proximo_passo).toMatch(/NÃO diga que o horário foi cancelado/);
    expect(changeBlockedResult("remarcar", "grupo", { handoff: false }).proximo_passo).toMatch(/Chame requestHandoff/);
  });
  test("qual horário: lista curta com as refs; sem horário, nunca 'não existe'", () => {
    expect(whichAppointmentResult([], false).error).toBe("sem_horario_ativo");
    expect(whichAppointmentResult([{ ref: "a1", label: "terça", serviceName: "Consulta" }, { ref: "a2", label: "quinta", serviceName: "Consulta" }], false).proximo_passo).toMatch(/a1 — terça .*a2 — quinta/);
    expect(whichAppointmentResult([{ ref: "a1", label: "terça", serviceName: "Consulta" }], true).error).toBe("horario_desconhecido");
  });
});

describe("B3 (revisão do PR #231): outro cadastro, teto do dia e grupo pendente", () => {
  const HOUR = 3_600_000;
  const facts = (x: Partial<ChangeFacts> = {}): ChangeFacts => ({
    status: "scheduled",
    startTime: NOW + 72 * HOUR,
    proposal: false,
    hasPendingChange: false,
    party: false,
    conflict: false,
    serviceBlocked: false,
    clientCanCancel: true,
    clientCanReschedule: true,
    rescheduleNoticeMin: 0,
    ...x,
  });
  const policy: ChangePolicy = { reschedule: "auto", cancel: true, withdraw: true, cancelMinNoticeHours: 0 };
  test("horário de OUTRO lead do contato e teto diário atingido: nem remarcar nem cancelar/desistir (repasse)", () => {
    expect(changeAbilityOf(facts({ otherLead: true }), policy, NOW)).toEqual({ reschedule: { ok: false, why: "outro_cadastro" }, cancel: { ok: false, why: "outro_cadastro" } });
    expect(changeAbilityOf(facts({ limitReached: true, status: "pending_approval" }), policy, NOW)).toEqual({ reschedule: { ok: false, why: "limite_diario" }, cancel: { ok: false, why: "limite_diario" } });
    expect(changeHandoffReason("remarcar", "limite_diario")).toBe(`Cliente quer remarcar um horário (limite de ${AI_CHANGES_PER_CONTACT_PER_DAY} mudanças por dia pela IA para este cliente)`);
  });
  test("desistir de grupo pendente diz quantas pessoas, na pergunta e na frase", () => {
    expect(cancelPromptText({ kind: "withdraw", label: "terça", serviceName: "Aula", people: 3 })).toBe(
      `Você confirma que quer desistir do pedido de terça (Aula) para as 3 pessoas? O pedido sai para todas as pessoas. ${CANCEL_PROMPT_REPLY_HINT}`
    );
    expect(cancelledResult({ kind: "withdraw", label: "terça", duplicate: false, people: 3 }).resultado).toBe("Seu pedido de terça para as 3 pessoas foi retirado, como você pediu.");
  });
});
