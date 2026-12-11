import { describe, expect, it } from "vitest";
import {
  buildCreateTicketArgs,
  buildSupportContext,
  canMarkResolved,
  plausibleTicketId,
  shouldMarkRead,
  statusVariant,
  supportEmail,
  supportTicketPath,
  unreadBadgeText,
  validateAttachment,
  validateTicketDraft,
  EMPTY_DRAFT,
  MAX_ATTACHMENTS,
} from "./supportUi";
import { SUPPORT_ATTACHMENT_MAX_BYTES, SUPPORT_LIMITS } from "../../convex/lib/supportTickets";

describe("validateTicketDraft", () => {
  it("pede assunto, mensagem e categoria", () => {
    expect(validateTicketDraft(EMPTY_DRAFT)).toEqual({
      subject: "Informe o assunto do chamado.",
      body: "Escreva a sua mensagem.",
      category: "Escolha uma categoria.",
    });
  });
  it("aceita um rascunho completo e trata espaços como vazio", () => {
    expect(validateTicketDraft({ subject: "  ", body: "ok", category: "duvida", blockingWork: false }).subject).toBeDefined();
    expect(validateTicketDraft({ subject: "Erro", body: "ok", category: "problema", blockingWork: true })).toEqual({});
  });
  it("respeita os limites do backend", () => {
    const long = { subject: "a".repeat(SUPPORT_LIMITS.subjectMax + 1), body: "b".repeat(SUPPORT_LIMITS.bodyMax + 1), category: "outro" as const, blockingWork: false };
    const errors = validateTicketDraft(long);
    expect(errors.subject).toContain(String(SUPPORT_LIMITS.subjectMax));
    expect(errors.body).toContain(String(SUPPORT_LIMITS.bodyMax));
  });
});

describe("buildSupportContext", () => {
  it("monta área (só caminho), versão, navegador, viewport e tema", () => {
    expect(
      buildSupportContext({
        pathname: "/app/entrada",
        appVersion: "0.84.1+abc1234",
        userAgent: "UA",
        viewportWidth: 390.4,
        viewportHeight: 844,
        theme: "whatsapp",
      }),
    ).toEqual({ area: "/app/entrada", appVersion: "0.84.1+abc1234", userAgent: "UA", viewport: "390x844", theme: "whatsapp" });
  });
  it("nunca leva query string, hash nem host na área", () => {
    expect(buildSupportContext({ pathname: "https://x.com/app/entrada?conversation=abc#h" }).area).toBe("/app/entrada");
    expect(buildSupportContext({ pathname: "/app/suporte?ticket=abc" }).area).toBe("/app/suporte");
  });
  it("omite o que não existe", () => {
    expect(buildSupportContext({})).toEqual({});
  });
});

describe("buildCreateTicketArgs", () => {
  it("normaliza texto, inclui o contexto e só manda fileIds quando há anexo", () => {
    const ctx = buildSupportContext({ pathname: "/app/painel", theme: "dark" });
    const args = buildCreateTicketArgs("org1", { subject: "  Erro   ao salvar ", body: " texto \r\n", category: "problema", blockingWork: true }, [], ctx);
    expect(args).toEqual({ organizationId: "org1", subject: "Erro ao salvar", body: "texto", category: "problema", blockingWork: true, context: ctx });
    expect("fileIds" in args).toBe(false);
    expect(buildCreateTicketArgs("org1", { subject: "a", body: "b", category: "outro", blockingWork: false }, ["f1"], ctx).fileIds).toEqual(["f1"]);
  });
  it("o contexto não tem campo de URL livre", () => {
    const ctx = buildSupportContext({ pathname: "/app/x", appVersion: "1", userAgent: "u", viewportWidth: 1, viewportHeight: 2, theme: "light" });
    expect(Object.keys(ctx).sort()).toEqual(["appVersion", "area", "theme", "userAgent", "viewport"]);
  });
});

describe("validateAttachment", () => {
  const ok = { name: "foto.png", type: "image/png", size: 1000 };
  it("aceita imagem, PDF e texto", () => {
    expect(validateAttachment(ok, 0)).toBeNull();
    expect(validateAttachment({ name: "a.pdf", type: "application/pdf", size: 5 }, 4)).toBeNull();
    expect(validateAttachment({ name: "a.txt", type: "text/plain", size: 5 }, 0)).toBeNull();
  });
  it("recusa tipo fora da lista", () => {
    expect(validateAttachment({ name: "a.zip", type: "application/zip", size: 5 }, 0)).toContain("Envie imagem, PDF ou texto");
    expect(validateAttachment({ name: "a", type: "", size: 5 }, 0)).toContain("Tipo de arquivo");
  });
  it("recusa acima de 10 MB e arquivo vazio", () => {
    expect(validateAttachment({ ...ok, size: SUPPORT_ATTACHMENT_MAX_BYTES + 1 }, 0)).toContain("10,0 MB");
    expect(validateAttachment({ ...ok, size: SUPPORT_ATTACHMENT_MAX_BYTES }, 0)).toBeNull();
    expect(validateAttachment({ ...ok, size: 0 }, 0)).toContain("vazio");
  });
  it("recusa o sexto arquivo", () => {
    expect(validateAttachment(ok, MAX_ATTACHMENTS)).toContain("no máximo 5");
  });
});

describe("caminhos e estado", () => {
  it("monta o caminho do chamado", () => {
    expect(supportTicketPath()).toBe("/app/suporte");
    expect(supportTicketPath("abc123")).toBe("/app/suporte?ticket=abc123");
  });
  it("só deixa ids plausíveis chegarem à query", () => {
    expect(plausibleTicketId("k17abcdefghij1234567890abcdefghi")).toBe(true);
    expect(plausibleTicketId("../../x")).toBe(false);
    expect(plausibleTicketId("abc")).toBe(false);
    expect(plausibleTicketId(null)).toBe(false);
  });
  it("variante do selo por status", () => {
    expect(statusVariant("open")).toBe("info");
    expect(statusVariant("waiting_customer")).toBe("warning");
    expect(statusVariant("resolved")).toBe("success");
    expect(statusVariant("closed")).toBe("default");
  });
  it("encerrar só com o chamado vivo", () => {
    expect(canMarkResolved("open")).toBe(true);
    expect(canMarkResolved("closed")).toBe(false);
  });
  it("marca como lido só para o autor com resposta pendente", () => {
    expect(shouldMarkRead({ unreadByCustomer: 2, isMine: true })).toBe(true);
    expect(shouldMarkRead({ unreadByCustomer: 0, isMine: true })).toBe(false);
    expect(shouldMarkRead({ unreadByCustomer: 2, isMine: false })).toBe(false);
  });
  it("contador do selo", () => {
    expect(unreadBadgeText(3)).toBe("3");
    expect(unreadBadgeText(25)).toBe("9+");
  });
});

describe("supportEmail", () => {
  it("aceita endereço simples", () => {
    expect(supportEmail(" suporte@hnbcrm.com.br ")).toBe("suporte@hnbcrm.com.br");
  });
  it("recusa vazio, ausente e inválido", () => {
    for (const bad of [undefined, "", "sem-arroba", "a@b", "a b@c.com", "a@b.com, c@d.com", "javascript:x@y.com\"", "a@b.com?subject=x", "a@b.com&cc=c@d.com", "a@b.com/path", "a@b.com#x"]) {
      expect(supportEmail(bad)).toBeNull();
    }
  });
});
