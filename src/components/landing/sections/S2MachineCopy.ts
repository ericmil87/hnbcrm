/**
 * Textos e passos da cena S2 (A máquina funcionando), literais da copy aprovada.
 * O preço da cena é o do serviço fictício do cliente fictício, não do HNBCRM.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { SceneStep } from "../kit";

export const machineEyebrow = () => t`Veja acontecendo`;
export const machineTitle = () => t`A máquina funcionando, às 23h14`;
export const machineSubtitle = () => t`Um cliente manda áudio. A IA entende, responde e move o lead no Funil. Você só entra quando importa.`;
export const machineCaption = () =>
  t`Cena ilustrativa, com o Atendente no modo automático. Ele começa em modo sugestão, e você libera o automático quando quiser.`;
export const machineLabel = () => t`Cena ilustrativa: a máquina funcionando`;
export const machineDescription = () => t`Cena ilustrativa: às 23h14 uma cliente manda áudio perguntando horário e preço. A IA transcreve, responde, e o lead passa de Novo para Agendado no Funil. A dona recebe um aviso no celular, assume a conversa e manda o Pix. O Copiloto resume os leads quentes do dia.`;

export const MACHINE_PANELS = defineCopy(() => [
  { id: "conversa", title: t`Conversa`, badge: "WhatsApp" },
  { id: "funil", title: t`Funil`, badge: t`Atualiza sozinho` },
  { id: "voce", title: t`Você`, badge: t`No celular` },
] as const);

export const MACHINE_FUNNEL_COLUMNS = defineCopy(() => [
  { id: "novo", title: t`Novo` },
  { id: "interessado", title: t`Interessado` },
  { id: "agendado", title: t`Agendado` },
] as const);

/** Leads parados no Funil (os mesmos que o Copiloto cita no resumo). Aparecem a partir de `md`. */
export const MACHINE_FUNNEL_CARDS = defineCopy(() => [
  { id: "ingrid", title: "Ingrid", subtitle: t`voltou a falar`, stageId: "novo" },
  { id: "paulo", title: "Paulo", subtitle: t`valor do pacote`, stageId: "interessado" },
] as const);

/**
 * ~24 s por volta. `saida` é o último passo: com movimento a cena esmaece e
 * recomeça; com movimento reduzido é nele que a cena fica parada (estado final).
 */
export const MACHINE_STEPS: readonly SceneStep[] = [
  { id: "inicio", duration: 700 },
  { id: "audio", duration: 1700 },
  { id: "transcricao", duration: 1900 },
  { id: "digitando", duration: 1300 },
  { id: "resposta", duration: 2200 },
  { id: "cliente-ok", duration: 1500 },
  { id: "digitando-2", duration: 1000 },
  { id: "ia-ok", duration: 1500 },
  { id: "agendado", duration: 1800 },
  { id: "aviso", duration: 2200 },
  { id: "toque", duration: 500 },
  { id: "equipe", duration: 2600 },
  { id: "resumo", duration: 4000 },
  { id: "saida", duration: 600 },
];

/** Capítulos da história (indicador no cabeçalho da cena); `from` = passo em que o capítulo começa. */
export const MACHINE_CHAPTERS = defineCopy(() => [
  { id: "cliente", label: t`Cliente chama`, from: "audio" },
  { id: "ia", label: t`IA responde`, from: "digitando" },
  { id: "funil", label: t`Funil anda`, from: "agendado" },
  { id: "voce", label: t`Você entra`, from: "aviso" },
] as const);

export const machineBadge = () => t`Cena ilustrativa`;

export const machineTranscript = () => t`Oi, vocês têm horário no sábado? Queria saber o valor da limpeza de pele.`;

/** Falas e rótulos da cena (nomes fictícios; o preço é do serviço fictício da cliente). */
export const MACHINE_TEXT = defineCopy(() => ({
  customerName: "Marina",
  dateSeparator: t`Hoje`,
  audioDuration: "0:14",
  aiLabel: t`Atendente IA`,
  aiPrice: t`Oi, Marina! Sábado temos às 9h e às 10h30. A limpeza de pele sai por R$ 180. Qual horário você prefere?`,
  customerOk: t`Fechado, 10h30!`,
  aiOk: t`Anotei 10h30. A equipe confirma com você amanhã cedo.`,
  funnelCardTitle: "Marina",
  funnelCardSubtitle: t`limpeza de pele`,
  notificationTitle: t`Marina quer fechar. Assumir?`,
  notificationLater: t`Depois`,
  notificationTake: t`Assumir`,
  takeoverLine: t`Você assumiu a conversa. A IA pausou.`,
  teamLabel: "Ana",
  teamMessage: t`Oi, Marina! Aqui é a Ana. Vou te passar o Pix do sinal.`,
  copilotTitle: t`Copiloto`,
  copilotSubtitle: t`resumo de hoje`,
  phoneClock: "23:14",
  phoneLabel: t`Seu celular`,
  restTitle: t`Tudo em dia`,
  restBody: t`A IA está atendendo`,
  restStatus: t`Atendente IA no automático`,
  copilotHeadline: t`3 leads quentes hoje`,
  copilotLeads: [t`Marina · pronta para fechar`, t`Paulo · pediu valor do pacote`, t`Ingrid · voltou a falar hoje`],
} as const));
