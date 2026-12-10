import { describe, expect, it } from "vitest";
import {
  isPlatformAdminUser,
  needsPlatformAdminEmailVerification,
  parsePlatformAdminEmails,
  PLATFORM_ADMIN_SUMMARY_MAX,
  scrubAdminSummary,
} from "./platformAdmin";

describe("parsePlatformAdminEmails", () => {
  it("vazio/ausente = ninguém", () => {
    expect(parsePlatformAdminEmails(undefined)).toEqual([]);
    expect(parsePlatformAdminEmails(null)).toEqual([]);
    expect(parsePlatformAdminEmails("")).toEqual([]);
    expect(parsePlatformAdminEmails(" , ; ")).toEqual([]);
  });

  it("normaliza caixa/espaços, aceita vírgula, ponto e vírgula e espaço, sem duplicata", () => {
    expect(parsePlatformAdminEmails(" Dono@Exemplo.test, outro@exemplo.test;dono@exemplo.test  terceiro@exemplo.test")).toEqual([
      "dono@exemplo.test",
      "outro@exemplo.test",
      "terceiro@exemplo.test",
    ]);
  });
});

describe("isPlatformAdminUser", () => {
  const env = "dono@exemplo.test";
  it("exige e-mail na lista E confirmado", () => {
    expect(isPlatformAdminUser({ email: "dono@exemplo.test", emailVerificationTime: 1 }, env)).toBe(true);
    expect(isPlatformAdminUser({ email: "Dono@Exemplo.test", emailVerificationTime: 1 }, env)).toBe(true);
    expect(isPlatformAdminUser({ email: "dono@exemplo.test" }, env)).toBe(false);
    expect(isPlatformAdminUser({ email: "intruso@exemplo.test", emailVerificationTime: 1 }, env)).toBe(false);
  });

  it("fail-closed: sem usuário, sem e-mail ou sem env", () => {
    expect(isPlatformAdminUser(null, env)).toBe(false);
    expect(isPlatformAdminUser(undefined, env)).toBe(false);
    expect(isPlatformAdminUser({ emailVerificationTime: 1 }, env)).toBe(false);
    expect(isPlatformAdminUser({ email: "dono@exemplo.test", emailVerificationTime: 1 }, "")).toBe(false);
    expect(isPlatformAdminUser({ email: "dono@exemplo.test", emailVerificationTime: 1 }, undefined)).toBe(false);
  });
});

describe("needsPlatformAdminEmailVerification", () => {
  const env = "dono@exemplo.test";
  it("true só para e-mail da allowlist (qualquer caixa) sem confirmação", () => {
    expect(needsPlatformAdminEmailVerification({ email: "Dono@Exemplo.test" }, env)).toBe(true);
    expect(needsPlatformAdminEmailVerification({ email: "dono@exemplo.test", emailVerificationTime: 1 }, env)).toBe(false);
  });
  it("false para quem não está na lista, sem e-mail, ausente ou sem env", () => {
    expect(needsPlatformAdminEmailVerification({ email: "ana@cliente.test" }, env)).toBe(false);
    expect(needsPlatformAdminEmailVerification({}, env)).toBe(false);
    expect(needsPlatformAdminEmailVerification(null, env)).toBe(false);
    expect(needsPlatformAdminEmailVerification(undefined, env)).toBe(false);
    expect(needsPlatformAdminEmailVerification({ email: "dono@exemplo.test" }, "")).toBe(false);
    expect(needsPlatformAdminEmailVerification({ email: "dono@exemplo.test" }, undefined)).toBe(false);
  });
});

describe("scrubAdminSummary", () => {
  it("mascara e-mail e corridas longas de dígitos, mantém números curtos", () => {
    const out = scrubAdminSummary("Plano trocado para cliente@empresa.test, tel (11) 98765-4321, 3 canais");
    expect(out).not.toContain("cliente@empresa.test");
    expect(out).not.toContain("98765");
    expect(out).toContain("[e-mail]");
    expect(out).toContain("[número]");
    expect(out).toContain("3 canais");
  });

  it("corta no teto", () => {
    const out = scrubAdminSummary("a".repeat(1000));
    expect(out.length).toBe(PLATFORM_ADMIN_SUMMARY_MAX);
    expect(out.endsWith("…")).toBe(true);
  });
});
