/** Select of "Quando a equipe responde" (values accepted by `aiSettings.setHumanHold`). */
import { t } from "@lingui/core/macro";

export type ReplyHold = 15 | 30 | 60 | 120 | "until_returned" | null;

const OFF = "off";
const VALUES: readonly ReplyHold[] = [null, 15, 30, 60, 120, "until_returned"];

export function replyHoldToValue(hold: number | "until_returned" | null | undefined): string {
  // A value the server does not accept counts as off there too.
  return hold != null && VALUES.includes(hold as ReplyHold) ? String(hold) : OFF;
}

export function replyHoldFromValue(value: string): ReplyHold {
  return VALUES.find((v) => String(v) === value) ?? null;
}

export function replyHoldOptions(): { value: string; label: string }[] {
  return [
    { value: OFF, label: t`Não esperar (como hoje)` },
    { value: "15", label: t`15 min` },
    { value: "30", label: t`30 min (recomendado)` },
    { value: "60", label: t`1 h` },
    { value: "120", label: t`2 h` },
    { value: "until_returned", label: t`Até alguém devolver` },
  ];
}
