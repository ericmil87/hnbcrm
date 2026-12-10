/**
 * Varredura numérica PERMANENTE das janelas do lembrete (puro, sem banco): para cada horário (00:00 a 23:30, passo 30 min) x
 * "N horas antes" (desligado, 2..12) x véspera (desligada, 08:00, 10:00, 20:00) x minuto da passada horária
 * (:00 :05 :30 :46 :59) x fuso/dia (São Paulo; New York nos dias de início e fim do horário de verão), simula as passadas
 * horárias dos 2 dias anteriores até o horário com as MESMAS peças do envio (`reminderWindows`, `hoursBeforeTimingOk`,
 * `otherReminderBlocks`, `reminderMoment`) e confere:
 *  (a) todo horário elegível recebe >= 1 lembrete;  (b) nunca 2 no mesmo dia civil local;
 *  (c) nunca fora de 08:00-21:00 locais;           (d) nunca com menos de 15 min de antecedência.
 * Elegível = tem algum tipo ligado (agendamento marcado com folga, antes de qualquer momento de lembrete).
 * EXCEÇÃO EXPLÍCITA a (a), fora desta varredura (depende de banco, não de janela): aviso de mudança DESTE agendamento ENVIADO há
 * menos de `RECENT_CHANGE_NOTICE_MS` (3 h) pula o lembrete com `recent_change_notice` (duas mensagens automáticas seguidas não);
 * coberto em `schedReminder.test.ts`. Aqui não há aviso de mudança: todo elegível segue recebendo.
 */
import { describe, expect, test } from "vitest";
import {
  hoursBeforeTimingOk,
  HOURS_BEFORE_MIN_LEAD_MS,
  isActiveHour,
  otherReminderBlocks,
  reminderMoment,
  reminderWindows,
  type ReminderKind,
} from "./schedReminder";
import { addLocalDays, atLocalMinutes, localDateOf, minutesOfDay } from "./schedTime";

const HOUR = 3_600_000;
const MIN = 60_000;

type Scenario = { tz: string; date: string; label: string };
const SCENARIOS: Scenario[] = [
  { tz: "America/Sao_Paulo", date: "2026-06-13", label: "SP" },
  { tz: "America/New_York", date: "2026-03-08", label: "NY início do horário de verão" },
  { tz: "America/New_York", date: "2026-11-01", label: "NY fim do horário de verão" },
];

/** Passadas horárias no minuto `mm` (de cada hora), do início do dia civil anterior ao anterior até o horário. */
function* passes(start: number, tz: string, mm: number): Generator<number> {
  const from = atLocalMinutes(addLocalDays(localDateOf(start, tz), -2), 0, tz);
  // Alinha ao minuto `mm` da hora cheia (fusos de hora inteira: o minuto local é o mesmo do UTC).
  let t = from - (from % HOUR) + mm * MIN;
  if (t < from) t += HOUR;
  for (; t < start; t += HOUR) yield t;
}

/** As janelas não dependem do horário: memoiza por (fuso, passada, N, véspera) (a varredura ficaria lenta com `Intl`). */
const windowsMemo = new Map<string, ReturnType<typeof reminderWindows>>();
function windowsAt(now: number, tz: string, n: number | undefined, vesperaMin: number | undefined) {
  const key = `${tz}|${now}|${n ?? "-"}|${vesperaMin ?? "-"}`;
  let w = windowsMemo.get(key);
  if (!w) {
    w = reminderWindows({ now, tz, dayBefore: vesperaMin !== undefined, dayBeforeAtMin: vesperaMin ?? 600, hoursBefore: n });
    windowsMemo.set(key, w);
  }
  return w;
}

function simulate(args: { start: number; tz: string; mm: number; n: number | undefined; vesperaMin: number | undefined }) {
  const { start, tz, mm, n, vesperaMin } = args;
  const sent: Array<{ at: number; kind: ReminderKind }> = [];
  /** Tipo com LINHA gravada (enviado ou barrado): como no envio real, a chave de idempotência encerra aquele tipo. */
  const done = new Set<ReminderKind>();
  /** Só os ENVIADOS: é o que `otherReminderBlocks` lê no envio real (`other.status === "sent"`). */
  const sentKinds = new Set<ReminderKind>();
  for (const now of passes(start, tz, mm)) {
    const windows = windowsAt(now, tz, n, vesperaMin);
    for (const w of windows) {
      if (start < w.from || start > w.to || done.has(w.kind)) continue;
      const other: ReminderKind = w.kind === "day_before" ? "hours_before" : "day_before";
      // Barrado (`already_reminded`/`quiet_hours`): o envio real grava a linha `skipped` e o tipo termina ali.
      if (otherReminderBlocks({ kind: w.kind, otherSent: sentKinds.has(other), now, startTime: start, tz })) {
        done.add(w.kind);
        continue;
      }
      const moment = reminderMoment({ kind: w.kind, startTime: start, tz, dayBeforeAtMin: vesperaMin ?? 600, hoursBefore: n });
      if (w.kind === "hours_before" && !hoursBeforeTimingOk({ mode: w.mode, moment, tz })) {
        done.add(w.kind);
        continue;
      }
      done.add(w.kind);
      sentKinds.add(w.kind);
      sent.push({ at: now, kind: w.kind });
    }
  }
  return sent;
}

describe("varredura das janelas do lembrete (invariantes)", () => {
  test("(a) elegível recebe >= 1; (b) nunca 2 no mesmo dia local; (c) só 08-21 h; (d) >= 15 min de antecedência", () => {
    const problems: string[] = [];
    let cases = 0;
    for (const sc of SCENARIOS) {
      for (let m = 0; m < 24 * 60; m += 30) {
        const start = atLocalMinutes(sc.date, m, sc.tz);
        for (const n of [undefined, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
          for (const vesperaMin of [undefined, 480, 600, 1200]) {
            if (n === undefined && vesperaMin === undefined) continue;
            for (const mm of [0, 5, 30, 46, 59]) {
              cases++;
              const sent = simulate({ start, tz: sc.tz, mm, n, vesperaMin });
              const tag = `${sc.label} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")} N=${n ?? "-"} v=${vesperaMin ?? "-"} :${mm}`;
              if (sent.length === 0) problems.push(`(a) sem lembrete: ${tag}`);
              const days = sent.map((x) => localDateOf(x.at, sc.tz));
              if (new Set(days).size !== days.length) problems.push(`(b) dois no mesmo dia: ${tag}`);
              for (const x of sent) {
                if (!isActiveHour(x.at, sc.tz) || minutesOfDay(x.at, sc.tz) >= 1260) problems.push(`(c) fora de 08-21 h: ${tag}`);
                if (start - x.at < HOURS_BEFORE_MIN_LEAD_MS) problems.push(`(d) menos de 15 min: ${tag}`);
              }
              if (problems.length > 40) break;
            }
          }
        }
      }
    }
    expect(cases).toBeGreaterThan(30_000);
    expect(problems.slice(0, 40)).toEqual([]);
  }, 600_000);

  test("regressão: N=2, passada às :59, horário 09:00 sai na véspera às 20:59", () => {
    const tz = "America/Sao_Paulo";
    const start = atLocalMinutes("2026-06-13", 540, tz);
    const sent = simulate({ start, tz, mm: 59, n: 2, vesperaMin: undefined });
    expect(sent).toHaveLength(1);
    expect(minutesOfDay(sent[0].at, tz)).toBe(20 * 60 + 59);
  });

  test("barrado encerra o tipo (como a linha `skipped` do envio real): véspera enviada, 'horas antes' da noite barrado não sai de manhã", () => {
    // 09:00 com N=2 e véspera às 10:00: a véspera sai às 10:05 do dia anterior; a passada deslocada das 20:05 barra o
    // "horas antes" (`already_reminded`, grava a linha) e o tipo termina ali: a passada das 08:05 do dia NÃO manda outro.
    const tz = "America/Sao_Paulo";
    const start = atLocalMinutes("2026-06-13", 540, tz);
    const sent = simulate({ start, tz, mm: 5, n: 2, vesperaMin: 600 });
    expect(sent.map((x) => x.kind)).toEqual(["day_before"]);
    expect(minutesOfDay(sent[0].at, tz)).toBe(10 * 60 + 5);
  });
});
