// @vitest-environment node
/**
 * Teste de BUILD: a voz de um membro ao Copiloto é transcrita só pela porta
 * `transcription.internalTranscribeMemberVoice` (roteamento, LGPD e orçamento
 * da Groq num lugar só). Um caminho novo (ex.: painel) entra em
 * `MEMBER_PORT_CALLERS`, nunca chama o Whisper/Groq direto.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const OWNER = "transcription.ts";
const MEMBER_PORT_CALLERS = ["copilotAttachments.ts", "telegramCopilot.ts"];
/** Áudio do usuário no `/comecar`: não é voz ao Copiloto, só Whisper local. */
const STORED_AUDIO_CALLERS = ["lib/onboardingTurn.ts"];

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts")) acc.push(p);
  }
  return acc;
}

const files = walk(CONVEX_DIR).map((abs) => ({
  rel: path.relative(CONVEX_DIR, abs).split(path.sep).join("/"),
  src: readFileSync(abs, "utf8"),
}));
const using = (re: RegExp) => files.filter((f) => re.test(f.src)).map((f) => f.rel).sort();

describe("porta única da voz do membro", () => {
  test("quem chama a porta está na lista", () => {
    expect(using(/internal\.transcription\.internalTranscribeMemberVoice\b/)).toEqual(MEMBER_PORT_CALLERS);
  });

  test("a transcrição avulsa (sem roteamento) só atende o onboarding", () => {
    expect(using(/internal\.transcription\.internalTranscribeStoredAudio\b/)).toEqual(STORED_AUDIO_CALLERS);
  });

  test("Copiloto e Telegram não falam com os motores por fora", () => {
    const callers = files.filter((f) => /^(copilot|telegram|lib\/copilot|lib\/telegram)/.test(f.rel));
    expect(callers.length).toBeGreaterThan(5);
    for (const f of callers) {
      expect(f.src, f.rel).not.toMatch(/internalTranscribeStoredAudio|GROQ_TRANSCRIPTIONS_URL|api\.groq\.com|\/transcribe\b|GROQ_API_KEY/);
    }
  });

  test("o POST aos motores existe só na dona (e na sonda de ops da Groq)", () => {
    expect(using(/\}\/transcribe`/)).toEqual([OWNER]);
    expect(using(/fetch\(GROQ_TRANSCRIPTIONS_URL/)).toEqual(["opsTranscription.ts", OWNER]);
  });
});
