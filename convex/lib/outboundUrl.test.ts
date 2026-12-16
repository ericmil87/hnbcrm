import { describe, expect, it } from "vitest";
import { assertOutboundUrl, checkOutboundUrl } from "./outboundUrl";

describe("checkOutboundUrl (webhook de saída e base URL de IA custom)", () => {
  it.each([
    "https://hooks.exemplo.com.br/hnbcrm",
    "https://n8n.exemplo.com.br:5678/webhook/abc",
    "https://api.exemplo.com/v1",
    "https://8.8.8.8/hook",
  ])("aceita destino público https: %s", (url) => {
    expect(checkOutboundUrl(url)).toEqual({ ok: true });
  });

  it.each([
    ["http://hooks.exemplo.com.br/x", "SCHEME"],
    ["ftp://exemplo.com/x", "SCHEME"],
    ["https://localhost/x", "HOST_BLOCKED"],
    ["https://meu-servidor/x", "HOST_BLOCKED"],
    ["https://api.internal/x", "HOST_BLOCKED"],
    ["https://127.0.0.1/x", "IP_BLOCKED"],
    ["https://10.0.0.5/x", "IP_BLOCKED"],
    ["https://192.168.1.10/x", "IP_BLOCKED"],
    ["https://169.254.169.254/latest/meta-data", "IP_BLOCKED"],
    ["https://[::1]/x", "IP_BLOCKED"],
    ["https://2130706433/x", "IP_FORMAT"],
    ["https://usuario:senha@exemplo.com/x", "CREDENTIALS"],
    ["https://exemplo.com:22/x", "PORT"],
    ["nada disso", "INVALID_URL"],
  ])("recusa %s (%s)", (url, code) => {
    const r = checkOutboundUrl(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(code);
  });

  it("a mensagem não ecoa a URL", () => {
    expect(() => assertOutboundUrl("http://segredo.exemplo.com/?token=abc", "URL do webhook")).toThrow(
      /^URL do webhook: Só aceito endereços https:\/\/\.$/
    );
  });
});
