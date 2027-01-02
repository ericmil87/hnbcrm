// @vitest-environment node
/**
 * v0.78.1 guards read from the source: the period filter of listLeads goes
 * through `by_organization_and_created` (never `.filter` on the query), and
 * only the Telegram path sends a vocabulary prompt to Whisper.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const src = (f: string) => readFileSync(path.join(__dirname, f), "utf8");

describe("v0.78.1 — fontes", () => {
  test("listLeads por período usa o índice by_organization_and_created, sem .filter na query", () => {
    const copilot = src("copilot.ts");
    const body = copilot.slice(copilot.indexOf("async function listLeadsTool("), copilot.indexOf("function leadRow("));
    expect(body).toContain('withIndex("by_organization_and_created"');
    expect(body).not.toMatch(/\.filter\(\s*\(?q\b/);
  });

  test("só a voz do membro passa prompt ao Whisper; o inbound e o onboarding não", () => {
    const transcription = src("transcription.ts");
    const calls = [...transcription.matchAll(/callWhisper\(([^)]*)\)/g)]
      .map((m) => m[1]!)
      .filter((c) => !c.includes("serviceUrl: string"));
    // runEngines (prompt vindo do pedido) + internalTranscribeStoredAudio (sem prompt).
    expect(calls).toHaveLength(2);
    expect(calls.filter((c) => c.includes("prompt"))).toEqual([
      "serviceUrl!, serviceToken, audioUrl, { timeoutMs, prompt: req.prompt }",
    ]);
    // O pedido do áudio de conversa (runTranscription → runEngines) nunca leva prompt.
    const inbound = transcription.slice(
      transcription.indexOf("async function runTranscription("),
      transcription.indexOf("type EngineRequest")
    );
    expect(inbound).toContain("runEngines(");
    expect(inbound).not.toContain("prompt");
    expect(src("telegramCopilot.ts")).toMatch(/internalTranscribeMemberVoice,\s*\{[^}]*prompt: voicePrompt\(/);
  });
});
