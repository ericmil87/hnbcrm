/**
 * Grupo (mesmo `partyKey`) no detalhe e na remarcação: regras PURAS sobre `getAppointment.party`
 * (`size` = membros ativos incluindo este; `siblings` = os outros ativos que o leitor vê, titular primeiro).
 */
import { zonedTimeLabel } from "./agendaZone";
import { BOOKING_COPY, DETAIL_COPY } from "./bookingCopy";
import { fillVocab } from "./agendaCopy";

export interface PartyView {
  size: number;
  siblings: ReadonlyArray<{ _id: string; shortName?: string; startTime: number; status: string; isTitular: boolean }>;
}

const t = BOOKING_COPY.review;

/**
 * Aviso da revisão ao remarcar UM membro: "Só o horário de X muda. Os outros 2 do grupo continuam às 18:00."
 * A hora só é citada quando TODOS os outros são conhecidos (o leitor vê todos) e têm a mesma hora; senão, sem hora.
 * Sem `party` (ainda carregando, ou sem a informação): frase geral, sem número nem hora. Grupo de um só: `null`.
 */
export function partyRescheduleNote(party: PartyView | undefined, name: string, tz: string): string {
  if (!party) return fillVocab(t.partyNoteUnknown, { nome: name });
  const others = party.size - 1;
  if (others < 1) return "";
  const times = new Set(party.siblings.map((s) => zonedTimeLabel(s.startTime, tz)));
  const sameTime = party.siblings.length === others && times.size === 1 ? [...times][0] : null;
  const who = others === 1 ? t.partyOtherOne : fillVocab(t.partyOtherMany, { n: others });
  const verb = sameTime ? (others === 1 ? t.partyKeepsAt : t.partyKeepAt) : others === 1 ? t.partyKeepsAsIs : t.partyKeepAsIs;
  return `${fillVocab(t.partyOnlyThis, { nome: name })} ${who} ${fillVocab(verb, { hora: sameTime ?? "" })}`.trim();
}

/** "Grupo de 3" (o número é o do servidor, mesmo com irmãos que o leitor não vê). `null` se não é grupo. */
export function partyHeading(party: PartyView | undefined): string | null {
  return party && party.size > 1 ? fillVocab(DETAIL_COPY.party.heading, { n: party.size }) : null;
}
