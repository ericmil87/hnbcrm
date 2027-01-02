/**
 * v0.78.1: Whisper vocabulary for a MEMBER's voice to the Copilot, Telegram and
 * panel (PROD: "leads" was heard as "líderes"). Plus the org name and the
 * member's first name. Local Whisper only; never used for customer audio.
 */
export const VOICE_VOCABULARY = [
  "HNBCRM", "CRM", "leads", "lead", "funil", "etapa", "repasse", "Copiloto", "Atendente", "WhatsApp", "Telegram",
  "Pix", "follow-up", "tarefa", "pipeline", "Maracaípe", "Porto de Galinhas",
];

export function voicePrompt(orgName: string, memberName: string | undefined): string {
  const first = memberName?.trim().split(/\s+/)[0];
  return [...VOICE_VOCABULARY, orgName, ...(first ? [first] : [])].filter(Boolean).join(", ");
}
