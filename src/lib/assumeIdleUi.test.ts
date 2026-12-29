import { describe, expect, it } from "vitest";
import { ASSUME_IDLE_MINUTES } from "../../convex/lib/assumeIdle";
import {
  assumeIdleFromValue,
  assumeIdleOptions,
  assumeIdleToValue,
  autoReturnAtOf,
  autoReturnListLabel,
  autoReturnSentence,
} from "./assumeIdleUi";
import { formatDayMonth, formatTime } from "./format";

// Local-time constructor: "today" is a calendar day in the viewer's time zone.
const NOW = new Date(2026, 11, 29, 14, 0).getTime();
const LATER = new Date(2026, 11, 29, 18, 0).getTime();
const TOMORROW = new Date(2026, 11, 30, 9, 0).getTime();

describe("opções da volta à IA", () => {
  it("oferece 'Nunca' e exatamente os valores que o servidor aceita", () => {
    const options = assumeIdleOptions();
    expect(options.map((o) => o.label)).toEqual(["Nunca", "1 hora", "4 horas", "12 horas", "24 horas"]);
    expect(options.slice(1).map((o) => assumeIdleFromValue(o.value))).toEqual([...ASSUME_IDLE_MINUTES]);
    for (const option of options) {
      expect(assumeIdleToValue(assumeIdleFromValue(option.value))).toBe(option.value);
    }
  });

  it("ausente ou desconhecido é 'Nunca'", () => {
    expect(assumeIdleFromValue("never")).toBeNull();
    for (const value of [undefined, null, 30]) expect(assumeIdleToValue(value)).toBe("never");
  });
});

describe("volta agendada", () => {
  it("só vale enquanto o instante está no futuro", () => {
    expect(autoReturnAtOf({}, NOW)).toBeNull();
    expect(autoReturnAtOf({ aiAutoReturnAt: LATER }, NOW)).toBe(LATER);
    expect(autoReturnAtOf({ aiAutoReturnAt: LATER }, LATER)).toBeNull();
  });

  it("hoje mostra só a hora; outro dia mostra também a data", () => {
    expect(autoReturnSentence(LATER, NOW)).toBe(`Volta para a IA às ${formatTime(LATER)} se ninguém responder`);
    expect(autoReturnSentence(TOMORROW, NOW)).toBe(
      `Volta para a IA em ${formatDayMonth(TOMORROW)} às ${formatTime(TOMORROW)} se ninguém responder`,
    );
    expect(formatDayMonth(TOMORROW)).toBe("30/12");
  });

  it("na lista diz também que a IA está pausada", () => {
    expect(autoReturnListLabel(LATER, NOW)).toBe(
      `IA pausada. Volta para a IA às ${formatTime(LATER)} se ninguém responder`,
    );
  });
});
