// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import PO from "pofile";
import { i18n } from "@lingui/core";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import "@/i18n";
import { COPILOT_READ_TOOLS, COPILOT_WRITE_TOOLS } from "../../convex/lib/agentTools";
import { PROPOSAL_LABELS } from "../../convex/lib/copilotProposalState";
import { TOOL_LABELS, toolLabel } from "./copilotToolLabels";

const NAMES = [...COPILOT_READ_TOOLS, ...COPILOT_WRITE_TOOLS].map((tool) => tool.name);
/** Labelled before the tool exists in this branch. */
const NOT_IN_REGISTRY_YET = ["updateTask"];

function activate(locale: "es" | "en") {
  const po = PO.parse(readFileSync(`src/i18n/locales/${locale}/messages.po`, "utf8"));
  const messages: Record<string, string> = {};
  for (const item of po.items) {
    if (!item.obsolete && item.msgstr[0] && !item.msgctxt) messages[generateMessageId(item.msgid)] = item.msgstr[0];
  }
  i18n.loadAndActivate({ locale, messages });
  return messages;
}

afterEach(() => i18n.loadAndActivate({ locale: "pt-BR", messages: {} }));

describe("rótulos das ferramentas do Copiloto", () => {
  it("toda ferramenta do registro tem rótulo, e sobra só o que está na lista", () => {
    expect(NAMES.filter((name) => !(name in TOOL_LABELS))).toEqual([]);
    const extra = Object.keys(TOOL_LABELS).filter((name) => !NAMES.includes(name));
    expect(extra.filter((name) => !NOT_IN_REGISTRY_YET.includes(name))).toEqual([]);
  });

  it.each(["pt-BR", "es", "en"] as const)("nenhum rótulo vazio ou igual ao identificador (%s)", (locale) => {
    if (locale !== "pt-BR") activate(locale);
    const bad = Object.keys(TOOL_LABELS).filter((name) => {
      const { doing, done } = toolLabel(name);
      return [doing, done].some((text) => !text.trim() || text === name);
    });
    expect(bad).toEqual([]);
  });

  it.each(["es", "en"] as const)("todo rótulo está traduzido no catálogo (%s)", (locale) => {
    const texts = [...Object.keys(TOOL_LABELS), "desconhecida"].flatMap((name) => {
      const { doing, done } = toolLabel(name);
      return [doing, done];
    });
    const messages = activate(locale);
    expect(texts.filter((text) => !messages[generateMessageId(text)])).toEqual([]);
  });

  it("ferramenta desconhecida: texto genérico, nunca o identificador", () => {
    expect(toolLabel("ferramentaNova")).toEqual({ doing: "Executando uma ação", done: "Executou uma ação" });
    expect(toolLabel("constructor").done).toBe("Executou uma ação");
  });

  it("quem só cria proposta não diz que fez", () => {
    // These run at once on the web; a proposal exists for them only in the Telegram flow.
    const direct = ["instructAttendant", "regenerateAiReply", "acceptHandoff"];
    const claiming = [...PROPOSAL_LABELS.keys()].filter(
      (name) => !direct.includes(name) && !toolLabel(name).done.startsWith("Propôs ")
    );
    expect(claiming).toEqual([]);
  });
});
