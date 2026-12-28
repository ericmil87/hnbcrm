/**
 * How the Copilot confirmation card reads `pendingActions.preview`
 * (contract in `docs/architecture/ai-copilot.md`).
 */

export type PreviewKind = "config" | "message" | "plain";

/** Same as the write tools of `convex/lib/copilotConfigTools.ts` (the test compares them). */
export const CONFIG_TOOLS: ReadonlySet<string> = new Set([
  "updateAttendantKnowledge",
  "updateAttendantPersona",
  "setAttendantMode",
  "setAttendantHours",
  "setFollowUpSettings",
  "setAiFeatures",
  "setHandoffRules",
]);

/** Same as `MESSAGE_CARD_TOOLS` in `convex/lib/pendingPreview.ts` (the test compares them). */
export const MESSAGE_TOOLS: ReadonlySet<string> = new Set([
  "sendCustomerReply",
  "sendGroupMessage",
  "instructAttendant",
  "regenerateAiReply",
]);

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
