/**
 * Contatos fora do CRM (módulo `privateContacts`): textos e regras PURAS das telas.
 * A regra de verdade (permissão, política, limpeza) mora no servidor (`convex/lib/ignoredChats*.ts`);
 * aqui só o que a UI decide: visibilidade das entradas, modelo do diálogo de confirmação, resumo do
 * administrador, lista pessoal e lote. Nunca recebe nem mostra telefone inteiro fora da lista pessoal.
 */
import { formatCount, formatDate } from "./format";
import { formatPhoneForDisplay } from "../../convex/lib/phone";

/** Canal do número que sai do CRM. WhatsApp é por telefone; Instagram e Messenger, pela identidade da pessoa no canal. */
export type IgnoredKind = "whatsapp" | "instagram" | "messenger";

export type WhoCan = "owner" | "anyAgent" | "managers";
export type AdminSees = "countAndLast4" | "countOnly";

export interface PrivateContactsPolicy {
  whoCan: WhoCan;
  adminSees: AdminSees;
}

/** Forma de `ignoredChats.previewIgnore` (sem importar o tipo gerado: a lib continua pura). */
export interface IgnorePreview {
  allowed: boolean;
  refusal?: string;
  alreadyIgnored: boolean;
  /** Ausente = WhatsApp (respostas antigas). */
  kind?: IgnoredKind;
  channelLabel: string;
  /** "" para Instagram e Messenger (sem telefone). */
  phoneLast4: string;
  messageCount: number;
  conversationsToDelete: number;
  leadWillBeDeleted: boolean;
  contactWillBeDeleted: boolean;
  openDeal: null | { stageName: string };
  aiHandled: boolean;
  campaignOrAdOrigin: boolean;
  conversationOnOtherNumber: boolean;
  mixedHistoryPossible: boolean;
}

/** Linha de `ignoredChats.getIgnoredSummary`. */
export interface IgnoredSummaryRow {
  channelConfigId: string;
  label: string;
  ownerNames: readonly string[];
  count: number;
  /** Ausente = WhatsApp. */
  kind?: IgnoredKind;
  last4: readonly string[];
}

/** Grupo de `ignoredChats.listMyIgnoredChats`. */
export interface MyIgnoredGroup {
  channelConfigId: string;
  label: string;
  isOwner: boolean;
  kind?: IgnoredKind;
  /** `phone` é "" nas linhas da Meta: o texto vem em `displayLabel`. */
  rows: ReadonlyArray<{ _id: string; phone: string; setAt: number; kind?: IgnoredKind; displayLabel?: string }>;
}

/** Teto de conversas por lote ("Tirar do CRM" na seleção da lista): o mesmo corte do tipo de contato em lote. */
export const MAX_BULK_IGNORE = 50;

/** `?secao=` do painel pessoal (Configurações). */
export const PRIVATE_CONTACTS_PANEL_ID = "private-contacts";

export const PRIVATE_CONTACTS_COPY = {
  name: "Contatos fora do CRM",
  /** Rótulo da ação em todas as entradas. */
  action: "Tirar do CRM",
  /** Item de menu: abre a confirmação. */
  menuAction: "Tirar do CRM…",
  rowPhrase: "O CRM para de guardar a conversa",
  description:
    "Quem atende pode tirar contatos pessoais do CRM. O CRM deixa de guardar as mensagens desses contatos: ninguém vê, nem administradores nem a IA.",
  whoCanLabel: "Quem pode tirar um contato do CRM",
  adminSeesLabel: "O que administradores enxergam",
  turnedOn: "Contatos fora do CRM ligado",
  turnedOff: "Contatos fora do CRM desligado",
  turnOffNotice:
    "Os contatos já tirados do CRM continuam fora. Para voltarem a entrar, cada um precisa ser devolvido na lista.",
  moduleOffRowsHint: "Com o recurso desligado ninguém tira novos contatos, mas dá para devolver os que já saíram.",
  summaryEmpty: "Hoje: nenhum contato fora do CRM.",
  summaryLoadError: "Não foi possível carregar o resumo.",
  last4Toggle: "Ver finais dos telefones",
  last4Hide: "Esconder finais dos telefones",
  noOwner: "Sem responsável: só administradores e gerentes tiram contatos.",
  carteiraHint:
    "Com mais de um WhatsApp na conta, ligue a Carteira por responsável: sem ela, as conversas de um contato com todos os números ficam numa conversa só.",
  metaSummaryNote: "Reconhecidos pela conta da pessoa no canal, sem telefone.",
  helpToggle: "Como funciona e o que não dá para garantir",
  helpWhatTitle: "O que faz",
  helpWhat: [
    "Tirar um contato do CRM apaga a conversa dele e tudo que o CRM guardou dela naquele número: mensagens, arquivos e avisos. O lead e o contato também saem, quando não sobra mais nada dele na conta.",
    "Depois disso nada novo daquele contato é gravado naquele número, e o CRM não envia mensagem para ele por lá. O mesmo contato em outro número da conta segue normal.",
    "No Instagram e no Messenger o contato é reconhecido pela identidade dele naquele canal, não por telefone. Se a pessoa também fala por WhatsApp, o contato e o histórico do WhatsApp ficam.",
    "No WhatsApp do seu celular nada muda: as conversas continuam lá.",
  ],
  helpUndoTitle: "Não dá para desfazer",
  helpUndo:
    "“Voltar” só reabre a entrada: as próximas mensagens voltam a ser gravadas, mas o que foi apagado não volta.",
  helpIntro: "O que já saiu do CRM antes de o contato ser tirado não dá para recolher:",
  helpLimitsTitle: "O que não dá para garantir",
  helpFirstMessage:
    "A primeira mensagem de um número desconhecido é gravada até alguém tirar o contato do CRM (ou o número já estar na lista).",
  helpLimits: [
    "Cartões já enviados no Telegram e e-mails de aviso já entregues.",
    "Exportações e cópias já baixadas, e dados já entregues a webhooks e integrações.",
    "Respostas antigas do Copiloto que citaram o contato.",
    "O nome do contato em listas de destinatários de campanhas e nos títulos de tarefas de follow-up da IA.",
    "Linhas antigas do histórico de alterações de outros registros que citem a pessoa. Nas do próprio contato, o nome vira “contato removido”.",
    "Com a Carteira por responsável desligada, as conversas de um contato com vários números da conta ficam numa conversa só, e o histórico dos outros números some junto. Ligue a Carteira se isso importa.",
  ],
  helpPhoneNote: "O WhatsApp do celular não é tocado: o CRM só deixa de guardar a conversa.",
  // Confirmação
  dialogCannotLoad: "Não foi possível carregar.",
  dialogLoading: "Carregando…",
  cancelLabel: "Cancelar",
  ackLabel: "Entendi que não dá para desfazer",
  alreadyIgnored: "Este contato já está fora do CRM neste número.",
  alreadyIgnoredMeta: "Este contato já está fora do CRM neste canal.",
  oneNumberNothingToDelete: "Ainda não há conversa deste contato neste número: não tem nada para apagar agora.",
  doneToast: "Contato tirado do CRM neste número",
  doneToastAction: "Minha lista",
  failToast: "Não foi possível tirar o contato do CRM.",
  // Lista pessoal
  panelDescription: "Contatos que você tirou do CRM, por número de WhatsApp",
  panelEmptyTitle: "Nenhum contato fora do CRM",
  panelEmptyHint:
    "Aqui ficam os contatos pessoais que você tirou do CRM. O CRM deixa de guardar a conversa deles e você pode devolvê-los quando quiser.",
  panelLoadError: "Não foi possível carregar a lista.",
  panelOffNotice: "O recurso está desligado nesta conta: dá para devolver contatos, mas não para tirar novos.",
  returnButton: "Voltar",
  returnTitle: "Devolver este número ao CRM?",
  returnBody: "As próximas mensagens voltam a entrar. O histórico apagado não volta.",
  understood: "Entendi",
  sentOutsideNote: "O que já foi enviado para fora do CRM (avisos no Telegram, e-mails, integrações) não volta.",
  bulkNoTargets: "Só conversas com uma pessoa, no WhatsApp, no Instagram ou no Messenger, podem sair do CRM. Grupos e outros canais ficam de fora.",
  returnConfirm: "Devolver ao CRM",
  returnedToast: "Contato devolvido ao CRM",
  returnFailToast: "Não foi possível devolver o contato.",
  addButton: "Adicionar número",
  addTitle: "Tirar um número do CRM",
  addHint: "Escolha o WhatsApp e digite o telefone do contato. Serve também para quem nunca escreveu.",
  addChannelLabel: "WhatsApp da conta",
  addPhoneLabel: "Telefone do contato",
  addPhonePlaceholder: "(11) 99999-9999",
  addContinue: "Continuar",
  // Lote
  bulkAction: "Tirar do CRM",
  bulkTitle: "Tirar contatos do CRM?",
} as const;

export const WHO_CAN_OPTIONS: ReadonlyArray<{ value: WhoCan; title: string; hint?: string }> = [
  { value: "owner", title: "O responsável pelo número", hint: "Recomendado" },
  { value: "anyAgent", title: "Qualquer atendente que vê a conversa" },
  { value: "managers", title: "Só administradores e gerentes" },
];

export const ADMIN_SEES_OPTIONS: ReadonlyArray<{ value: AdminSees; title: string }> = [
  { value: "countAndLast4", title: "Quantos contatos cada número tirou e o final do telefone" },
  { value: "countOnly", title: "Só a quantidade" },
];

// ─────────────────────────────────────────────────────────────────────────────
// Visibilidade das entradas
// ─────────────────────────────────────────────────────────────────────────────

/** Canais que aceitam "Tirar do CRM" (conversa 1 a 1). */
export function isIgnorableChannel(channel: string | null | undefined): channel is IgnoredKind {
  return channel === "whatsapp" || channel === "instagram" || channel === "messenger";
}

/**
 * "Tirar do CRM" aparece com o módulo ligado, conversa 1 a 1 de WhatsApp, Instagram ou Messenger e `inbox:reply` (a prévia exige).
 * Quem não pode tirar vê o motivo no diálogo (`refusal`): a prévia não é chamada só para decidir isto.
 */
export function canOfferIgnore(args: {
  moduleOn: boolean;
  channel: string | null | undefined;
  isGroup: boolean;
  canReply: boolean;
}): boolean {
  return args.moduleOn && args.canReply && !args.isGroup && isIgnorableChannel(args.channel);
}

/** O painel pessoal aparece com o módulo ligado, ou desligado mas com contatos já tirados (para poder devolver). */
export function isPersonalPanelVisible(moduleOn: boolean, hasRows: boolean): boolean {
  return moduleOn || hasRows;
}

/** O módulo está desligado mas há linhas: o painel avisa que só dá para devolver. */
export function personalPanelOffWithRows(moduleOn: boolean, groups: readonly MyIgnoredGroup[]): boolean {
  return !moduleOn && groups.some((g) => g.rows.length > 0);
}

// ─────────────────────────────────────────────────────────────────────────────
// Confirmação
// ─────────────────────────────────────────────────────────────────────────────

export type IgnoreDialogState = "loading" | "unavailable" | "refused" | "already" | "ready";

export interface IgnoreDialogModel {
  state: IgnoreDialogState;
  title: string;
  /** Texto único dos estados `refused`, `already` e `unavailable`. */
  message: string | null;
  bullets: string[];
  warnings: string[];
  /** Só `ready` tem o botão destrutivo e a caixa de aceite. */
  canConfirm: boolean;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function isMetaKind(kind: IgnoredKind | undefined): kind is "instagram" | "messenger" {
  return kind === "instagram" || kind === "messenger";
}

/** "No aplicativo do Instagram" / "No Messenger". */
function metaAppNote(kind: IgnoredKind | undefined): string {
  return kind === "messenger" ? "No Messenger" : "No aplicativo do Instagram";
}

/** "Tirar Marina do CRM?"; sem nome (lista pessoal): "Tirar o contato ••• 1234 do CRM?". */
export function ignoreDialogTitle(name: string | null | undefined, phoneLast4?: string): string {
  const who = name?.trim();
  if (who) return `Tirar ${who} do CRM?`;
  return phoneLast4 ? `Tirar o contato ${phoneLast4} do CRM?` : "Tirar este contato do CRM?";
}

/** Linha de mensagens apagadas; `messageCount` é aproximado (soma dos contadores das conversas). */
export function messagesBullet(messageCount: number, conversations: number): string | null {
  if (conversations <= 0) return PRIVATE_CONTACTS_COPY.oneNumberNothingToDelete;
  const n = Math.max(0, Math.round(messageCount));
  const what = n === 1 ? "1 mensagem" : `${formatCount(n)} mensagens`;
  const where = conversations === 1 ? "desta conversa" : `de ${conversations} conversas`;
  return `Cerca de ${what} e arquivos ${where} serão apagados do CRM.`;
}

/** Avisos do diálogo: só os verdadeiros, sempre na mesma ordem. */
export function ignoreWarnings(p: IgnorePreview): string[] {
  const out: string[] = [];
  if (p.openDeal) out.push(`Este contato tem um negócio em “${p.openDeal.stageName}”. Ele sai do funil.`);
  if (p.aiHandled) out.push("A IA estava atendendo esta conversa.");
  if (p.campaignOrAdOrigin) out.push("Este contato veio de campanha ou anúncio.");
  if (p.mixedHistoryPossible)
    out.push(
      "Sem a Carteira por responsável, as conversas deste contato com outros números da conta ficam nesta mesma conversa. Essas mensagens também serão apagadas."
    );
  if (p.conversationOnOtherNumber)
    out.push(
      "A conversa deste contato está hoje em outro número. Ela não será apagada: só as próximas mensagens deste número deixam de entrar."
    );
  if (p.leadWillBeDeleted) out.push("O lead deste contato será excluído.");
  if (p.contactWillBeDeleted) out.push("O contato será excluído, porque não tem outras conversas.");
  return out;
}

/** Modelo do diálogo a partir da prévia (`undefined` = carregando, `null` = o servidor não devolveu nada). */
export function ignoreDialogModel(
  preview: IgnorePreview | null | undefined,
  name: string | null | undefined
): IgnoreDialogModel {
  const base = { bullets: [], warnings: [], canConfirm: false, message: null };
  if (preview === undefined) return { ...base, state: "loading", title: ignoreDialogTitle(name) };
  if (preview === null) {
    return { ...base, state: "unavailable", title: ignoreDialogTitle(name), message: PRIVATE_CONTACTS_COPY.dialogCannotLoad };
  }
  const meta = isMetaKind(preview.kind);
  const title = ignoreDialogTitle(name, preview.phoneLast4);
  if (!preview.allowed) {
    return { ...base, state: "refused", title, message: preview.refusal?.trim() || PRIVATE_CONTACTS_COPY.dialogCannotLoad };
  }
  if (preview.alreadyIgnored) {
    return { ...base, state: "already", title, message: meta ? PRIVATE_CONTACTS_COPY.alreadyIgnoredMeta : PRIVATE_CONTACTS_COPY.alreadyIgnored };
  }
  const bullets = (
    meta
      ? [
          messagesBullet(preview.messageCount, preview.conversationsToDelete),
          `Novas mensagens deste contato neste canal (${preview.channelLabel}) não entram mais aqui, e o CRM não envia para ele por lá.`,
          "A pessoa é reconhecida pela conta dela neste canal, não por telefone.",
          `${metaAppNote(preview.kind)} nada muda.`,
          PRIVATE_CONTACTS_COPY.sentOutsideNote,
        ]
      : [
          messagesBullet(preview.messageCount, preview.conversationsToDelete),
          `Novas mensagens deste contato neste número (${preview.channelLabel}) não entram mais aqui.`,
          "No WhatsApp do seu celular nada muda.",
          PRIVATE_CONTACTS_COPY.sentOutsideNote,
        ]
  ).filter((b): b is string => !!b);
  return { state: "ready", title, message: null, bullets, warnings: ignoreWarnings(preview), canConfirm: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// Lote (seleção na lista de Conversas)
// ─────────────────────────────────────────────────────────────────────────────

export interface BulkIgnoreSummary {
  /** Conversas selecionadas (dentro do teto). */
  total: number;
  /** Prévias que podem ser aplicadas (permitidas e ainda não fora do CRM). */
  eligible: number;
  alreadyIgnored: number;
  /** Recusas agrupadas por texto, mais frequente primeiro. */
  refusals: Array<{ text: string; count: number }>;
  /** Prévia indisponível (conversa fora do alcance ou erro). */
  unavailable: number;
  /** Soma APROXIMADA das mensagens das conversas elegíveis. */
  messageCount: number;
  conversationsToDelete: number;
  openDeals: number;
  aiHandled: number;
  campaignOrAdOrigin: number;
  /** Quantas das elegíveis são de Instagram ou Messenger (muda a linha "nada muda" do lote). */
  metaEligible: number;
}

/** Soma as prévias de uma seleção; `undefined`/`null` contam como indisponíveis. */
export function bulkIgnoreSummary(previews: ReadonlyArray<IgnorePreview | null | undefined>): BulkIgnoreSummary {
  const s: BulkIgnoreSummary = {
    total: previews.length,
    eligible: 0,
    alreadyIgnored: 0,
    refusals: [],
    unavailable: 0,
    messageCount: 0,
    conversationsToDelete: 0,
    openDeals: 0,
    aiHandled: 0,
    campaignOrAdOrigin: 0,
    metaEligible: 0,
  };
  const refusalCount = new Map<string, number>();
  for (const p of previews) {
    if (!p) {
      s.unavailable += 1;
    } else if (!p.allowed) {
      const text = p.refusal?.trim() || PRIVATE_CONTACTS_COPY.dialogCannotLoad;
      refusalCount.set(text, (refusalCount.get(text) ?? 0) + 1);
    } else if (p.alreadyIgnored) {
      s.alreadyIgnored += 1;
    } else {
      s.eligible += 1;
      s.messageCount += p.messageCount;
      s.conversationsToDelete += p.conversationsToDelete;
      if (p.openDeal) s.openDeals += 1;
      if (p.aiHandled) s.aiHandled += 1;
      if (p.campaignOrAdOrigin) s.campaignOrAdOrigin += 1;
      if (isMetaKind(p.kind)) s.metaEligible += 1;
    }
  }
  s.refusals = [...refusalCount.entries()].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count);
  return s;
}

export interface BulkIgnoreModel {
  title: string;
  bullets: string[];
  warnings: string[];
  /** Linhas dos que ficam de fora (recusados, já fora, indisponíveis). */
  skipped: string[];
  canConfirm: boolean;
  confirmLabel: string;
}

/** Modelo da confirmação única do lote. */
export function bulkIgnoreModel(summary: BulkIgnoreSummary): BulkIgnoreModel {
  const n = summary.eligible;
  const skipped: string[] = [];
  for (const r of summary.refusals) {
    skipped.push(`${r.count} ${plural(r.count, "conversa", "conversas")}: ${r.text}`);
  }
  if (summary.alreadyIgnored > 0) {
    skipped.push(
      `${summary.alreadyIgnored} ${plural(summary.alreadyIgnored, "conversa já está", "conversas já estão")} fora do CRM neste número.`
    );
  }
  if (summary.unavailable > 0) {
    skipped.push(`${summary.unavailable} ${plural(summary.unavailable, "conversa não pôde", "conversas não puderam")} ser verificada${summary.unavailable === 1 ? "" : "s"}.`);
  }
  const bullets: string[] = [];
  if (n > 0) {
    const msgs = summary.messageCount === 1 ? "1 mensagem" : `${formatCount(Math.round(summary.messageCount))} mensagens`;
    bullets.push(`${n} ${plural(n, "conversa será apagada", "conversas serão apagadas")} do CRM, com cerca de ${msgs} e os arquivos delas.`);
    bullets.push(
      summary.metaEligible > 0
        ? "Novas mensagens desses contatos, nos números e canais em que foram tirados, não entram mais aqui."
        : "Novas mensagens desses contatos, nos números em que foram tirados, não entram mais aqui."
    );
    bullets.push(
      summary.metaEligible > 0
        ? "Nos aplicativos do WhatsApp, do Instagram e do Messenger nada muda."
        : "No WhatsApp do seu celular nada muda."
    );
    bullets.push(PRIVATE_CONTACTS_COPY.sentOutsideNote);
  }
  const warnings: string[] = [];
  if (summary.openDeals > 0)
    warnings.push(`${summary.openDeals} ${plural(summary.openDeals, "contato tem", "contatos têm")} negócio aberto. ${plural(summary.openDeals, "Ele sai", "Eles saem")} do funil.`);
  if (summary.aiHandled > 0)
    warnings.push(`A IA estava atendendo ${summary.aiHandled} ${plural(summary.aiHandled, "conversa", "conversas")}.`);
  if (summary.campaignOrAdOrigin > 0)
    warnings.push(
      `${summary.campaignOrAdOrigin} ${plural(summary.campaignOrAdOrigin, "contato veio", "contatos vieram")} de campanha ou anúncio.`
    );
  return {
    title: n > 0 ? `Tirar ${n} ${plural(n, "contato", "contatos")} do CRM?` : PRIVATE_CONTACTS_COPY.bulkTitle,
    bullets,
    warnings,
    skipped,
    canConfirm: n > 0,
    confirmLabel: n > 1 ? `Tirar ${n} do CRM` : PRIVATE_CONTACTS_COPY.action,
  };
}

/** Resultado do laço: "3 contatos tirados do CRM" / "2 tirados, 1 não deu certo". */
export function bulkIgnoreResultText(ok: number, failed: number): string {
  if (failed === 0) return `${ok} ${plural(ok, "contato tirado", "contatos tirados")} do CRM`;
  if (ok === 0) return `Não foi possível tirar ${failed === 1 ? "o contato" : `os ${failed} contatos`} do CRM.`;
  return `${ok} ${plural(ok, "contato tirado", "contatos tirados")} do CRM. ${failed} ${plural(failed, "não deu certo", "não deram certo")}.`;
}

/** Corta a seleção no teto do lote. */
export function capBulkIgnore<T>(ids: readonly T[]): { ids: T[]; cut: number } {
  const kept = ids.slice(0, MAX_BULK_IGNORE);
  return { ids: kept, cut: ids.length - kept.length };
}

/** Aviso quando a seleção passa do teto: as primeiras entram, o resto fica para outro lote. */
export function bulkCutText(cut: number): string | null {
  if (cut <= 0) return null;
  return `Só as ${MAX_BULK_IGNORE} primeiras conversas da seleção entram neste lote. ${cut} ${plural(cut, "fica", "ficam")} para depois.`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cartão do administrador
// ─────────────────────────────────────────────────────────────────────────────

/** "1 contato" / "12 contatos". */
export function contactsCountText(n: number): string {
  return `${formatCount(n)} ${plural(n, "contato", "contatos")}`;
}

export function totalIgnored(rows: readonly IgnoredSummaryRow[]): number {
  return rows.reduce((sum, r) => sum + r.count, 0);
}

export interface SummaryRowModel {
  key: string;
  /** "Ana · WhatsApp ····5729" (sem responsável: só o número). */
  heading: string;
  /** Instagram/Messenger: sem telefone, a pessoa é reconhecida pela conta no canal. */
  note: string | null;
  count: string;
  /** Finais ("••• 4321"), só quando a política deixa e a lista veio. */
  last4: string[];
}

/** Uma linha por número: quem responde, quantos saíram e (se a política deixa) os finais. */
export function summaryRowModels(rows: readonly IgnoredSummaryRow[], adminSees: AdminSees): SummaryRowModel[] {
  return rows.map((r) => ({
    key: r.channelConfigId,
    heading: r.ownerNames.length > 0 ? `${r.ownerNames.join(", ")} · ${r.label}` : r.label,
    note: isMetaKind(r.kind) ? PRIVATE_CONTACTS_COPY.metaSummaryNote : null,
    count: contactsCountText(r.count),
    last4: adminSees === "countAndLast4" && !isMetaKind(r.kind) ? [...r.last4] : [],
  }));
}

/** "Hoje: 15 contatos fora do CRM em 2 números." */
export function summaryTotalLine(rows: readonly IgnoredSummaryRow[]): string {
  const total = totalIgnored(rows);
  if (total === 0) return PRIVATE_CONTACTS_COPY.summaryEmpty;
  const numbers = rows.filter((r) => r.count > 0).length;
  return `Hoje: ${contactsCountText(total)} fora do CRM em ${numbers} ${plural(numbers, "número", "números")}.`;
}

/** Dica da Carteira: com 2+ WhatsApp e a Carteira desligada. */
export function showCarteiraHint(memberScopeOn: boolean, whatsappCount: number): boolean {
  return !memberScopeOn && whatsappCount >= 2;
}

/** Ao desligar com contatos já fora, o aviso aparece (o descarte continua valendo). */
export function turnOffNeedsNotice(totalOutOfCrm: number): boolean {
  return totalOutOfCrm > 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Lista pessoal
// ─────────────────────────────────────────────────────────────────────────────

/** Texto da linha da lista pessoal: "Contato do Instagram" na Meta, telefone formatado no WhatsApp. */
export function ignoredRowTitle(row: { phone: string; displayLabel?: string; kind?: IgnoredKind }): string {
  const label = row.displayLabel?.trim();
  if (label) return label;
  if (isMetaKind(row.kind)) return row.kind === "messenger" ? "Contato do Messenger" : "Contato do Instagram";
  return formatPhoneForDisplay(row.phone) || row.phone;
}

/** "desde 15/12/2026" */
export function sinceText(setAt: number): string {
  return `desde ${formatDate(setAt)}`;
}

/** Telefone digitado em "Adicionar número": o servidor normaliza; aqui só um mínimo para habilitar "Continuar". */
export function canSubmitPhone(raw: string): boolean {
  return raw.replace(/\D/g, "").length >= 8;
}

export type SettingsAccess = "full" | "personalOnly" | "denied";

/**
 * Acesso à tela de Configurações: quem tem `settings:view` vê tudo; quem não tem só abre a lista pessoal
 * (`?secao=private-contacts`) e só quando ela está visível. Qualquer outra seção, ou nenhuma, é negada.
 */
export function settingsAccess(args: { canView: boolean; secao: string | null; personalVisible: boolean }): SettingsAccess {
  if (args.canView) return "full";
  return args.personalVisible && args.secao === PRIVATE_CONTACTS_PANEL_ID ? "personalOnly" : "denied";
}
