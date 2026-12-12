// @vitest-environment node
/** Borda de erro da REST (`lib/restErrors.ts`) e datas das tarefas (`lib/restParams.ts`): E2E do MCP 0.7.0, D3/D7/D8. */
import { describe, expect, test } from "vitest";
import { classifyRestError, restErrorStatus, sanitizeRestErrorMessage } from "./restErrors";
import { needsOrgTimezone, parseTaskDate } from "./restParams";

describe("sanitizeRestErrorMessage", () => {
  test("tira pilha e prefixo do runtime (formato visto no E2E, achatado e com quebra de linha)", () => {
    expect(
      sanitizeRestErrorMessage("Uncaught ConvexError: A campanha não está em andamento at pauseCampaignHandler (../../convex/campaigns.ts:2493:43)")
    ).toBe("A campanha não está em andamento");
    expect(sanitizeRestErrorMessage("Uncaught Error: Lead not found\n    at handler (../convex/leads.ts:1503:19)\n    at async run (x)")).toBe(
      "Lead not found"
    );
    expect(sanitizeRestErrorMessage('Uncaught ConvexError: "Campanha não encontrada"')).toBe("Campanha não encontrada");
  });

  test("ArgumentValidationError real: diz campo e tipo, nunca o valor (pode ser e-mail/telefone)", () => {
    const raw =
      'ArgumentValidationError: Value does not match validator.\nPath: .leadId\nValue: "ana@example.com"\nValidator: v.id("leads")';
    const msg = sanitizeRestErrorMessage(raw);
    expect(msg).toBe('Invalid value for leadId: expected v.id("leads")');
    expect(msg).not.toContain("ana@example.com");
    expect(sanitizeRestErrorMessage('Validator error: Expected ID for table "leads", got `ana@example.com`')).toBe(
      'Invalid value: expected ID for table "leads"'
    );
  });

  test("mensagens limpas passam intactas; vazio vira texto genérico", () => {
    expect(sanitizeRestErrorMessage("Title is required")).toBe("Title is required");
    expect(sanitizeRestErrorMessage("Rate limit exceeded — try again in a minute")).toBe("Rate limit exceeded — try again in a minute");
    expect(sanitizeRestErrorMessage("")).toBe("Internal server error");
  });
});

describe("restErrorStatus", () => {
  test("chave ausente/inválida é 401 em qualquer mapeador (antes 500, ou 400 nas rotas de campanha/grupo)", () => {
    expect(restErrorStatus("API key required", 500)).toBe(401);
    expect(restErrorStatus("Invalid API key", 400)).toBe(401);
  });
  test("o 500 padrão vira 400/403/404 quando a mensagem diz; status explícito fica", () => {
    expect(restErrorStatus("Invalid value for leadId: expected v.id(\"leads\")", 500)).toBe(400);
    expect(restErrorStatus("Lead not found", 500)).toBe(404);
    expect(restErrorStatus("Campanha não encontrada", 500)).toBe(404);
    expect(restErrorStatus("Membro não pertence à organização do lead", 500)).toBe(404);
    expect(restErrorStatus("Permissão insuficiente", 500)).toBe(403);
    expect(restErrorStatus("Lead not found", 400)).toBe(400);
    expect(restErrorStatus("boom", 500)).toBe(500);
  });
});

describe("formato de várias linhas do runtime", () => {
  test("pula o cabeçalho [CONVEX …] Server Error e usa a primeira linha útil", () => {
    const raw = "[CONVEX M(tasks:internalUpdateTask)] [Request ID: 1a2b3c] Server Error\nUncaught Error: Task not found\n    at handler (../convex/tasks.ts:2601:11)";
    expect(sanitizeRestErrorMessage(raw)).toBe("Task not found");
    expect(classifyRestError(raw, 500)).toEqual({ message: "Task not found", status: 404 });
    const conv = '[CONVEX A(x)] [Request ID: z] Server Error\nUncaught ConvexError: "Responsável não encontrado nesta organização"\n    at y (../convex/lib/auth.ts:76:11)';
    expect(sanitizeRestErrorMessage(conv)).toBe("Responsável não encontrado nesta organização");
  });
  test("429 e 401 são decididos no texto cru, mesmo atrás do cabeçalho e de outro status pedido", () => {
    const rate = "[CONVEX M(apiKeys:updateLastUsed)] [Request ID: q] Server Error\nUncaught Error: Rate limit exceeded — try again in a minute\n    at h (../convex/apiKeys.ts:1:1)";
    expect(classifyRestError(rate, 403)).toEqual({ message: "Rate limit exceeded — try again in a minute", status: 429 });
    expect(classifyRestError("Uncaught Error: Invalid API key\n    at a (../convex/router.ts:1:1)", 400)).toEqual({ message: "Invalid API key", status: 401 });
    expect(classifyRestError("API key required", 500).status).toBe(401);
  });
  test("membro da chave inexistente = 401", () => {
    expect(classifyRestError("Uncaught Error: Team member not found", 500).status).toBe(401);
  });
});

describe("parseTaskDate (regra de fuso das tarefas)", () => {
  const SP = "America/Sao_Paulo";
  test("ms (número ou dígitos), decimal truncado; segundos recusados citando milliseconds", () => {
    expect(parseTaskDate(undefined, "dueDate")).toEqual({ ok: true, value: undefined });
    expect(parseTaskDate("", "dueDate")).toEqual({ ok: true, value: undefined });
    expect(parseTaskDate(1767225600000, "dueDate")).toEqual({ ok: true, value: 1767225600000 });
    expect(parseTaskDate("1767225600000", "dueDate")).toEqual({ ok: true, value: 1767225600000 });
    expect(parseTaskDate(1767225600000.7, "dueDate")).toEqual({ ok: true, value: 1767225600000 });
    const secs = parseTaskDate(1767225600, "dueDate");
    expect(secs.ok).toBe(false);
    expect(!secs.ok && secs.error).toMatch(/milliseconds/);
    expect(parseTaskDate("1767225600", "dueBefore").ok).toBe(false);
  });
  test("com Z ou offset = aquele instante", () => {
    expect(parseTaskDate("2026-01-01T00:00:00Z", "dueDate", SP)).toEqual({ ok: true, value: 1767225600000 });
    expect(parseTaskDate("2026-01-01T00:00:00-03:00", "dueDate", SP)).toEqual({ ok: true, value: 1767225600000 + 3 * 3600_000 });
    expect(needsOrgTimezone("2026-01-01T00:00:00Z")).toBe(false);
  });
  test("sem offset = hora local no fuso da org", () => {
    expect(needsOrgTimezone("2026-12-14T15:00")).toBe(true);
    expect(parseTaskDate("2026-12-14T15:00", "dueDate", SP)).toEqual({ ok: true, value: Date.parse("2026-12-14T15:00:00-03:00") });
    expect(parseTaskDate("2026-12-14T15:00", "dueDate", "Europe/Lisbon")).toEqual({ ok: true, value: Date.parse("2026-12-14T15:00:00Z") });
    expect(parseTaskDate("2026-12-14T15:00:30.5", "dueDate", SP)).toEqual({ ok: true, value: Date.parse("2026-12-14T15:00:30.500-03:00") });
  });
  test("só data = 23:59 do dia no fuso da org (o que o app grava sem hora)", () => {
    expect(needsOrgTimezone("2026-12-14")).toBe(true);
    expect(parseTaskDate("2026-12-14", "dueDate", SP)).toEqual({ ok: true, value: Date.parse("2026-12-14T23:59:00-03:00") });
  });
  test("data impossível, hora inexistente no fuso e lixo = erro (nunca ignorado)", () => {
    expect(parseTaskDate("2026-02-30", "dueDate", SP).ok).toBe(false);
    expect(parseTaskDate("2026-02-30T10:00:00Z", "dueDate", SP).ok).toBe(false);
    expect(parseTaskDate("2026-12-14T24:00", "dueDate", SP).ok).toBe(false);
    expect(parseTaskDate("2026-03-08T02:30", "dueDate", "America/New_York").ok).toBe(false);
    expect(parseTaskDate("amanhã", "dueDate", SP).ok).toBe(false);
    expect(parseTaskDate(Number.NaN, "dueDate").ok).toBe(false);
    expect(parseTaskDate({}, "dueDate").ok).toBe(false);
  });
});
