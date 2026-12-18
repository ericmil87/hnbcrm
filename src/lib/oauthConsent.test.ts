import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import { ACCESS_LEVEL_COPY, consentErrorMessage, defaultLevel, parseConsentParams } from "./oauthConsent";

const base = "client_id=hnbcrm_client_x&redirect_uri=https%3A%2F%2Fa.test%2Fcb&code_challenge=abc";

describe("parseConsentParams", () => {
  it("lê o pedido repassado pelo /oauth/authorize", () => {
    expect(parseConsentParams(new URLSearchParams(`${base}&state=s&scope=crm%3Aread&resource=https%3A%2F%2Fx.test%2Fmcp`))).toEqual({
      clientId: "hnbcrm_client_x",
      redirectUri: "https://a.test/cb",
      codeChallenge: "abc",
      state: "s",
      scope: "crm:read",
      resource: "https://x.test/mcp",
    });
    expect(parseConsentParams(new URLSearchParams(base))).toEqual({ clientId: "hnbcrm_client_x", redirectUri: "https://a.test/cb", codeChallenge: "abc" });
  });

  it("sem campo obrigatório ou com valor gigante = pedido inválido", () => {
    expect(parseConsentParams(new URLSearchParams("client_id=x&redirect_uri=y"))).toBeNull();
    expect(parseConsentParams(new URLSearchParams(""))).toBeNull();
    expect(parseConsentParams(new URLSearchParams(`${base}&state=${"x".repeat(3000)}`))).toBeNull();
  });
});

describe("níveis e erros", () => {
  it("só leitura é o padrão", () => {
    expect(defaultLevel(["readOnly", "member"])).toBe("readOnly");
    expect(defaultLevel(["member"])).toBe("member");
    expect(ACCESS_LEVEL_COPY.readOnly.label).toBe("Só leitura");
  });

  it("mostra a mensagem do servidor quando vem em texto", () => {
    expect(consentErrorMessage(new ConvexError("Este aplicativo pediu só leitura"))).toBe("Este aplicativo pediu só leitura");
    expect(consentErrorMessage(new Error("boom"))).toBe("Não deu certo agora. Tente de novo.");
    expect(consentErrorMessage(null)).toBe("Não deu certo agora. Tente de novo.");
  });
});

describe("a tela de consentimento não pode ser embutida em outro site (clickjacking)", () => {
  it("vercel.json manda X-Frame-Options DENY para /oauth/consentir", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const vercel = JSON.parse(readFileSync(resolve(__dirname, "../../vercel.json"), "utf8")) as {
      headers: { source: string; headers: { key: string; value: string }[] }[];
    };
    const rules = vercel.headers.filter((h) => new RegExp(`^${h.source}$`).test("/oauth/consentir"));
    const frame = rules.flatMap((r) => r.headers).find((h) => h.key === "X-Frame-Options");
    expect(frame?.value).toBe("DENY");
  });
});
