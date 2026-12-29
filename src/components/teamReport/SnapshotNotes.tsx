import { t } from "@lingui/core/macro";
import { phraseByGender, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import { formatCount } from "@/lib/format";
import type { TeamSnapshot } from "@/lib/teamSnapshotView";

type Truncated = TeamSnapshot["truncated"];

/**
 * Um aviso por tipo de corte de leitura. `openRead` é quantos abertos foram lidos na conta toda:
 * serve de "mais de N" sem repetir no front o teto do servidor. Na ficha não se sabe de quem são os
 * que ficaram de fora, então o aviso não dá número.
 */
export function truncationNotes(truncated: Truncated, labels: ResolvedLabels, openRead?: number): string[] {
  const contacts = labels.contact.many;
  const notes: string[] = [];
  if (truncated.leads) {
    if (openRead === undefined) {
      notes.push(t`Há mais ${contacts} do que dá para contar de uma vez: os totais aqui contam só uma parte.`);
    } else {
      const total = formatCount(openRead);
      notes.push(
        phraseByGender(labels.contact, {
          m: t`Esta conta tem mais de ${total} ${contacts} abertos; os totais aqui contam só uma parte.`,
          f: t`Esta conta tem mais de ${total} ${contacts} abertas; os totais aqui contam só uma parte.`,
        })
      );
    }
  }
  if (truncated.contacts) {
    notes.push(t`Há contatos demais marcados como "não é cliente": alguns podem estar contados aqui.`);
  }
  if (truncated.people) {
    notes.push(t`Há pessoas ou números conectados demais para ler de uma vez: a divisão por pessoa pode estar incompleta.`);
  }
  if (truncated.waiting) {
    notes.push(t`Há mais conversas esperando do que dá para contar de uma vez: as esperas aqui são só uma parte.`);
  }
  if (truncated.waitingOld) {
    notes.push(t`Há mais esperas de mais de 48 h do que dá para contar de uma vez: aqui está só uma parte.`);
  }
  if (truncated.tasks) {
    notes.push(t`Há tarefas atrasadas demais para ler de uma vez: o sinal de + marca onde há mais.`);
  }
  return notes;
}

export function SnapshotNotes({ notes, className }: { notes: readonly string[]; className?: string }) {
  if (notes.length === 0) return null;
  return (
    <ul role="note" className={className}>
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}
