/**
 * "Fora do CRM" na triagem dos contatos do celular (.vcf): regras PURAS do lote por telefones.
 * O servidor (`ignoredChats.previewIgnoreByPhones` / `setChatsIgnoredByPhones`) decide permissão, política e
 * limpeza; aqui só: juntar os telefones das linhas, cortar em pedaços, somar prévias, montar o texto da
 * confirmação e resumir o resultado. Nunca guarda nem mostra telefone inteiro (o servidor só devolve 4 dígitos).
 */
import { formatCount } from "./format";
import { t } from "@lingui/core/macro";
import { PRIVATE_CONTACTS_COPY } from "./privateContactsUi";
import type { TriageRow } from "./phoneContactsTriage";

/**
 * Telefones por chamada de `previewIgnoreByPhones` / `setChatsIgnoredByPhones`. Espelha `IGNORE_BY_PHONES_CAP`
 * (`convex/ignoredChats.ts`, hoje 25): se o servidor baixar o teto de novo, este número acompanha.
 */
export const IGNORE_PHONES_CHUNK = 25;
/** Teto de telefones por ação na tela: cada um roda a porta inteira de marcar no servidor. */
export const MAX_IGNORE_PHONES = 500;

export type PhoneIgnoreStatus = "ignored" | "already" | "invalid" | "refused";

export interface PhoneIgnoreResult {
  phoneLast4: string;
  status: PhoneIgnoreStatus;
  refusal?: string;
}

/** Forma de `ignoredChats.previewIgnoreByPhones` (sem importar o tipo gerado). */
export interface PhonesPreview {
  allowed: boolean;
  refusal?: string;
  channelLabel: string;
  total: number;
  invalid: number;
  alreadyIgnored: number;
  withConversations: number;
  conversationsToDelete: number;
  messageCount: number;
  openDeals: number;
}

/** Telefones únicos das linhas, na ordem do arquivo, cortados no teto da ação. `cut` = quantos ficaram para depois. */
export function collectPhones(rows: readonly Pick<TriageRow, "phones">[]): { phones: string[]; cut: number } {
  const seen = new Set<string>();
  const all: string[] = [];
  for (const row of rows) {
    for (const phone of row.phones) {
      if (!seen.has(phone)) {
        seen.add(phone);
        all.push(phone);
      }
    }
  }
  return { phones: all.slice(0, MAX_IGNORE_PHONES), cut: Math.max(0, all.length - MAX_IGNORE_PHONES) };
}

/** Pedaços de até `IGNORE_PHONES_CHUNK` telefones. */
export function phoneChunks(phones: readonly string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < phones.length; i += IGNORE_PHONES_CHUNK) out.push(phones.slice(i, i + IGNORE_PHONES_CHUNK));
  return out;
}

/**
 * Soma as prévias dos pedaços. `undefined` = nenhum pedaço veio; `null` = algum pedaço não pôde ser lido
 * (conta inteira indisponível); qualquer recusa vence (só o motivo, sem contagens).
 */
export function mergePhonePreviews(parts: ReadonlyArray<PhonesPreview | null>): PhonesPreview | null | undefined {
  if (parts.length === 0) return undefined;
  if (parts.some((p) => p === null)) return null;
  const list = parts as PhonesPreview[];
  const refused = list.find((p) => !p.allowed);
  if (refused) {
    return { ...refused, allowed: false, total: 0, invalid: 0, alreadyIgnored: 0, withConversations: 0, conversationsToDelete: 0, messageCount: 0, openDeals: 0 };
  }
  return list.reduce<PhonesPreview>(
    (acc, p) => ({
      allowed: true,
      channelLabel: acc.channelLabel || p.channelLabel,
      total: acc.total + p.total,
      invalid: acc.invalid + p.invalid,
      alreadyIgnored: acc.alreadyIgnored + p.alreadyIgnored,
      withConversations: acc.withConversations + p.withConversations,
      conversationsToDelete: acc.conversationsToDelete + p.conversationsToDelete,
      messageCount: acc.messageCount + p.messageCount,
      openDeals: acc.openDeals + p.openDeals,
    }),
    { allowed: true, channelLabel: "", total: 0, invalid: 0, alreadyIgnored: 0, withConversations: 0, conversationsToDelete: 0, messageCount: 0, openDeals: 0 },
  );
}

export type PhoneIgnoreDialogState = "loading" | "unavailable" | "refused" | "nothing" | "ready";

export interface PhoneIgnoreDialogModel {
  state: PhoneIgnoreDialogState;
  title: string;
  message: string | null;
  bullets: string[];
  warnings: string[];
  /** Quem fica de fora (inválidos, já fora do CRM). */
  skipped: string[];
  canConfirm: boolean;
  confirmLabel: string;
}

export function phoneIgnoreTitle(contacts: number): string {
  const quantos = formatCount(contacts);
  return contacts === 1 ? t`Tirar 1 contato do CRM?` : t`Tirar ${quantos} contatos do CRM?`;
}

/** Modelo da confirmação: `contacts` = linhas escolhidas da triagem (para o título). */
export function phoneIgnoreModel(preview: PhonesPreview | null | undefined, contacts: number): PhoneIgnoreDialogModel {
  const title = phoneIgnoreTitle(contacts);
  const base = { title, message: null, bullets: [], warnings: [], skipped: [], canConfirm: false, confirmLabel: PRIVATE_CONTACTS_COPY.action };
  if (preview === undefined) return { ...base, state: "loading" };
  if (preview === null) return { ...base, state: "unavailable", message: PRIVATE_CONTACTS_COPY.dialogCannotLoad };
  if (!preview.allowed) {
    return { ...base, state: "refused", message: preview.refusal?.trim() || PRIVATE_CONTACTS_COPY.dialogCannotLoad };
  }
  const apply = preview.total - preview.invalid - preview.alreadyIgnored;
  const quantos = formatCount(apply);
  const invalidos = preview.invalid;
  const jaFora = preview.alreadyIgnored;
  const canal = preview.channelLabel;
  const skipped: string[] = [];
  if (preview.invalid > 0) {
    skipped.push(invalidos === 1 ? t`${invalidos} telefone não é válido.` : t`${invalidos} telefones não são válidos.`);
  }
  if (preview.alreadyIgnored > 0) {
    skipped.push(jaFora === 1 ? t`${jaFora} telefone já está fora do CRM neste número.` : t`${jaFora} telefones já estão fora do CRM neste número.`);
  }
  if (apply <= 0) {
    return { ...base, state: "nothing", skipped, message: t`Nenhum telefone para tirar do CRM agora.` };
  }
  const bullets: string[] = [];
  bullets.push(apply === 1 ? t`${quantos} telefone sai do CRM em ${canal}.` : t`${quantos} telefones saem do CRM em ${canal}.`);
  if (preview.conversationsToDelete > 0) {
    const n = Math.max(0, Math.round(preview.messageCount));
    const conversas = formatCount(preview.conversationsToDelete);
    const mensagens = formatCount(n);
    const apagadas = preview.conversationsToDelete === 1
      ? n === 1
        ? t`${conversas} conversa será apagada do CRM, com cerca de 1 mensagem e os arquivos delas.`
        : t`${conversas} conversa será apagada do CRM, com cerca de ${mensagens} mensagens e os arquivos delas.`
      : n === 1
        ? t`${conversas} conversas serão apagadas do CRM, com cerca de 1 mensagem e os arquivos delas.`
        : t`${conversas} conversas serão apagadas do CRM, com cerca de ${mensagens} mensagens e os arquivos delas.`;
    bullets.push(apagadas);
  } else {
    bullets.push(t`Nenhum deles tem conversa neste número ainda: não há nada para apagar agora.`);
  }
  bullets.push(t`Novas mensagens desses telefones neste número (${canal}) não entram mais aqui.`);
  bullets.push(t`Eles também não são importados do arquivo.`);
  bullets.push(t`No WhatsApp do seu celular nada muda.`);
  bullets.push(PRIVATE_CONTACTS_COPY.sentOutsideNote);
  const warnings: string[] = [];
  if (preview.openDeals > 0) {
    const abertos = formatCount(preview.openDeals);
    warnings.push(preview.openDeals === 1 ? t`${abertos} contato tem negócio aberto. Ele sai do funil.` : t`${abertos} contatos têm negócio aberto. Eles saem do funil.`);
  }
  if (preview.conversationsToDelete > 0) {
    warnings.push(t`As conversas já gravadas desses telefones neste número serão apagadas e não voltam.`);
  }
  return {
    state: "ready",
    title,
    message: null,
    bullets,
    warnings,
    skipped,
    canConfirm: true,
    // O botão conta o que SAI agora (telefones), não os contatos escolhidos: quem já estava fora não entra na conta.
    confirmLabel: contacts === 1 || apply === 1 ? PRIVATE_CONTACTS_COPY.action : t`Tirar ${quantos} do CRM`,
  };
}

export interface PhoneIgnoreSummary {
  ignored: number;
  already: number;
  invalid: number;
  refused: number;
  /** Recusas agrupadas por motivo, mais frequente primeiro. */
  refusals: Array<{ text: string; count: number }>;
  /** Telefones que ficaram sem resposta (uma chamada falhou). */
  notProcessed: number;
}

/** Junta o resultado de todos os pedaços. `notProcessed` = telefones dos pedaços que não chegaram a rodar. */
export function summarizePhoneResults(results: readonly PhoneIgnoreResult[], notProcessed = 0): PhoneIgnoreSummary {
  const s: PhoneIgnoreSummary = { ignored: 0, already: 0, invalid: 0, refused: 0, refusals: [], notProcessed };
  const reasons = new Map<string, number>();
  for (const r of results) {
    if (r.status === "refused") {
      s.refused += 1;
      const text = r.refusal?.trim() || t`Não foi possível tirar este telefone do CRM.`;
      reasons.set(text, (reasons.get(text) ?? 0) + 1);
    } else s[r.status] += 1;
  }
  s.refusals = [...reasons.entries()].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count);
  return s;
}

/** Linhas do resumo final, só as que têm número. */
export function phoneResultLines(s: PhoneIgnoreSummary): string[] {
  const out: string[] = [];
  if (s.ignored > 0) {
    const tirados = formatCount(s.ignored);
    out.push(s.ignored === 1 ? t`${tirados} telefone tirado do CRM.` : t`${tirados} telefones tirados do CRM.`);
  }
  if (s.already > 0) {
    const ja = formatCount(s.already);
    out.push(s.already === 1 ? t`${ja} já estava fora do CRM.` : t`${ja} já estavam fora do CRM.`);
  }
  if (s.invalid > 0) {
    const invalidos = formatCount(s.invalid);
    out.push(s.invalid === 1 ? t`${invalidos} telefone inválido.` : t`${invalidos} telefones inválidos.`);
  }
  for (const r of s.refusals) {
    const n = formatCount(r.count);
    const texto = r.text;
    out.push(r.count === 1 ? t`${n} recusado: ${texto}` : t`${n} recusados: ${texto}`);
  }
  if (s.notProcessed > 0) {
    const naoProcessados = formatCount(s.notProcessed);
    out.push(s.notProcessed === 1 ? t`${naoProcessados} telefone não foi processado. Tente de novo.` : t`${naoProcessados} telefones não foram processados. Tente de novo.`);
  }
  return out;
}

/** O resultado todo foi bem (nada recusado nem sem resposta)? Define o tom do resumo. */
export function phoneResultClean(s: PhoneIgnoreSummary): boolean {
  return s.refused === 0 && s.notProcessed === 0;
}

/**
 * Linhas da triagem que ficaram fora do CRM: as que têm ao menos um telefone tirado agora ou que já estava fora.
 * `phones` e `results` vêm na mesma ordem (o servidor devolve na ordem recebida); pedaço que não rodou não conta.
 */
export function rowsOutOfCrm(
  rows: readonly Pick<TriageRow, "key" | "phones">[],
  phones: readonly string[],
  results: readonly PhoneIgnoreResult[],
): string[] {
  const out = new Set<string>();
  phones.forEach((phone, i) => {
    const r = results[i];
    if (r && (r.status === "ignored" || r.status === "already")) out.add(phone);
  });
  return rows.filter((row) => row.phones.some((p) => out.has(p))).map((row) => row.key);
}

/** "Fora do CRM" só quando o módulo está ligado, a pessoa pode responder e há WhatsApp ativo para escolher. */
export function canOfferPhoneIgnore(args: { moduleOn: boolean; canReply: boolean; numbers: number }): boolean {
  return args.moduleOn && args.canReply && args.numbers > 0;
}

/** Número do WhatsApp padrão: o único, ou nenhum (com vários, quem decide é a pessoa). */
export function defaultIgnoreChannel(numberIds: readonly string[]): string {
  return numberIds.length === 1 ? numberIds[0] : "";
}

/** Linha extra do resultado da importação: quantos foram pulados por estarem fora do CRM no número escolhido. */
export function importSkippedIgnoredNote(numberLabel: string | null): string | null {
  return numberLabel ? t`Quem já está fora do CRM em ${numberLabel} foi pulado e entra em “sem mudança”.` : null;
}
