import { describe, expect, it } from "vitest";
import {
  appendTranscript,
  imageSendProblem,
  isAttachmentErrorCode,
  transcriptionProblem,
  validateImageFile,
  voiceUploadProblem,
  AttachmentUploadError,
  COPILOT_IMAGE_MAX_BYTES,
} from "./copilotAttachments";

describe("validateImageFile", () => {
  it.each(["image/jpeg", "image/png", "image/webp"])("aceita %s até 5 MB", (type) => {
    expect(validateImageFile({ type, size: COPILOT_IMAGE_MAX_BYTES })).toBeNull();
  });

  it.each(["image/gif", "image/heic", "application/pdf", ""])("recusa o tipo %j", (type) => {
    expect(validateImageFile({ type, size: 10 })?.message).toContain("não é aceito");
  });

  it("recusa acima de 5 MB", () => {
    expect(validateImageFile({ type: "image/png", size: COPILOT_IMAGE_MAX_BYTES + 1 })?.message).toContain("5 MB");
  });
});

describe("transcriptionProblem", () => {
  it.each([
    ["empty", "nenhuma fala", false],
    ["too_large", "grande demais", false],
    ["bad_type", "formato", false],
    ["not_found", "Grave de novo", false],
    ["unavailable", "indisponível", true],
    ["rate_limited", "limite de uso", true],
    ["failed", "Não foi possível transcrever", true],
  ] as const)("%s", (status, text, retry) => {
    const problem = transcriptionProblem(status);
    expect(problem.message).toContain(text);
    expect(problem.retry).toBe(retry);
  });
});

describe("imageSendProblem", () => {
  it.each([
    ["attachment_too_large", "5 MB", false],
    ["attachment_bad_type", "não é aceito", false],
    ["attachment_not_found", "se perdeu", true],
    ["vision_disabled", "Configurações → IA", false],
    ["attachment_rate_limited", "limite de anexos", false],
    ["attachment_failed", "Não foi possível ler a imagem", true],
  ])("%s", (code, text, retry) => {
    const problem = imageSendProblem(code, "texto do servidor");
    expect(isAttachmentErrorCode(code)).toBe(true);
    expect(problem.message).toContain(text);
    expect(problem.retry).toBe(retry);
  });

  it("só a leitura desligada aponta para as configurações", () => {
    expect(imageSendProblem("vision_disabled").settings).toBe(true);
    expect(imageSendProblem("attachment_failed").settings).toBeUndefined();
  });

  it("sem código conhecido vale o texto do servidor, com nova tentativa", () => {
    expect(imageSendProblem(undefined, "O limite de gasto da IA foi atingido.")).toEqual({
      message: "O limite de gasto da IA foi atingido.",
      retry: true,
    });
    expect(imageSendProblem("outro").message).toBe("Não foi possível enviar a imagem.");
  });
});

describe("voiceUploadProblem", () => {
  it("falha do servidor no upload usa a frase traduzida da tela, não o texto dele", () => {
    const problem = voiceUploadProblem(new AttachmentUploadError("attachment_failed", "texto do servidor"));
    expect(problem).toEqual(transcriptionProblem("failed"));
  });
});

describe("upload recusado pela conta (403)", () => {
  it.each([
    ["ai_disabled", "Configurações → Recursos da IA", true],
    ["copilot_disabled", "Copiloto está desligado nesta conta", false],
    ["spend_cap", "limite de gasto da IA desta conta foi atingido", false],
  ])("%s: mesma frase para voz e imagem, sem nova tentativa", (code, text, settings) => {
    const voice = voiceUploadProblem(new AttachmentUploadError(code, undefined));
    expect(voice.message).toContain(text);
    expect(voice.retry).toBe(false);
    expect(voice.settings === true).toBe(settings);
    expect(imageSendProblem(code)).toEqual(voice);
  });

  it.each([undefined, "outro"])("sem código conhecido (%s) fica a falha genérica, com nova tentativa", (code) => {
    expect(voiceUploadProblem(new AttachmentUploadError(code, undefined))).toEqual(transcriptionProblem("failed"));
    expect(imageSendProblem(code)).toEqual({ message: "Não foi possível enviar a imagem.", retry: true });
  });
});

describe("appendTranscript", () => {
  it("acrescenta ao que já foi digitado", () => {
    expect(appendTranscript("", " olá ")).toBe("olá");
    expect(appendTranscript("Sobre a Marta: ", "ligar amanhã")).toBe("Sobre a Marta: ligar amanhã");
    expect(appendTranscript("fica", "  ")).toBe("fica");
  });
});
