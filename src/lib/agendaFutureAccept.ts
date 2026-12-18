/**
 * Agenda v2 (B1): fluxo de ACEITE quando uma mudança de configuração afeta agendamentos futuros. PURO.
 *
 * O servidor não bloqueia nem cancela nada: sem `acceptFuture` ele devolve a contagem e não grava
 * (`upsertResource` -> `saved:false`; `archiveResource`/`archiveService` -> `changed:false` com
 * `futureAppointments > 0`). A tela mostra o aviso, o dono aceita e a MESMA chamada segue com
 * `acceptFuture: true`.
 */
import { t } from "@lingui/core/macro";

export type FutureAccept =
  | { type: "resourceEdit"; name: string; futureOutsideHours: number; overCapacityBy: number; futureWithoutSpot: number; inServiceKept: number; capped: boolean }
  | { type: "resourceArchive"; name: string; futureAppointments: number; servicesAffected: string[] }
  | { type: "serviceArchive"; name: string; futureAppointments: number; capped: boolean };

export interface FutureAcceptCopy {
  title: string;
  lines: string[];
  confirm: string;
}

const horarios = (n: number, capped: boolean) => {
  if (capped) return n === 1 ? t`pelo menos ${n} horário marcado` : t`pelo menos ${n} horários marcados`;
  return n === 1 ? t`${n} horário marcado` : t`${n} horários marcados`;
};

/** "N agendamentos ficarão sem lugar..." ("pelo menos N" quando a contagem foi cortada). */
export function withoutSpotLine(n: number, capped: boolean): string {
  if (n === 1 && !capped) return t`1 agendamento ficará sem lugar e irá para a fila de pendências; nada é cancelado e ninguém é avisado.`;
  return capped
    ? t`pelo menos ${n} agendamentos ficarão sem lugar e irão para a fila de pendências; nada é cancelado e ninguém é avisado.`
    : t`${n} agendamentos ficarão sem lugar e irão para a fila de pendências; nada é cancelado e ninguém é avisado.`;
}

/** Aviso mostrado DEPOIS de salvar uma redução de capacidade que soltou agendamentos (atalho para a fila). */
export function capacityExcessNotice(
  name: string,
  r: { saved: boolean; futureWithoutSpot: number; capped: boolean }
): { message: string; actionLabel: string; href: string } | null {
  if (!r.saved || r.futureWithoutSpot <= 0) return null;
  const n = r.futureWithoutSpot;
  const one = n === 1 && !r.capped;
  const message = one
    ? t`${n} agendamento ficou sem lugar e foi para a fila de pendências (${name}). Nada foi cancelado.`
    : r.capped
      ? t`Pelo menos ${n} agendamentos ficaram sem lugar e foram para a fila de pendências (${name}). Nada foi cancelado.`
      : t`${n} agendamentos ficaram sem lugar e foram para a fila de pendências (${name}). Nada foi cancelado.`;
  return {
    message,
    actionLabel: t`Ver pendências`,
    href: "/app/calendario?pendencias=1",
  };
}

export function futureAcceptCopy(a: FutureAccept): FutureAcceptCopy {
  const nothingCancelled = t`Nada é cancelado: os horários marcados continuam e você ajusta cada um na Agenda.`;
  const name = a.name;
  if (a.type === "resourceEdit") {
    const lines: string[] = [];
    if (a.futureOutsideHours > 0) {
      const quantos = horarios(a.futureOutsideHours, a.capped);
      lines.push(t`${quantos} ficam fora do novo horário de ${name}.`);
    }
    if (a.overCapacityBy > 0) {
      const by = a.overCapacityBy;
      lines.push(
        by === 1
          ? t`Em algum momento já há ${by} pessoa a mais do que ${name} comporta com a nova capacidade.`
          : t`Em algum momento já há ${by} pessoas a mais do que ${name} comporta com a nova capacidade.`
      );
    }
    if (a.futureWithoutSpot > 0) {
      lines.push(withoutSpotLine(a.futureWithoutSpot, a.capped));
      lines.push(t`Os mais antigos mantêm a vaga; os que passam da nova capacidade vão para a fila de pendências para você remarcar ou escolher outro lugar.`);
    } else {
      lines.push(nothingCancelled);
    }
    if (a.inServiceKept > 0) {
      const kept = a.inServiceKept;
      lines.push(
        kept === 1
          ? t`1 atendimento em andamento continua até terminar.`
          : t`${kept} atendimentos em andamento continuam até terminar.`
      );
    }
    return { title: t`Isto afeta horários já marcados`, lines, confirm: t`Salvar mesmo assim` };
  }
  if (a.type === "resourceArchive") {
    const quantos = horarios(a.futureAppointments, false);
    const lines = [
      t`${name} tem ${quantos}. Eles continuam, mas ninguém novo poderá marcar nesse lugar.`,
    ];
    if (a.servicesAffected.length > 0) {
      const services = a.servicesAffected.join(", ");
      lines.push(t`Só funcionam com ${name} e deixam de poder ser marcados: ${services}.`);
    }
    lines.push(nothingCancelled);
    return { title: t`Arquivar ${name}?`, lines, confirm: t`Arquivar mesmo assim` };
  }
  const quantos = horarios(a.futureAppointments, a.capped);
  return {
    title: t`Arquivar ${name}?`,
    lines: [
      t`Há ${quantos} deste serviço. Eles continuam, mas ninguém novo poderá marcá-lo.`,
      nothingCancelled,
    ],
    confirm: t`Arquivar mesmo assim`,
  };
}

/** Mensagens de `upsertResource` que pedem aceite. */
export function resourceEditAccept(
  name: string,
  r: { saved: boolean; futureOutsideHours: number; overCapacityBy: number; futureWithoutSpot: number; inServiceKept: number; capped: boolean }
): FutureAccept | null {
  if (r.saved) return null;
  return {
    type: "resourceEdit",
    name,
    futureOutsideHours: r.futureOutsideHours,
    overCapacityBy: r.overCapacityBy,
    futureWithoutSpot: r.futureWithoutSpot,
    inServiceKept: r.inServiceKept,
    capped: r.capped,
  };
}

export function resourceArchiveAccept(
  name: string,
  r: { changed: boolean; futureAppointments: number; servicesAffected: string[] }
): FutureAccept | null {
  if (r.changed || r.futureAppointments <= 0) return null;
  return { type: "resourceArchive", name, futureAppointments: r.futureAppointments, servicesAffected: r.servicesAffected };
}

export function serviceArchiveAccept(
  name: string,
  r: { changed: boolean; futureAppointments: number; futureAppointmentsCapped: boolean }
): FutureAccept | null {
  if (r.changed || r.futureAppointments <= 0) return null;
  return { type: "serviceArchive", name, futureAppointments: r.futureAppointments, capped: r.futureAppointmentsCapped };
}

/**
 * Executa a chamada; se o servidor pedir aceite, pergunta (`ask`) e repete com `acceptFuture: true`.
 * Recusar o aviso encerra sem gravar. Só uma repetição: o aceite vale para esta chamada.
 */
export async function runWithFutureAccept<T>(
  run: (acceptFuture: boolean) => Promise<T>,
  needsAccept: (result: T) => FutureAccept | null,
  ask: (info: FutureAccept) => Promise<boolean>
): Promise<{ done: true; result: T } | { done: false }> {
  const first = await run(false);
  const info = needsAccept(first);
  if (!info) return { done: true, result: first };
  if (!(await ask(info))) return { done: false };
  return { done: true, result: await run(true) };
}
