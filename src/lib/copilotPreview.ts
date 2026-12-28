/**
 * How the Copilot confirmation card reads `pendingActions.preview`
 * (contract in `docs/architecture/ai-copilot.md`).
 */

export type PreviewKind = "config" | "message" | "plain";

const CONFIG_TOOLS = new Set([
  "updateAttendantKnowledge",
  "updateAttendantPersona",
  "setAttendantMode",
  "setAttendantHours",
  "setFollowUpSettings",
  "setAiFeatures",
  "setHandoffRules",
]);

const MESSAGE_TOOLS = new Set(["sendCustomerReply", "sendGroupMessage", "instructAttendant"]);

export function previewKindOf(tool: string): PreviewKind {
  if (CONFIG_TOOLS.has(tool)) return "config";
  if (MESSAGE_TOOLS.has(tool)) return "message";
  return "plain";
}

/** Header and literal body are separated by the FIRST blank line. */
export function splitMessagePreview(preview: string): { header: string; body: string | null } {
  const at = preview.indexOf("\n\n");
  if (at === -1) return { header: preview, body: null };
  return { header: preview.slice(0, at), body: preview.slice(at + 2) };
}

/** Lines shown while the card is collapsed. */
export const COLLAPSED_LINES = 15;

/** About what fits in one line of the card on a 375 px screen. */
const CHARS_PER_LINE = 40;

export function estimateVisualLines(text: string): number {
  return text
    .split("\n")
    .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / CHARS_PER_LINE)), 0);
}
