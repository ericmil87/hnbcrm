// @vitest-environment node
/**
 * Frente N (lado MCP): jornadas do agente de atendimento e do SDR. Como em `mcpToolsE2eDefects.test.ts`, as tools são
 * checadas pela LEITURA do fonte (o pacote tem `node_modules` próprio); cliente, utils e o leitor de upload são
 * importados e testados de verdade.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { formatTimeout, HnbCrmClient, HnbCrmClientError } from "../mcp-server/src/client";
import { createWriteOptions, errorResult } from "../mcp-server/src/utils";
import { HnbCrmApiError } from "../mcp-server/src/client";
import { resolveUploadInput, uploadOptionsFromEnv, UploadInputError, DEFAULT_MAX_UPLOAD_BYTES } from "../mcp-server/src/upload";

const ROOT = path.join(__dirname, "..");
const src = (file: string) => readFileSync(path.join(ROOT, "mcp-server/src", file), "utf8");

function toolBlock(file: string, name: string): string {
  const s = src(`tools/${file}`);
  const start = s.indexOf(`"${name}"`);
  expect(start, `${name} em ${file}`).toBeGreaterThan(-1);
  const next = s.indexOf("server.tool(", start);
  return s.slice(start, next === -1 ? undefined : next);
}

describe("P1-1: crm_create_lead usa a criação interna", () => {
  test("chama /leads/create (nunca /inbound/lead), sem message/channel, com note e chave de idempotência", () => {
    const block = toolBlock("leads.ts", "crm_create_lead");
    expect(block).toContain('client.post("/api/v1/leads/create"');
    expect(block).not.toContain("/api/v1/inbound/lead");
    // message/channel não vão mais à API: viram erro explicativo (mudança incompatível, nada é criado).
    expect(block).toMatch(/message !== undefined \|\| channel !== undefined/);
    expect(block).toMatch(/no longer accepts message\/channel[\s\S]*Nothing was created/);
    expect(block).toMatch(/async \(\{ idempotencyKey, message, channel, \.\.\.args \}\)/);
    expect(block).toMatch(/note:\s*z/);
    expect(block).toMatch(/Never sends anything to the customer/);
    expect(block).toMatch(/createWriteOptions\(idempotencyKey\)/);
  });
});

describe("P1-7: procurar antes de criar", () => {
  test("crm_find_contact chama /contacts/lookup e ensina a procurar antes", () => {
    const block = toolBlock("contacts.ts", "crm_find_contact");
    expect(block).toContain('client.get("/api/v1/contacts/lookup"');
    expect(block).toMatch(/SEARCH BEFORE YOU CREATE/);
    expect(toolBlock("contacts.ts", "crm_create_contact")).toMatch(/409 code \\"duplicate\\"/);
    expect(toolBlock("contacts.ts", "crm_create_contact")).toMatch(/allowDuplicate/);
    expect(toolBlock("leads.ts", "crm_list_leads")).toMatch(/params\.contactId = args\.contactId/);
  });
});

describe("P1-6: crm_list_conversations como fila", () => {
  test("filtros de fila, visão compacta por padrão e descrição de fila", () => {
    const block = toolBlock("conversations.ts", "crm_list_conversations");
    expect(block).toMatch(/USE IT AS A QUEUE/);
    // Compacta por padrão, exceto na sincronização (updatedSince devolve linhas cruas).
    expect(block).toMatch(/params\.view = args\.view \?\? "compact"/);
    expect(block).toMatch(/if \(args\.updatedSince === undefined \|\| args\.updatedSince === ""\) params\.view/);
    for (const k of ["unread", "assignedTo", "archived"]) expect(block, k).toMatch(new RegExp(`${k}:\\s*z`));
    expect(block).toMatch(/params\.order = "lastMessage"/);
  });
});

describe("P1-5: ações do inbox, arquivos e aprovação", () => {
  test("cada tool chama a rota certa", () => {
    const calls: Array<[string, string, string]> = [
      ["inbox.ts", "crm_mark_conversation_read", 'client.post("/api/v1/conversations/read"'],
      ["inbox.ts", "crm_archive_conversation", 'client.post("/api/v1/conversations/archive"'],
      ["inbox.ts", "crm_assume_conversation", 'client.post("/api/v1/conversations/assume"'],
      ["inbox.ts", "crm_get_conversation_ai_state", 'client.get("/api/v1/conversations/ai-state"'],
      ["inbox.ts", "crm_pause_conversation_ai", 'client.post("/api/v1/conversations/ai-pause"'],
      ["files.ts", "crm_get_file_url", 'client.get("/api/v1/files/url"'],
      ["files.ts", "crm_upload_file", 'client.post("/api/v1/files/upload-url"'],
      ["files.ts", "crm_upload_file", 'client.post("/api/v1/files"'],
      ["files.ts", "crm_delete_file", 'client.post("/api/v1/files/delete"'],
      ["approvals.ts", "crm_request_human_approval", 'client.post("/api/v1/approvals/request"'],
      ["pipeline.ts", "crm_list_field_definitions", 'client.get("/api/v1/field-definitions"'],
    ];
    for (const [file, name, call] of calls) expect(toolBlock(file, name), name).toContain(call);
    expect(toolBlock("approvals.ts", "crm_request_human_approval")).toMatch(/USE WHEN THE SERVER REFUSES AN ACTION THAT ONLY A PERSON MAY DO/);
    expect(toolBlock("conversations.ts", "crm_send_message")).toMatch(/attachments:\s*z/);
  });

  test("index registra as tools novas e os prompts; resource hnbcrm://lead-sources existe", () => {
    const index = src("index.ts");
    for (const fn of ["registerInboxTools", "registerFileTools", "registerApprovalTools", "registerPrompts"]) {
      expect(index, fn).toContain(`${fn}(server`);
    }
    const prompts = src("prompts.ts");
    for (const name of ["triage_inbox_queue", "qualify_and_advance_lead", "book_appointment"]) expect(prompts).toContain(`"${name}"`);
    // Prompts só citam tools que existem.
    const tools = new Set<string>();
    for (const f of ["leads", "contacts", "conversations", "inbox", "pipeline", "activities", "tasks", "scheduling", "handoffs"]) {
      for (const m of src(`tools/${f}.ts`).matchAll(/server\.tool\(\s*"([a-z_]+)"/g)) tools.add(m[1]);
    }
    for (const m of prompts.matchAll(/\b(crm_[a-z_]+)/g)) expect(tools.has(m[1]), m[1]).toBe(true);
    expect(src("resources.ts")).toContain('"hnbcrm://lead-sources"');
  });
});

describe("P1-8: chave de idempotência automática nas criações", () => {
  test("createWriteOptions: gera uma chave nova por chamada e respeita a explícita", () => {
    const a = createWriteOptions();
    const b = createWriteOptions();
    expect(a.idempotencyKey).toMatch(/^mcp-[0-9a-f-]{36}$/);
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
    expect(createWriteOptions("minha-chave").idempotencyKey).toBe("minha-chave");
  });

  test("as tools de criação mandam a chave", () => {
    for (const [file, name] of [
      ["leads.ts", "crm_create_lead"],
      ["contacts.ts", "crm_create_contact"],
      ["tasks.ts", "crm_create_task"],
      ["campaigns.ts", "crm_create_campaign"],
      ["activities.ts", "crm_create_activity"],
      ["calendar.ts", "calendar_create_event"],
    ] as const) {
      expect(toolBlock(file, name), name).toMatch(/createWriteOptions\(idempotencyKey\)/);
    }
  });

  test("o cliente manda o cabeçalho Idempotency-Key e repete 429 de escrita com chave", async () => {
    const seen: Array<Record<string, string>> = [];
    let n = 0;
    const client = new HnbCrmClient("https://x.test", "k", {
      sleep: async () => {},
      fetchImpl: (async (_url: string, init: RequestInit) => {
        seen.push(init.headers as Record<string, string>);
        n++;
        return n === 1
          ? new Response(JSON.stringify({ error: "Rate limit exceeded" }), { status: 429, headers: { "Retry-After": "1" } })
          : new Response(JSON.stringify({ success: true }), { status: 201 });
      }) as typeof fetch,
    });
    await client.post("/api/v1/tasks/create", { title: "x" }, createWriteOptions("t-1"));
    expect(seen).toHaveLength(2);
    expect(seen[1]["Idempotency-Key"]).toBe("t-1");
  });
});

describe("achados do E2E no lado MCP", () => {
  test("N3: o erro de opt-out de crm_start_conversation traz o status HTTP (e errorResult também)", () => {
    const block = toolBlock("conversations.ts", "crm_start_conversation");
    expect(block).toMatch(/optOut: true,\s*status: e\.status/);
    const out = errorResult(new HnbCrmApiError("Número em opt-out", 409, { error: "Número em opt-out", code: 409, optOut: true }));
    const body = JSON.parse(out.content[0].text);
    expect(body).toMatchObject({ status: 409, optOut: true });
    expect(body.nextStep).toBeTruthy();
  });

  test("N7: tools de envio marcam openWorldHint", () => {
    expect(toolBlock("conversations.ts", "crm_send_template_message")).toMatch(/openWorldHint: true/);
    expect(toolBlock("groups.ts", "crm_send_group_message")).toMatch(/openWorldHint: true/);
  });

  test("N8: crm_update_campaign recusa campo desconhecido e pede o pacing completo", () => {
    const block = toolBlock("campaigns.ts", "crm_update_campaign");
    expect(block).toMatch(/\.strict\(\)/);
    expect(block).toMatch(/pacing: pacingSchema/);
    expect(block).toMatch(/COMPLETE pacing object/);
    expect(src("tools/campaigns.ts")).toMatch(/const pacingSchema = z[\s\S]*?\.strict\(\);/);
  });

  test("N9: qualification aceita null (limpa) e diz isso", () => {
    const block = toolBlock("leads.ts", "crm_update_lead");
    expect(block).toMatch(/\.nullable\(\)\s*\.optional\(\)\s*\.describe\("BANT qualification scoring \(replaces the previous one\); null clears it/);
  });

  test("N10: crm_get_group_messages avisa sobre sala não acompanhada", () => {
    expect(toolBlock("groups.ts", "crm_get_group_messages")).toMatch(/monitored=false comes with a `warning`/);
  });

  test("N13: tempo limite abaixo de 1 s aparece em ms", async () => {
    expect(formatTimeout(500)).toBe("500 ms");
    expect(formatTimeout(30_000)).toBe("30 s");
    const client = new HnbCrmClient("https://x.test", "k", {
      timeoutMs: 5,
      fetchImpl: ((_u: string, init: RequestInit) =>
        new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch,
    });
    await expect(client.get("/api/v1/leads")).rejects.toThrow(/within 5 ms/);
  });

  test("D16: crm_list_scheduling_pending aceita limit", () => {
    const block = toolBlock("scheduling.ts", "crm_list_scheduling_pending");
    expect(block).toMatch(/limit: z\.number\(\)/);
    expect(block).toMatch(/params\.limit = String\(args\.limit\)/);
  });
});

describe("crm_upload_file: leitura local/base64 com limite, sem vazar conteúdo", () => {
  const SECRET = "conteudo-secreto-do-arquivo";

  test("base64: nome obrigatório, MIME pelo nome, limite de tamanho", async () => {
    const b64 = Buffer.from(SECRET).toString("base64");
    await expect(resolveUploadInput({ base64: b64 }, { maxBytes: 1000 })).rejects.toThrow(/name is required/);
    const ok = await resolveUploadInput({ base64: `data:text/plain;base64,${b64}`, name: "a.txt" }, { maxBytes: 1000 });
    expect(ok.mimeType).toBe("text/plain");
    expect(Buffer.from(ok.bytes).toString()).toBe(SECRET);
    const big = await resolveUploadInput({ base64: b64, name: "a.txt" }, { maxBytes: 5 }).catch((e) => e);
    expect(big).toBeInstanceOf(UploadInputError);
    expect(big.message).toMatch(/File too large/);
    expect(big.message).not.toContain(SECRET);
    await expect(resolveUploadInput({ base64: "%%%", name: "a.txt" }, { maxBytes: 1000 })).rejects.toThrow(/not valid base64/);
    // Tipo pela extensão, validado antes de decodificar; o mimeType da chamada não existe mais.
    await expect(resolveUploadInput({ base64: b64, name: "a.bin" }, { maxBytes: 1000 })).rejects.toThrow(/File type not accepted/);
    await expect(resolveUploadInput({ base64: b64, name: "script.exe" }, { maxBytes: 1000 })).rejects.toThrow(/File type not accepted/);
    await expect(resolveUploadInput({ base64: b64, name: ".env" }, { maxBytes: 1000 })).rejects.toThrow(/Hidden files/);
  });

  test("fechado por padrão: sem HNBCRM_UPLOAD_DIR, path é recusado com o como habilitar", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "frontn-closed-"));
    const file = path.join(dir, "foto.png");
    writeFileSync(file, SECRET);
    const err = await resolveUploadInput({ path: file }, { maxBytes: 1000 }).catch((e) => e);
    expect(err).toBeInstanceOf(UploadInputError);
    expect(err.message).toMatch(/disabled[\s\S]*HNBCRM_UPLOAD_DIR[\s\S]*base64/);
    expect(err.message).not.toContain(SECRET);
  });

  test("com o diretório: symlink para fora, arquivo/pasta oculta e extensão não aceita são recusados", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "frontn-dir-"));
    const root = path.join(dir, "uploads");
    mkdirSync(root);
    const secretOutside = path.join(dir, "id_rsa.txt");
    writeFileSync(secretOutside, SECRET);
    const link = path.join(root, "parece-ok.txt");
    symlinkSync(secretOutside, link);
    await expect(resolveUploadInput({ path: link }, { maxBytes: 1000, uploadDir: root })).rejects.toThrow(/outside HNBCRM_UPLOAD_DIR/);
    mkdirSync(path.join(root, ".ssh"));
    writeFileSync(path.join(root, ".ssh", "chave.txt"), SECRET);
    await expect(resolveUploadInput({ path: path.join(root, ".ssh", "chave.txt") }, { maxBytes: 1000, uploadDir: root })).rejects.toThrow(/Hidden/);
    writeFileSync(path.join(root, ".env"), SECRET);
    await expect(resolveUploadInput({ path: path.join(root, ".env") }, { maxBytes: 1000, uploadDir: root })).rejects.toThrow(/Hidden/);
    writeFileSync(path.join(root, "run.sh"), SECRET);
    await expect(resolveUploadInput({ path: path.join(root, "run.sh") }, { maxBytes: 1000, uploadDir: root })).rejects.toThrow(/File type not accepted/);
    // `name` não troca o tipo: renomear .txt para .png é recusado.
    writeFileSync(path.join(root, "nota.txt"), SECRET);
    await expect(
      resolveUploadInput({ path: path.join(root, "nota.txt"), name: "nota.png" }, { maxBytes: 1000, uploadDir: root })
    ).rejects.toThrow(/keep the file's extension/);
    // Symlink DENTRO do diretório para arquivo também dentro: aceito, tipo pelo arquivo real.
    const realPng = path.join(root, "real.png");
    writeFileSync(realPng, SECRET);
    symlinkSync(realPng, path.join(root, "atalho.png"));
    const ok = await resolveUploadInput({ path: path.join(root, "atalho.png") }, { maxBytes: 1000, uploadDir: root });
    expect(ok.mimeType).toBe("image/png");
  });

  test("a tool avisa de injeção de prompt, não aceita mimeType e devolve o tamanho/tipo reais do servidor", () => {
    const b = toolBlock("files.ts", "crm_upload_file");
    expect(b).toMatch(/prompt injection/);
    expect(b).toMatch(/DISABLED unless the person running this server set HNBCRM_UPLOAD_DIR/);
    expect(b).not.toMatch(/mimeType: z/);
    expect(b).toMatch(/saved\.size \?\? file\.bytes\.length/);
    expect(toolBlock("files.ts", "crm_get_file_url")).toMatch(/treat it as a SECRET/);
    // E2E-3: apagar é destrutivo e explica o 409 do anexo já enviado.
    const del = toolBlock("files.ts", "crm_delete_file");
    expect(del).toMatch(/destructiveHint: true/);
    expect(del).toMatch(/file_in_message/);
    expect(readFileSync(path.join(ROOT, "mcp-server/README.md"), "utf8")).toMatch(/prompt injection/i);
  });

  test("path: absoluto, arquivo comum, dentro de HNBCRM_UPLOAD_DIR quando definido", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "frontn-up-"));
    const inside = path.join(dir, "ok");
    mkdirSync(inside);
    const file = path.join(inside, "foto.png");
    writeFileSync(file, SECRET);
    const outside = path.join(dir, "fora.txt");
    writeFileSync(outside, SECRET);
    const r = await resolveUploadInput({ path: file }, { maxBytes: 1000, uploadDir: inside });
    expect(r).toMatchObject({ name: "foto.png", mimeType: "image/png" });
    await expect(resolveUploadInput({ path: outside }, { maxBytes: 1000, uploadDir: inside })).rejects.toThrow(/outside HNBCRM_UPLOAD_DIR/);
    await expect(resolveUploadInput({ path: "relativo.txt" }, { maxBytes: 1000, uploadDir: inside })).rejects.toThrow(/absolute/);
    mkdirSync(path.join(inside, "pasta.png"));
    await expect(resolveUploadInput({ path: path.join(inside, "pasta.png") }, { maxBytes: 1000, uploadDir: inside })).rejects.toThrow(/Not a regular file/);
    await expect(resolveUploadInput({ path: file, base64: "AA==" }, { maxBytes: 1000, uploadDir: inside })).rejects.toThrow(/exactly one/);
  });

  test("limite padrão 16 MB, configurável e com teto", () => {
    expect(uploadOptionsFromEnv({}).maxBytes).toBe(DEFAULT_MAX_UPLOAD_BYTES);
    expect(uploadOptionsFromEnv({ HNBCRM_MAX_UPLOAD_BYTES: "1024" }).maxBytes).toBe(1024);
    expect(uploadOptionsFromEnv({ HNBCRM_MAX_UPLOAD_BYTES: String(1e12) }).maxBytes).toBe(50 * 1024 * 1024);
  });

  test("uploadBytes não manda a chave de API ao endereço de upload; modo só leitura recusa", async () => {
    let headers: Record<string, string> = {};
    const client = new HnbCrmClient("https://x.test", "chave-secreta", {
      fetchImpl: (async (_u: string, init: RequestInit) => {
        headers = init.headers as Record<string, string>;
        return new Response(JSON.stringify({ storageId: "st1" }), { status: 200 });
      }) as typeof fetch,
    });
    const out = await client.uploadBytes("https://upload.test/x", new Uint8Array([1, 2]), "image/png");
    expect(out.storageId).toBe("st1");
    expect(headers["X-API-Key"]).toBeUndefined();
    const ro = new HnbCrmClient("https://x.test", "k", { readOnly: true });
    await expect(ro.uploadBytes("https://upload.test/x", new Uint8Array([1]), "image/png")).rejects.toBeInstanceOf(HnbCrmClientError);
  });

  test("a tool não loga nada", () => {
    expect(src("tools/files.ts")).not.toMatch(/console\./);
    expect(src("upload.ts")).not.toMatch(/console\./);
  });
});
