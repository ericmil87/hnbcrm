import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";

/**
 * "Um dia com o HNBCRM" (S7b): cenas de exemplo, assumidas como tal na seção
 * (uma linha discreta no fim), sem selo por item. Não são depoimento nem
 * métrica: nenhuma pessoa, marca ou número de cliente aparece aqui. A regra de
 * produção de depoimentos e logos continua em `socialProof.ts`.
 *
 * Princípio do produto: IA e pessoas no mesmo time. A IA nunca confirma
 * pagamento sozinha; quem decide é a equipe.
 */
export type MomentActor = "ia" | "equipe" | "ia-equipe";

export type MomentIcon = "sun" | "message" | "receipt" | "copilot" | "moon";

export interface DayMoment {
  id: string;
  /** Horário de exemplo, `HH:MM`. */
  time: string;
  icon: MomentIcon;
  title: string;
  text: string;
  actor: MomentActor;
}

export const ACTOR_LABEL: Record<MomentActor, string> = defineCopy(() => ({
  ia: t`IA`,
  equipe: t`Equipe`,
  "ia-equipe": t`IA + equipe`,
}));

export const DAY_IN_THE_LIFE: readonly DayMoment[] = defineCopy(() => [
  {
    id: "mensagem-do-dia",
    time: "07:30",
    icon: "sun",
    title: t`A mensagem do dia sai no grupo`,
    text: t`A IA escreve, a equipe aprova no celular e ela é publicada na hora certa.`,
    actor: "ia-equipe",
  },
  {
    id: "pergunta-sabado",
    time: "10:12",
    icon: "message",
    title: t`Cliente pergunta se abre no sábado`,
    text: t`O Atendente sugere a resposta com o horário certo. A recepção aprova com um toque.`,
    actor: "ia-equipe",
  },
  {
    id: "comprovante-pix",
    time: "13:40",
    icon: "receipt",
    title: t`Chega um comprovante de Pix por foto`,
    text: t`A IA lê o valor e chama a equipe. Quem confirma o pagamento é uma pessoa, nunca a IA.`,
    actor: "ia-equipe",
  },
  {
    id: "resumo-do-dia",
    time: "18:05",
    icon: "copilot",
    title: t`O Copiloto resume o dia`,
    text: t`Ele lista as conversas e cria a tarefa de ligar para quem pediu preço.`,
    actor: "ia",
  },
  {
    id: "audio-noite",
    time: "23:14",
    icon: "moon",
    title: t`Cliente manda áudio fora do horário`,
    text: t`A IA responde e deixa o agendamento anotado. De manhã, a equipe confirma.`,
    actor: "ia-equipe",
  },
]);
