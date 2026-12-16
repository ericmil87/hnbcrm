// @vitest-environment node
/**
 * Teste de BUILD do portão "Contatos fora do CRM" (lib/ignoredChatsGate.ts).
 *
 * Regras:
 *  1. Todo chamador de `internal.conversations.internalReceiveMessage` / `internalReceiveDeviceMessage`
 *     passa `...ignoredGateArg(config, phone)` nos args (reforço dentro da mutation) OU está em
 *     `EXCEPTIONS` com o motivo e o número exato de chamadas daquele arquivo. Caminho novo de ingest
 *     que pula o portão grava contato/mensagem de quem a pessoa tirou do CRM.
 *  2. Os ingests com número (`bridge.internalIngestBridgeMessage`, `whatsapp.internalIngestMessage`)
 *     consultam `internalIsChatIgnored` ANTES de `internalRouteInbound` (contato/lead) e do download de
 *     mídia, e SÓ dentro de `config.ignoredCount && …` (conta sem o recurso: nenhuma chamada a mais).
 *  3. As duas mutations de recebimento chamam `discardIfIgnoredOnIngest` antes de qualquer leitura.
 *  4. Ninguém fora de `ALLOWED_TABLE_ACCESS` faz `query`/`insert` em `ignoredChats`: leitura só pela
 *     porta `lib/ignoredChatsDb.ts` (grafias do 9º dígito, curto-circuito do `ignoredCount`).
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários removidos antes).
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;

const RECEIVE_REF =
  /internal\s*\.\s*conversations\s*(?:\.\s*|\[\s*["'])(internalReceiveMessage|internalReceiveDeviceMessage)\b|["']conversations:(internalReceiveMessage|internalReceiveDeviceMessage)["']/g;

/** Chamadores SEM `ignoredGateArg`, com o motivo. `calls` = quantas referências o arquivo pode ter. */
const EXCEPTIONS: Record<string, { calls: number; reason: string }> = {
  "router.ts": {
    calls: 1,
    reason:
      "REST POST /conversations/receive de WhatsApp não informa o número: a rota descarta ANTES de " +
      "contato/lead pelo `privateContactsGate` das mutations de contato/lead (fora do CRM em qualquer número da org).",
  },
};

/** Instagram/Messenger identificam por identidade (PSID/IGSID): o reforço é `ignoredIdentityGateArg`, não o de telefone. */
const IDENTITY_FILES = new Set(["metaMessaging.ts"]);

/** Quem pode tocar a tabela `ignoredChats` diretamente. */
const ALLOWED_TABLE_ACCESS: Record<string, string> = {
  "lib/ignoredChatsDb.ts": "porta de leitura (grafias do 9º dígito, curto-circuito do ignoredCount)",
  "ignoredChats.ts": "listas da tela (minha lista, resumo do admin)",
  "lib/ignoredChatsOps.ts": "porta única de marcar/voltar (único escritor da linha e do ignoredCount)",
  "opsIgnoredChats.ts": "ops internas (contagem, desfazer por número)",
};
const TABLE_ACCESS = /\.\s*(query|insert)\s*\(\s*["']ignoredChats["']/g;

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, (m, p1) => p1 + " ".repeat(m.length - p1.length));
}

function sliceBalanced(src: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return src.slice(openIdx, i + 1);
    }
  }
  return src.slice(openIdx);
}

type ReceiveCall = { line: number; ref: string; gated: boolean; variant: "phone" | "identity" | null };

/** Cada referência às mutations de recebimento e se a chamada que a contém passa `ignoredGateArg(`. */
function findReceiveCalls(src: string): ReceiveCall[] {
  const code = stripComments(src);
  const out: ReceiveCall[] = [];
  RECEIVE_REF.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = RECEIVE_REF.exec(code))) {
    // A chamada que contém a referência: o `(` aberto mais próximo antes dela (runMutation( …).
    let depth = 0;
    let open = -1;
    for (let i = m.index - 1; i >= 0; i--) {
      const c = code[i];
      if (c === ")") depth++;
      else if (c === "(") {
        if (depth === 0) {
          open = i;
          break;
        }
        depth--;
      }
    }
    const call = open >= 0 ? sliceBalanced(code, open) : "";
    const phone = /\bignoredGateArg\s*\(/.test(call);
    const identity = /\bignoredIdentityGateArg\s*\(/.test(call);
    out.push({
      line: code.slice(0, m.index).split("\n").length,
      ref: m[1] ?? m[2] ?? m[0],
      gated: phone || identity,
      variant: identity ? "identity" : phone ? "phone" : null,
    });
  }
  return out;
}

function findTableAccess(src: string): string[] {
  const code = stripComments(src);
  const hits: string[] = [];
  TABLE_ACCESS.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TABLE_ACCESS.exec(code))) hits.push(`${code.slice(0, m.index).split("\n").length}: ${m[0]}`);
  return hits;
}

function exportedBlock(src: string, name: string): string {
  const start = src.search(new RegExp(`^export const ${name}\\b`, "m"));
  if (start < 0) return "";
  const next = src.slice(start + 1).search(/^export\s/m);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts") && !p.includes(".test-")) acc.push(p);
  }
  return acc;
}

const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");
const read = (r: string) => stripComments(readFileSync(path.join(CONVEX_DIR, r), "utf8"));

describe("heurística (auto-teste)", () => {
  test("chamada com o spread do portão conta como protegida; sem ele, não", () => {
    const gated = `await ctx.runMutation(internal.conversations.internalReceiveMessage, {\n  leadId,\n  ...ignoredGateArg(config, phone),\n});`;
    const bare = `await ctx.runMutation(internal.conversations.internalReceiveDeviceMessage, { leadId, metadata: f(x) });`;
    expect(findReceiveCalls(gated)).toEqual([{ line: 1, ref: "internalReceiveMessage", gated: true, variant: "phone" }]);
    expect(findReceiveCalls(bare)).toEqual([{ line: 1, ref: "internalReceiveDeviceMessage", gated: false, variant: null }]);
    const meta = `await ctx.runMutation(internal.conversations.internalReceiveMessage, { leadId, ...ignoredIdentityGateArg(config, id) });`;
    expect(findReceiveCalls(meta).map((c) => c.variant)).toEqual(["identity"]);
  });

  test("pega colchete, string de referência e ignora comentário", () => {
    expect(findReceiveCalls(`run(internal.conversations["internalReceiveMessage"], {})`)).toHaveLength(1);
    expect(findReceiveCalls(`const ref = "conversations:internalReceiveDeviceMessage";`)).toHaveLength(1);
    expect(findReceiveCalls(`// internal.conversations.internalReceiveMessage\n/* internal.conversations.internalReceiveDeviceMessage */`)).toEqual([]);
  });

  test("o spread de OUTRA chamada não protege esta", () => {
    const src = `f(...ignoredGateArg(c, p));\nawait ctx.runMutation(internal.conversations.internalReceiveMessage, { leadId });`;
    expect(findReceiveCalls(src).map((c) => c.gated)).toEqual([false]);
  });

  test("acesso direto à tabela", () => {
    expect(findTableAccess(`await ctx.db.query("ignoredChats").withIndex("x")`)).toHaveLength(1);
    expect(findTableAccess(`await ctx.db.insert('ignoredChats', {})`)).toHaveLength(1);
    expect(findTableAccess(`v.id("ignoredChats"); Doc<"ignoredChats">`)).toEqual([]);
  });
});

describe("portão de entrada: Contatos fora do CRM", () => {
  const files = walk(CONVEX_DIR);

  test("todo chamador das mutations de recebimento passa ignoredGateArg ou é exceção com motivo", () => {
    const violations: string[] = [];
    const counted: Record<string, number> = {};
    for (const abs of files) {
      const r = rel(abs);
      for (const call of findReceiveCalls(readFileSync(abs, "utf8"))) {
        if (call.gated) {
          const want = IDENTITY_FILES.has(r) ? "identity" : "phone";
          if (call.variant !== want) violations.push(`${r}:${call.line} ${call.ref} usa o reforço ${call.variant}, o certo aqui é ${want}`);
          continue;
        }
        if (EXCEPTIONS[r]) {
          counted[r] = (counted[r] ?? 0) + 1;
          continue;
        }
        violations.push(`${r}:${call.line} ${call.ref}`);
      }
    }
    expect(
      violations,
      "Caminho de ingest 1:1 sem o portão de 'Contatos fora do CRM'. Passe `...ignoredGateArg(config, phone)` " +
        "(convex/lib/ignoredChatsGate.ts) nos args de internalReceiveMessage/internalReceiveDeviceMessage E, antes " +
        "de criar contato/lead (internalRouteInbound) ou baixar mídia, consulte " +
        "internal.ignoredChatsGate.internalIsChatIgnored só quando o doc do número tem `ignoredCount > 0`. " +
        "Se o caminho não tem número (ou não é por telefone), entre em EXCEPTIONS deste teste com o motivo."
    ).toEqual([]);
    for (const [file, { calls, reason }] of Object.entries(EXCEPTIONS)) {
      expect(
        counted[file] ?? 0,
        `${file}: a exceção vale para ${calls} chamada(s) (${reason}). Chamada nova neste arquivo precisa do ` +
          "portão (ignoredGateArg) ou de uma revisão da exceção com motivo."
      ).toBe(calls);
    }
  });

  test("controle positivo: bridge e API oficial passam o spread nas chamadas", () => {
    expect(findReceiveCalls(read("bridge.ts")).filter((c) => c.gated)).toHaveLength(2);
    expect(findReceiveCalls(read("whatsapp.ts")).filter((c) => c.gated)).toHaveLength(1);
    expect(findReceiveCalls(read("metaMessaging.ts")).filter((c) => c.gated)).toHaveLength(2);
  });

  test("Instagram/Messenger: o portão da identidade vem antes de identidade/contato/lead e da mídia, só com ignoredCount", () => {
    const GATE = /config\.ignoredCount\s*&&\s*\(await ctx\.runQuery\(internal\.ignoredChatsGate\.internalIsIdentityIgnored\b/;
    const src = read("metaMessaging.ts");
    // Ingest da mensagem recebida.
    const ingest = exportedBlock(src, "internalIngestEvent");
    const ingestGate = ingest.search(GATE);
    expect(ingestGate, "internalIngestEvent: o portão sumiu ou deixou de depender de config.ignoredCount").toBeGreaterThan(-1);
    expect(ingestGate, "o portão vem depois da idempotência").toBeGreaterThan(ingest.indexOf("internalGetMessageByExternalId"));
    for (const marker of ["internal.metaMessaging.internalRouteMetaInbound", "downloadMetaAttachments("]) {
      expect(ingest.indexOf(marker), `internalIngestEvent: ${marker} precisa vir DEPOIS do portão`).toBeGreaterThan(ingestGate);
    }
    // Eco (enviada pelo celular / Business Suite).
    const start = src.indexOf("async function handleEcho");
    const echo = src.slice(start, src.indexOf("\n}\n", start));
    const echoGate = echo.search(GATE);
    expect(echoGate, "handleEcho: o portão sumiu ou deixou de depender de config.ignoredCount").toBeGreaterThan(-1);
    for (const marker of ["internal.metaMessaging.internalRouteMetaInbound", "downloadMetaAttachments("]) {
      expect(echo.indexOf(marker), `handleEcho: ${marker} precisa vir DEPOIS do portão`).toBeGreaterThan(echoGate);
    }
  });

  test("Instagram/Messenger: as duas chamadas de recebimento levam o reforço de identidade", () => {
    const calls = findReceiveCalls(read("metaMessaging.ts"));
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.variant === "identity")).toBe(true);
  });

  test("o dispatch da Meta é a última barreira: falha antes de qualquer envio", () => {
    const src = read("metaMessaging.ts");
    const start = src.indexOf("async function dispatchMetaMessage");
    const fn = src.slice(start, src.indexOf("\n}\n", start));
    const barrier = fn.indexOf("context.ignoredChat === true");
    expect(barrier).toBeGreaterThan(-1);
    expect(fn.indexOf("internalStampMetaDispatchStarted")).toBeGreaterThan(barrier);
    expect(fn.indexOf("fetch(")).toBeLessThan(0); // o envio de rede vive em `postSend`, depois da barreira
    expect(exportedBlock(src, "internalGetMetaDispatchContext")).toMatch(/!!config\?\.ignoredCount && !!recipientId/);
  });

  test("ingest com número consulta o portão antes de contato/lead e da mídia, só com ignoredCount", () => {
    const GATE = /config\.ignoredCount\s*&&\s*\(await ctx\.runQuery\(internal\.ignoredChatsGate\.internalIsChatIgnored\b/;
    const cases: Array<[string, string, string[]]> = [
      ["bridge.ts", "internalIngestBridgeMessage", ["internal.whatsapp.internalRouteInbound", "downloadInboundMedia("]],
      ["whatsapp.ts", "internalIngestMessage", ["internal.whatsapp.internalRouteInbound", "GRAPH_API_BASE"]],
    ];
    for (const [file, fn, after] of cases) {
      const block = exportedBlock(read(file), fn);
      const gate = block.search(GATE);
      expect(gate, `${file} ${fn}: o portão sumiu ou deixou de depender de config.ignoredCount`).toBeGreaterThan(-1);
      const idempotency = block.indexOf("internalGetMessageByExternalId");
      expect(gate, `${file} ${fn}: o portão vem depois da idempotência`).toBeGreaterThan(idempotency);
      for (const marker of after) {
        expect(block.indexOf(marker), `${file} ${fn}: ${marker} precisa vir DEPOIS do portão`).toBeGreaterThan(gate);
      }
    }
  });

  test("presença do bridge só consulta o portão com ignoredCount", () => {
    const hook = exportedBlock(read("bridge.ts"), "webhookReceive");
    const branch = hook.slice(hook.indexOf('parsed.kind === "chat_presence"'));
    const gate = branch.search(/config\.ignoredCount\s*&&\s*\(await ctx\.runQuery\(internal\.ignoredChatsGate\.internalIsChatIgnored\b/);
    expect(gate).toBeGreaterThan(-1);
    expect(branch.indexOf("internalSetContactPresence")).toBeGreaterThan(gate);
  });

  test("as mutations de recebimento rodam o reforço antes de qualquer leitura", () => {
    const src = read("conversations.ts");
    for (const fn of ["internalReceiveMessage", "internalReceiveDeviceMessage"]) {
      const block = exportedBlock(src, fn);
      const handler = block.slice(block.indexOf("handler:"));
      const reinforcement = handler.indexOf("discardIfIgnoredOnIngest(ctx, args)");
      expect(reinforcement, `${fn}: o reforço sumiu`).toBeGreaterThan(-1);
      expect(handler.search(/ctx\.db\./), `${fn}: leitura antes do reforço`).toBeGreaterThan(reinforcement);
      expect(block, `${fn}: arg ignoredGate`).toMatch(/ignoredGate:\s*v\.optional\(ignoredGateValidator\)/);
    }
  });

  test("a REST de recebimento descarta antes de criar contato/lead", () => {
    const src = read("router.ts");
    const start = src.indexOf('path: "/api/v1/conversations/receive"');
    const route = src.slice(start, src.indexOf("http.route(", start + 1));
    // Portão dentro das mutations que já criam contato/lead: o arg vai nas duas chamadas e as duas tratam
    // o descarte com a forma de sucesso.
    expect(route).toMatch(/privateContactsGate = channel === "whatsapp" \? \{ privateContactsGate: true \}/);
    const createContact = route.slice(route.indexOf("internal.contacts.internalFindOrCreateContact"));
    expect(createContact.slice(0, createContact.indexOf("});"))).toContain("...privateContactsGate");
    const ensureLead = route.slice(route.indexOf("internal.leads.internalEnsureLeadForContact"));
    expect(ensureLead.slice(0, ensureLead.indexOf("});"))).toMatch(/body\.contactId \? privateContactsGate/);
    expect(route.match(/isRestReceiveDiscarded\(error\)/g)).toHaveLength(2);
    // As mutations checam ANTES de qualquer escrita.
    for (const [file, fn] of [["contacts.ts", "internalFindOrCreateContact"], ["leads.ts", "internalEnsureLeadForContact"]] as const) {
      const handler = exportedBlock(read(file), fn);
      const body = handler.slice(handler.indexOf("handler:"));
      const gate = body.indexOf("assertRestReceiveNotIgnored(");
      expect(gate, `${file} ${fn}: portão sumiu`).toBeGreaterThan(-1);
      for (const w of ["ctx.db.insert(", "ctx.db.patch(", "restActorScope("]) {
        const at = body.indexOf(w);
        if (at > -1) expect(at, `${file} ${fn}: ${w} antes do portão`).toBeGreaterThan(gate);
      }
    }
  });

  test("ninguém fora da porta lê ou grava ignoredChats direto", () => {
    const violations: string[] = [];
    for (const abs of files) {
      const r = rel(abs);
      if (r === "schema.ts" || ALLOWED_TABLE_ACCESS[r]) continue;
      for (const hit of findTableAccess(readFileSync(abs, "utf8"))) violations.push(`${r}:${hit}`);
    }
    expect(
      violations,
      "Acesso direto à tabela ignoredChats. Leia por convex/lib/ignoredChatsDb.ts (findIgnoredChat, isChatIgnored, " +
        "isPhoneIgnoredOnAnyChannel): ela tenta as duas grafias do 9º dígito e não lê nada quando o número tem " +
        "ignoredCount 0. Escrita só pela porta de marcar/voltar. Se for uma porta nova, entre em ALLOWED_TABLE_ACCESS com o motivo."
    ).toEqual([]);
  });
});
