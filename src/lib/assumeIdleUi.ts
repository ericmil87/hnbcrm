/**
 * Screen rules for "the AI takes back a conversation the person left unanswered" (backend: `convex/lib/assumeIdle.ts`).
 * The server sends `aiAutoReturnAt` only while a return is scheduled; without it the UI stays as it was.
 */
import { t } from "@lingui/core/macro";
import { formatDate, formatDayMonth, formatTime } from "@/lib/format";

/** Values accepted by `aiSettings.setHumanHold`; `null` = never. */
export type AssumeIdle = 60 | 240 | 720 | 1440 | null;

const NEVER = "never";
const VALUES: readonly AssumeIdle[] = [null, 60, 240, 720, 1440];

export function assumeIdleToValue(minutes: number | null | undefined): string {
  // A value the server does not accept counts as never there too.
  return minutes != null && VALUES.includes(minutes as AssumeIdle) ? String(minutes) : NEVER;
}

export function assumeIdleFromValue(value: string): AssumeIdle {
  return VALUES.find((v) => String(v) === value) ?? null;
}

export function assumeIdleOptions(): { value: string; label: string }[] {
  return [
    { value: NEVER, label: t`Nunca` },
    { value: "60", label: t`1 hora` },
    { value: "240", label: t`4 horas` },
    { value: "720", label: t`12 horas` },
    { value: "1440", label: t`24 horas` },
  ];
}

/** The scheduled return still ahead of `now`, or `null`. */
export function autoReturnAtOf(conversation: { aiAutoReturnAt?: number | null }, now: number): number | null {
  const at = conversation.aiAutoReturnAt;
  return at != null && at > now ? at : null;
}

/** The line under the header and in the AI menu; the date only when it is not today. */
export function autoReturnSentence(at: number, now: number): string {
  const hora = formatTime(at);
  if (formatDate(at) === formatDate(now)) return t`Volta para a IA às ${hora} se ninguém responder`;
  const dia = formatDayMonth(at);
  return t`Volta para a IA em ${dia} às ${hora} se ninguém responder`;
}

/** Label of the AI icon in the conversation list: the icon alone says the AI is off. */
export function autoReturnListLabel(at: number, now: number): string {
  const frase = autoReturnSentence(at, now);
  return t`IA pausada. ${frase}`;
}
