// @vitest-environment node
/** Borda de erro da REST (`lib/restErrors.ts`) e datas das tarefas (`lib/restParams.ts`): E2E do MCP 0.7.0, D3/D7/D8. */
import { describe, expect, test } from "vitest";
import { restErrorStatus, sanitizeRestErrorMessage } from "./restErrors";
import { parseEpochMs } from "./restParams";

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

describe("parseEpochMs", () => {
  test("ms (número ou dígitos) e ISO valem; o resto é inválido, nunca ignorado", () => {
    expect(parseEpochMs(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseEpochMs("")).toEqual({ ok: true, value: undefined });
    expect(parseEpochMs(1767225600000)).toEqual({ ok: true, value: 1767225600000 });
    expect(parseEpochMs("1767225600000")).toEqual({ ok: true, value: 1767225600000 });
    expect(parseEpochMs("2026-01-01T00:00:00Z")).toEqual({ ok: true, value: 1767225600000 });
    expect(parseEpochMs("2026-01-01")).toEqual({ ok: true, value: Date.parse("2026-01-01") });
    expect(parseEpochMs("amanhã").ok).toBe(false);
    expect(parseEpochMs("2026-13-45").ok).toBe(false);
    expect(parseEpochMs(Number.NaN).ok).toBe(false);
    expect(parseEpochMs({}).ok).toBe(false);
  });
});
