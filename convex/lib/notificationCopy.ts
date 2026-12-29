/**
 * Formatador ÚNICO de título/corpo das notificações do sino (B2).
 *
 * Todo `createNotification` monta `title`/`body` por aqui (guard
 * `notificationTypesParity.test.ts`). Regras:
 * - PT-BR com o vocabulário do app (`src/lib/vocab.ts`: "pedido de ajuda",
 *   "Resposta sugerida", "Conversas"), sem aspas misturadas.
 * - Datas/horas no FUSO DA ORG (`settings.timezone`; inválido/ausente =
 *   America/Sao_Paulo, via `safeTimezone`).
 * - Nome do contato ≤ 24 grafemas, demais nomes ≤ 48, corpo ≤ 140. Corte por
 *   `Intl.Segmenter` quando o runtime tem; senão por code point agrupando
 *   marcas combinantes, ZWJ, seletores de variação, tons de pele e bandeiras.
 * - NUNCA telefone ou e-mail no texto: nome que é telefone/e-mail vira
 *   "Contato"; trechos livres passam por `scrubPii`. O texto pode chegar à
 *   tela de bloqueio (push, PR-E).
 *
 * Módulo puro: sem ctx, sem relógio (o `now` vem de quem chama).
 */
import { safeTimezone } from "./promptDateTime";
import { languageName, sameLanguage, DEFAULT_TEAM_LANGUAGE } from "./languages";
import type { UiLocale } from "./uiLocale";
import { dictionaryFor } from "./notificationDict";

export const CONTACT_MAX = 24;
export const NAME_MAX = 48;
export const BODY_MAX = 140;

/**
 * Tipos cujo `body` é texto livre de quem pediu (um agente pela API): fica SÓ no sino. Push e Telegram mostram só o
 * título fixo do tipo — texto de agente não vai para a tela de bloqueio nem para outro app (frente N).
 */
export const BELL_ONLY_BODY_TYPES: ReadonlySet<string> = new Set(["approval_requested"]);
export const CONTACT_FALLBACK = "Contato";

export type NotificationCopy = { title: string; body?: string };

export type CopyInput =
  | { type: "task_assigned"; taskTitle: string; actorName?: string; dueAt?: number }
  | { type: "task_comment_mention"; taskTitle: string; actorName: string; excerpt: string }
  | { type: "task_due_soon"; taskTitle: string; dueAt?: number; /** Lembrete disparado no prazo: "vence agora". */ dueNow?: boolean; /** Lembrete adiado ("Adiar") já depois do prazo: "Lembrete: {tarefa}". */ snoozed?: boolean }
  | { type: "task_overdue"; taskTitle: string; dueAt?: number }
  | { type: "handoff_requested"; contactName?: string; reason?: string; fromHumanName?: string }
  | { type: "handoff_resolved"; contactName?: string; actorName: string; outcome: "accepted" | "rejected" }
  | { type: "ai_draft_pending"; contactName?: string; groupName?: string; count?: number }
  | { type: "campaign_completed"; campaignName: string; sent: number; failed: number; replied: number }
  | { type: "campaign_paused"; campaignName: string; reason?: string }
  | { type: "group_joined"; groupName: string }
  | {
      type: "group_mention";
      groupName: string;
      senderName?: string;
      preview?: string;
      keyword?: string;
      count?: number;
    }
  | { type: "group_post_pending"; postName: string; preview?: string }
  | { type: "group_post_failed"; postName: string; reason?: string; /** Sem `reason`: nenhum grupo recebeu (texto fixo no idioma de quem recebe). */ noneReceived?: boolean; kind: "paused" | "not_sent" | "ai_failed" }
  | { type: "group_opportunity"; groupName: string; label: string; /** Código do tipo (orcamento, compra…): quando presente o rótulo sai no idioma de quem recebe e `label` é só o texto em português. */ tipo?: string; memberName?: string; summary: string }
  | { type: "group_digest"; groupName: string; summary: string }
  | {
      type: "ai_followup_needs_human";
      contactName?: string;
      taskTitle?: string;
      reason: string;
      /** A própria IA pediu a equipe no follow-up (`ia_pediu_equipe`): título próprio, não "não conseguiu". */
      askedTeam?: boolean;
    }
  | {
      type: "conversation_transferred";
      kind: "assign" | "transfer";
      actorName: string;
      contactName?: string;
      departmentName?: string;
      note?: string;
    }
  | { type: "conversation_returned_to_ai"; contactName?: string; hours: number }
  | {
      type: "channel_session_lost";
      provider: "whatsapp" | "meta";
      channelName: string;
      state?: string;
      detail?: string;
    }
  | { type: "ai_spend_warning"; pct: number; costBrl: string; capBrl: string; month: string }
  | { type: "ai_spend_reached"; costBrl: string; capBrl: string; blockMode: boolean }
  | { type: "new_message"; contactName?: string; count: number; preview?: string }
  | { type: "lead_assigned"; leadTitle: string; actorName?: string }
  | { type: "appointment_conflict"; kind: "resource_closed" | "resource_removed" | "capacity"; count: number; resourceName?: string; dateLabel?: string; problem?: "failed" | "truncated" }
  | { type: "plan_usage_warning"; meter: "ai" | "campaign"; pct: number; month: string }
  | { type: "plan_usage_reached"; meter: "ai" | "campaign"; overageEnabled: boolean }
  | { type: "plan_overage_cap_reached"; capBrl: string }
  | { type: "trial_ending"; daysLeft: number; endsAt: string; /** Cartão vinculado ainda em teste: a cobrança de hoje não concluiu (recusada ou processando). */ cardPending?: boolean }
  | { type: "plan_read_only"; reason?: "trial_ended" | "manual"; endsAt?: string }
  | {
      type: "plan_payment_overdue";
      dueDate?: string;
      /** Cartão recorrente recusado pelo banco (D5). */
      cardRefused?: boolean;
      amountBrl?: string;
      /** Org em teste: até quando a conta funciona (fim efetivo do teste, "DD/MM/AAAA"). */
      worksUntil?: string;
    }
  | { type: "plan_payment_received"; planLabel?: string; amountBrl?: string; /** Troca para cartão concluída (PR 3). */ cardSwitch?: boolean }
  | { type: "plan_charge_upcoming"; planLabel?: string; amountBrl?: string; dueDate?: string; paymentMethod?: "card" | "invoice" }
  | { type: "plan_changed"; planLabel: string }
  | { type: "plan_change_scheduled"; planLabel: string; effectiveAt: string }
  | { type: "plan_cancel_scheduled"; endsAt: string }
  | { type: "plan_canceled" }
  | { type: "plan_refunded"; amountBrl?: string; duplicate?: boolean }
  | { type: "appointment_no_outcome"; count: number; capped?: boolean }
  | { type: "appointment_pending_approval"; label?: string; /** Primeiro nome do cliente: SÓ para quem pode ver esse cliente (carteira); ausente = texto sem nome. */ firstName?: string; /** Primeiro pedido do dia que virou pendente pelo teto diário da IA na org (`ai.maxAiBookingsPerOrgPerDay`). */ dailyCap?: number; /** Pedidos que venceram sem resposta (job da agenda): UM aviso por org por passada, com a contagem. */ expiredCount?: number; /** Aviso ao profissional (sem a contagem da org): pedidos DELE venceram. */ expiredOwn?: boolean; /** Sinal: chegou imagem/arquivo do cliente (no prazo ou depois de a vaga ser solta). */ receipt?: "arrived" | "late" }
  // Agenda v2: a IA marcou sozinha (`ai.book: "auto"`). `label` = horário + serviço (sem nome de cliente).
  | {
      type: "appointment_ai_booked";
      label?: string;
      /** B3: o que a IA fez sozinha (ausente = marcou). `rescheduled`: `label` = horário novo, `fromLabel` = o antigo; `cancelled`/`withdrawn`: `label` = o horário cancelado/desistido. */
      kind?: "booked" | "rescheduled" | "cancelled" | "withdrawn";
      fromLabel?: string;
    }
  // Agenda v2 (C1): `whenLabel` já vem no formato "qui, 27/11 às 10:00" (fuso da org).
  | { type: "appointment_created"; contactName?: string; whenLabel: string; inConflict?: boolean; /** Aprovou um pedido que já existia (não criou). */ approved?: boolean }
  // Agenda v2: outra pessoa mexeu no horário DO profissional (aviso a ele). `whenLabel`/`fromLabel` já vêm no fuso da org; sem dado do cliente.
  | { type: "appointment_changed_by_other"; kind: "booked" | "rescheduled" | "moved_in" | "moved_out" | "cancelled" | "undone" | "restored" | "reinstated" | "unapproved"; actorName?: string; byAi?: boolean; serviceName: string; whenLabel: string; fromLabel?: string; people?: number }
  | { type: "appointment_suggestion"; kind: "confirmou" | "remarcou" | "cancelou" | "aprovar" | "substituir" | "correcao"; contactName?: string; whenLabel?: string; /** Substituir: o horário do pedido antigo. */ fromLabel?: string }
  // Suporte: `count` = respostas agrupadas ainda não lidas; `subject` é o assunto que o próprio membro escreveu.
  | { type: "support_reply"; ticketNumber: number; subject?: string; kind: "reply" | "resolved"; count?: number }
  // REST/MCP: um agente pede a um humano um ato que só pessoa faz. `entityName` = nome da campanha/publicação quando há.
  | { type: "approval_requested"; kind: "campaign_launch" | "group_post_activate" | "opt_out_remove" | "custom"; actorName?: string; entityName?: string; note?: string }
  | { type: "webhook_auto_disabled"; webhookName: string; reason?: string }
  // Contatos fora do CRM: sem nome do contato; só a etapa do negócio, o número conectado e "••• 1234".
  | { type: "private_contact_removed"; actorName?: string; stageName?: string; channelName?: string; phoneLast4?: string }
  // Catálogo: só o nome do item e o motivo (nunca preço nem a observação livre).
  | { type: "catalog_flag"; itemName: string; reason: "price" | "availability" | "photo" | "info" | "other"; actorName?: string };

export type CopyOptions = {
  timeZone?: string | null;
  now?: number;
  /** Idioma de interface de quem RECEBE (`memberUiLocale(recipient)`); ausente = português. */
  locale?: UiLocale;
};

// ---------------------------------------------------------------------------
// Grafemas
// ---------------------------------------------------------------------------

export function hasIntlSegmenter(): boolean {
  return typeof Intl !== "undefined" && typeof (Intl as { Segmenter?: unknown }).Segmenter === "function";
}

const ZWJ = 0x200d;
const isVariationSelector = (cp: number) => (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef);
const isSkinTone = (cp: number) => cp >= 0x1f3fb && cp <= 0x1f3ff;
const isTag = (cp: number) => cp >= 0xe0020 && cp <= 0xe007f;
const isRegionalIndicator = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;
const MARK = /\p{M}/u;

/** Fallback sem `Intl.Segmenter`: code points com junção das sequências comuns. */
function clustersByCodePoint(text: string): string[] {
  const out: string[] = [];
  let prevZwj = false;
  let riOpen = false; // primeira metade de uma bandeira à espera da segunda
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const joins =
      out.length > 0 &&
      (prevZwj ||
        cp === ZWJ ||
        isVariationSelector(cp) ||
        isSkinTone(cp) ||
        isTag(cp) ||
        MARK.test(ch) ||
        (riOpen && isRegionalIndicator(cp)));
    if (joins) {
      out[out.length - 1] += ch;
      if (isRegionalIndicator(cp)) riOpen = false;
    } else {
      out.push(ch);
      riOpen = isRegionalIndicator(cp);
    }
    prevZwj = cp === ZWJ;
  }
  return out;
}

export function splitGraphemes(text: string, opts: { useSegmenter?: boolean } = {}): string[] {
  const use = opts.useSegmenter ?? hasIntlSegmenter();
  if (use) {
    const Seg = (Intl as unknown as { Segmenter: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
    return Array.from(new Seg(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
  }
  return clustersByCodePoint(text);
}

/** Corta em `max` grafemas (o "…" conta como um). Nunca parte emoji, família ou bandeira. */
export function truncateGraphemes(text: string, max: number, opts: { useSegmenter?: boolean } = {}): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const parts = splitGraphemes(clean, opts);
  if (parts.length <= max) return clean;
  return `${parts.slice(0, Math.max(1, max - 1)).join("").trimEnd()}…`;
}

// ---------------------------------------------------------------------------
// PII
// ---------------------------------------------------------------------------

const EMAIL_RE = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
// Sequência com ≥ 8 dígitos (com +, espaço, parênteses, ponto ou hífen no meio).
const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/g;

/** Tira e-mails e números longos (telefone, CPF) de um trecho livre. */
export function scrubPii(text: string, locale?: UiLocale): string {
  const { email, phone } = dictionaryFor(locale).pii;
  return text
    .replace(EMAIL_RE, email)
    .replace(PHONE_RE, (m) => (m.replace(/\D/g, "").length >= 8 ? phone : m));
}

/** Nome exibível: telefone/e-mail (ou vazio) vira o rótulo genérico. */
export function safeName(name: string | null | undefined, max: number, fallback: string): string {
  const raw = (name ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return fallback;
  const scrubbed = scrubPii(raw).replace(/\[(?:e-mail|telefone)\]/g, "").replace(/\s+/g, " ").trim();
  if (!/[\p{L}]/u.test(scrubbed)) return fallback;
  return truncateGraphemes(scrubbed, max);
}

export const contactLabel = (name?: string | null, locale?: UiLocale) =>
  safeName(name, CONTACT_MAX, locale ? dictionaryFor(locale).fallback.contact : CONTACT_FALLBACK);
const entity = (name: string | null | undefined, fallback: string) => safeName(name, NAME_MAX, fallback);

function bodyOf(text: string | null | undefined, locale?: UiLocale): string | undefined {
  const raw = (text ?? "").trim();
  if (!raw) return undefined;
  return truncateGraphemes(scrubPii(raw, locale), BODY_MAX);
}

// ---------------------------------------------------------------------------
// Datas no fuso da org
// ---------------------------------------------------------------------------

function dayKey(ts: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ts);
}

export function formatTimeInZone(ts: number, timeZone?: string | null, locale?: UiLocale): string {
  return new Intl.DateTimeFormat(dictionaryFor(locale).intl, {
    timeZone: safeTimezone(timeZone),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ts);
}

/** "às 14:30" / "amanhã às 14:30" / "ontem às 14:30" / "em 08/11 às 14:30" (e o equivalente em es/en). */
export function whenLabel(ts: number, opts: CopyOptions): string {
  const W = dictionaryFor(opts.locale).when;
  const tz = safeTimezone(opts.timeZone);
  const time = formatTimeInZone(ts, tz, opts.locale);
  const dateOf = () =>
    new Intl.DateTimeFormat(dictionaryFor(opts.locale).intl, { timeZone: tz, day: "2-digit", month: "2-digit" }).format(ts);
  if (opts.now === undefined) return W.onDate(dateOf(), time);
  const day = dayKey(ts, tz);
  const DAY = 24 * 60 * 60 * 1000;
  if (day === dayKey(opts.now, tz)) return W.today(time);
  if (day === dayKey(opts.now + DAY, tz)) return W.tomorrow(time);
  if (day === dayKey(opts.now - DAY, tz)) return W.yesterday(time);
  return W.onDate(dateOf(), time);
}

// ---------------------------------------------------------------------------
// Datas já formatadas que chegam de fora ("10/11/2026", "2026-11")
// ---------------------------------------------------------------------------

const MONTH_ABBR = {
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
} as const;

/**
 * Data ou mês que o chamador formatou em DD/MM/AAAA, "AAAA-MM" ou "MM/AAAA" → idioma de quem recebe.
 * Português e o que não reconhece passam como vieram. Espanhol mantém DD/MM/AAAA (é a ordem dele);
 * inglês vira mês abreviado ("Nov 10, 2026") para não ter leitura dupla DD/MM × MM/DD.
 */
export function localizeDateText(text: string | undefined, locale?: UiLocale): string | undefined {
  if (!text || !locale || locale === "pt-BR") return text;
  const months = MONTH_ABBR[locale];
  const full = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (full) {
    const name = months[Number(full[2]) - 1];
    return locale === "en" && name ? `${name} ${Number(full[1])}, ${full[3]}` : text;
  }
  const ym = /^(\d{4})-(\d{2})$/.exec(text);
  const my = /^(\d{2})\/(\d{4})$/.exec(text);
  const [year, month] = ym ? [ym[1], ym[2]] : my ? [my[2], my[1]] : [undefined, undefined];
  const name = month ? months[Number(month) - 1] : undefined;
  return name ? `${name} ${year}` : text;
}

/** "AAAA-MM-DD" → "10/11" (pt/es) ou "Nov 10" (en); inválido = undefined. */
export function shortIsoDate(iso: string | undefined, locale?: UiLocale): string | undefined {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!m) return undefined;
  if (locale === "en") return `${MONTH_ABBR.en[Number(m[2]) - 1]} ${Number(m[3])}`;
  return `${m[3]}/${m[2]}`;
}

// ---------------------------------------------------------------------------
// Prévia de mensagem (multilíngue)
// ---------------------------------------------------------------------------

export type PreviewMessage = {
  content: string;
  contentType: string;
  translatedText?: string;
  transcriptText?: string;
  metadata?: Record<string, unknown> | null;
};

/** "inglês", "espanhol", "português (Portugal)" — para "(traduzido do …)"; es/en pelo `Intl.DisplayNames`. */
function languageLower(code: string, locale?: UiLocale): string {
  if (locale && locale !== "pt-BR") {
    try {
      const shown = new Intl.DisplayNames([dictionaryFor(locale).intl], { type: "language" }).of(code);
      if (shown) return locale === "es" ? shown.charAt(0).toLowerCase() + shown.slice(1) : shown;
    } catch {
      /* código fora do padrão BCP 47: cai no nome em português */
    }
  }
  const name = languageName(code);
  return name ? name.charAt(0).toLowerCase() + name.slice(1) : code;
}

/**
 * Texto de UMA mensagem do cliente para a prévia: tradução pronta da org
 * (`metadata.translation.status === "done"` + `translatedText`) com
 * "(traduzido do inglês)"; senão o original. Mídia vira rótulo curto.
 */
export function translatedPreview(
  m: Pick<PreviewMessage, "translatedText" | "metadata">,
  /** Idioma da equipe da org (`resolveTranslationSettings(org).teamLanguage`); ausente = pt-BR. */
  teamLanguage?: string,
  /** Idioma de interface de quem lê (ausente = português). */
  locale?: UiLocale
): string | undefined {
  const t = m.metadata?.translation as { status?: string; sourceLang?: string } | undefined;
  if (t?.status !== "done" || !m.translatedText?.trim()) return undefined;
  const team = teamLanguage || DEFAULT_TEAM_LANGUAGE;
  const lang = t.sourceLang && !sameLanguage(t.sourceLang, team) ? t.sourceLang : undefined;
  return lang
    ? dictionaryFor(locale).media.translatedFrom(m.translatedText.trim(), languageLower(lang, locale))
    : m.translatedText.trim();
}

export function messagePreview(m: PreviewMessage, teamLanguage?: string, locale?: UiLocale): string {
  const translated = translatedPreview(m, teamLanguage, locale);
  if (translated) return translated;
  const M = dictionaryFor(locale).media;
  const text = m.content?.trim() ?? "";
  switch (m.contentType) {
    case "image":
      return text && !/^\[[^\]]*\]$/.test(text) ? M.photoWith(text) : M.photo;
    case "audio":
      return m.transcriptText?.trim() ? M.audioWith(m.transcriptText.trim()) : M.audio;
    case "file":
      return M.file;
    default:
      return text;
  }
}

// ---------------------------------------------------------------------------
// Formatador
// ---------------------------------------------------------------------------

export function notificationCopy(input: CopyInput, opts: CopyOptions = {}): NotificationCopy {
  const L = dictionaryFor(opts.locale);
  const F = L.fallback;
  const body = (text: string | null | undefined) => bodyOf(text, opts.locale);
  const contactOf = (name?: string | null) => contactLabel(name, opts.locale);
  const ent = (name: string | null | undefined, fallback: string) => entity(name, fallback);
  switch (input.type) {
    case "task_assigned": {
      const task = ent(input.taskTitle, F.task);
      const due = input.dueAt ? L.task_assigned.due(whenLabel(input.dueAt, opts)) : "";
      return {
        title: input.actorName ? L.task_assigned.titleBy(ent(input.actorName, F.someone)) : L.task_assigned.titleNew,
        body: body(`${task}${due}`),
      };
    }
    case "task_comment_mention":
      return {
        title: L.task_comment_mention.title(ent(input.actorName, F.someone), ent(input.taskTitle, F.aTask)),
        body: body(input.excerpt),
      };
    case "task_due_soon": {
      const task = ent(input.taskTitle, F.task);
      const T = L.task_due_soon;
      return {
        title: input.snoozed
          ? T.snoozed(task)
          : input.dueNow
          ? T.dueNow(task)
          : input.dueAt
            ? T.due(task, whenLabel(input.dueAt, opts))
            : T.soon(task),
        body: T.body,
      };
    }
    case "task_overdue":
      return {
        title: L.task_overdue.title(ent(input.taskTitle, F.task)),
        body: input.dueAt ? L.task_overdue.body(whenLabel(input.dueAt, opts)) : undefined,
      };
    case "handoff_requested": {
      const who = input.fromHumanName ? ent(input.fromHumanName, F.someone) : F.ai;
      return { title: L.handoff_requested.title(who, contactOf(input.contactName)), body: body(input.reason) };
    }
    case "handoff_resolved": {
      const actor = ent(input.actorName, F.someone);
      const contact = contactOf(input.contactName);
      return {
        title: input.outcome === "accepted" ? L.handoff_resolved.accepted(actor, contact) : L.handoff_resolved.rejected(actor, contact),
      };
    }
    case "ai_draft_pending": {
      const n = Math.max(1, input.count ?? 1);
      const where = input.groupName ? L.ai_draft_pending.inGroup(ent(input.groupName, F.group)) : contactOf(input.contactName);
      return {
        title: n === 1 ? L.ai_draft_pending.one(where) : L.ai_draft_pending.many(n, where),
        body: L.ai_draft_pending.body,
      };
    }
    case "campaign_completed":
      return {
        title: L.campaign_completed.title(ent(input.campaignName, F.unnamed)),
        body: L.campaign_completed.body(input.sent, input.failed, input.replied),
      };
    case "campaign_paused":
      return { title: L.campaign_paused.title(ent(input.campaignName, F.unnamed)), body: body(input.reason) };
    case "group_joined":
      return { title: L.group_joined.title(ent(input.groupName, F.unnamed)), body: L.group_joined.body };
    case "group_mention": {
      const group = ent(input.groupName, F.aGroup);
      const n = Math.max(1, input.count ?? 1);
      const title = input.keyword
        ? L.group_mention.keyword(truncateGraphemes(input.keyword, 24), group, n > 1 ? ` (${n})` : "")
        : n === 1
          ? L.group_mention.one(group)
          : L.group_mention.many(n, group);
      const sender = safeName(input.senderName, CONTACT_MAX, F.aMember);
      return { title, body: body(input.preview ? `${sender}: ${input.preview}` : undefined) };
    }
    case "group_post_pending":
      return { title: L.group_post_pending.title(ent(input.postName, F.unnamed)), body: body(input.preview) };
    case "group_post_failed":
      return { title: L.group_post_failed[input.kind](ent(input.postName, F.unnamed)), body: body(input.reason ?? (input.noneReceived ? L.group_post_failed.noneReceived : undefined)) };
    case "group_opportunity":
      return {
        title: L.group_opportunity.title(input.tipo !== undefined ? L.group_opportunity.label(input.tipo) : input.label, ent(input.groupName, F.unnamed)),
        body: body(`${safeName(input.memberName, CONTACT_MAX, F.aMember)}: ${input.summary}`),
      };
    case "group_digest":
      return { title: L.group_digest.title(ent(input.groupName, F.groupLower)), body: body(input.summary) };
    case "ai_followup_needs_human": {
      const T = L.ai_followup_needs_human;
      const title = input.askedTeam
        ? input.contactName ? T.askedTeamNamed(contactOf(input.contactName)) : T.askedTeam
        : input.contactName ? T.titleNamed(contactOf(input.contactName)) : T.title;
      return {
        title,
        body: body(input.taskTitle ? `${input.taskTitle} · ${input.reason}` : input.reason),
      };
    }
    case "conversation_transferred": {
      const T = L.conversation_transferred;
      const actor = ent(input.actorName, F.someone);
      const contact = contactOf(input.contactName);
      const title =
        input.kind === "assign"
          ? T.assign(actor, contact)
          : input.departmentName !== undefined
            ? T.toDepartment(actor, contact, ent(input.departmentName, F.sector))
            : T.toYou(actor, contact);
      return { title, body: body(input.note) };
    }
    case "conversation_returned_to_ai": {
      const T = L.conversation_returned_to_ai;
      return { title: T.title(contactOf(input.contactName)), body: T.body(input.hours) };
    }
    case "channel_session_lost": {
      const T = L.channel_session_lost;
      if (input.provider === "whatsapp") {
        return { title: T.whatsapp(ent(input.channelName, F.number)), body: body(input.detail) };
      }
      const label = ent(input.channelName, F.page);
      const page = T.pageLabel(label);
      if (input.state === "revoked") return { title: T.revoked(page), body: body(input.detail) };
      if (input.state === "reauth_required") return { title: T.reauth(page), body: body(input.detail) };
      return { title: T.reconnect(label), body: T.reconnectBody };
    }
    case "ai_spend_warning":
      return {
        title: L.ai_spend_warning.title(Math.round(input.pct)),
        body: L.ai_spend_warning.body(input.costBrl, input.capBrl, localizeDateText(input.month, opts.locale) ?? input.month),
      };
    case "ai_spend_reached":
      return input.blockMode
        ? {
            title: L.ai_spend_reached.blockTitle,
            body: body(L.ai_spend_reached.blockBody(input.costBrl, input.capBrl)),
          }
        : {
            title: L.ai_spend_reached.title,
            body: L.ai_spend_reached.body(input.costBrl, input.capBrl),
          };
    case "new_message": {
      const n = Math.max(1, input.count);
      const contact = contactOf(input.contactName);
      return {
        title: n === 1 ? L.new_message.one(contact) : L.new_message.many(n, contact),
        body: body(input.preview),
      };
    }
    case "plan_usage_warning": {
      const T = L.plan_usage_warning;
      const pct = Math.round(input.pct);
      return {
        title: T.title(input.meter === "ai" ? T.meterAi : T.meterCampaign, pct),
        body: T.body(localizeDateText(input.month, opts.locale) ?? input.month, pct),
      };
    }
    case "plan_usage_reached": {
      const T = L.plan_usage_reached;
      return input.meter === "ai"
        ? { title: T.aiTitle, body: input.overageEnabled ? T.aiBodyOverage : T.aiBodyNoOverage }
        : { title: T.campaignTitle, body: T.campaignBody };
    }
    case "plan_overage_cap_reached":
      return { title: L.plan_overage_cap_reached.title, body: L.plan_overage_cap_reached.body(input.capBrl) };
    case "trial_ending": {
      const T = L.trial_ending;
      const endsAt = localizeDateText(input.endsAt, opts.locale) ?? input.endsAt;
      return {
        title: T.title(input.daysLeft),
        body: input.cardPending ? T.cardPendingBody(endsAt) : T.body(endsAt),
      };
    }
    case "plan_read_only": {
      const T = L.plan_read_only;
      if (input.reason === "trial_ended") return { title: T.trialEndedTitle, body: T.trialEndedBody(localizeDateText(input.endsAt, opts.locale)) };
      return { title: T.title, body: T.body };
    }
    case "plan_payment_overdue": {
      const T = L.plan_payment_overdue;
      if (input.cardRefused) {
        const charge = T.charge(input.amountBrl);
        return {
          title: T.cardTitle,
          body: input.worksUntil ? T.cardUntil(charge, localizeDateText(input.worksUntil, opts.locale) ?? input.worksUntil) : T.cardOngoing(charge),
        };
      }
      return { title: T.title, body: T.body(localizeDateText(input.dueDate, opts.locale)) };
    }
    case "plan_payment_received": {
      const T = L.plan_payment_received;
      return input.cardSwitch
        ? { title: T.cardTitle, body: T.cardBody(input.amountBrl, input.planLabel) }
        : { title: T.title, body: T.body(input.amountBrl, input.planLabel) };
    }
    case "plan_charge_upcoming": {
      const T = L.plan_charge_upcoming;
      const when = input.dueDate ? T.onDate(localizeDateText(input.dueDate, opts.locale) ?? input.dueDate) : T.soon;
      const what = input.amountBrl ?? T.nextCharge;
      return {
        title: T.title,
        body: input.paymentMethod === "card" ? T.cardBody(when, what) : T.invoiceBody(when, what, input.planLabel),
      };
    }
    case "plan_changed":
      return { title: L.plan_changed.title, body: L.plan_changed.body(input.planLabel) };
    case "plan_change_scheduled":
      return { title: L.plan_change_scheduled.title, body: L.plan_change_scheduled.body(input.planLabel, localizeDateText(input.effectiveAt, opts.locale) ?? input.effectiveAt) };
    case "plan_cancel_scheduled":
      return { title: L.plan_cancel_scheduled.title, body: L.plan_cancel_scheduled.body(localizeDateText(input.endsAt, opts.locale) ?? input.endsAt) };
    case "plan_canceled":
      return { title: L.plan_canceled.title, body: L.plan_canceled.body };
    case "plan_refunded": {
      const T = L.plan_refunded;
      return input.duplicate
        ? { title: T.duplicateTitle, body: T.duplicateBody(input.amountBrl) }
        : { title: T.title, body: T.body(input.amountBrl) };
    }
    case "appointment_no_outcome": {
      const T = L.appointment_no_outcome;
      const n = Math.max(0, Math.floor(input.count));
      const title = input.capped ? T.capped(n) : n === 1 ? T.one : T.many(n);
      return { title, body: T.body };
    }
    case "appointment_pending_approval": {
      const T = L.appointment_pending_approval;
      if (input.receipt === "late") return { title: T.receiptLateTitle(input.firstName), body: T.receiptLateBody(input.label) };
      if (input.receipt === "arrived") return { title: T.receiptTitle(input.firstName), body: T.receiptBody(input.label) };
      if (input.expiredOwn) return { title: T.expiredOwnTitle, body: T.expiredBody };
      if (input.expiredCount !== undefined) {
        const n = Math.max(1, Math.floor(input.expiredCount));
        return { title: n === 1 ? T.expiredOne : T.expiredMany(n), body: T.expiredBody };
      }
      if (input.dailyCap !== undefined) {
        const n = Math.max(1, Math.floor(input.dailyCap));
        return { title: T.dailyCapTitle(n), body: T.dailyCapBody(input.label) };
      }
      return { title: input.firstName ? T.titleNamed(input.firstName) : T.title, body: T.body(input.label) };
    }
    case "appointment_ai_booked": {
      const T = L.appointment_ai_booked;
      if (input.kind === "rescheduled") return { title: T.rescheduledTitle, body: T.rescheduledBody(input.fromLabel, input.label) };
      if (input.kind === "cancelled") return { title: T.cancelledTitle, body: T.cancelledBody(input.label) };
      if (input.kind === "withdrawn") return { title: T.withdrawnTitle, body: T.withdrawnBody(input.label) };
      return { title: T.bookedTitle, body: T.bookedBody(input.label) };
    }
    case "appointment_changed_by_other": {
      const T = L.appointment_changed_by_other;
      const who = input.byAi ? F.ai : ent(input.actorName, F.someone);
      const what = ent(input.serviceName, F.service);
      const when = ent(input.whenLabel, F.theTime);
      const from = ent(input.fromLabel, F.prevTime);
      const group = input.people && input.people > 1 ? T.group(input.people) : "";
      switch (input.kind) {
        case "booked":
          return { title: T.booked.title(who, what, when), body: T.booked.body(group) };
        case "rescheduled":
          return { title: T.rescheduled.title(who, what, from, when), body: T.rescheduled.body };
        case "moved_in":
          return { title: T.moved_in.title(who, what, when), body: T.moved_in.body };
        case "moved_out":
          return { title: T.moved_out.title(who, what, from), body: T.moved_out.body };
        case "cancelled":
          return { title: T.cancelled.title(who, what, when), body: T.cancelled.body(group) };
        case "undone":
          return { title: T.undone.title(who, what, when), body: T.undone.body(group) };
        case "reinstated":
          return { title: T.reinstated.title(who, what, when), body: T.reinstated.body };
        case "unapproved":
          return { title: T.unapproved.title(who, what, when), body: T.unapproved.body };
        default:
          return { title: T.restored.title(who, what, when), body: T.restored.body };
      }
    }
    case "appointment_created": {
      const T = L.appointment_created;
      const when = ent(input.whenLabel, F.theTime);
      const who = contactOf(input.contactName);
      if (input.approved) return { title: T.approvedTitle(who, when), body: T.tail };
      return { title: T.title(who, when), body: input.inConflict ? T.conflictBody(T.tail) : T.tail };
    }
    case "appointment_suggestion": {
      const T = L.appointment_suggestion;
      const who = contactOf(input.contactName);
      const when = input.whenLabel ? ent(input.whenLabel, "") : "";
      switch (input.kind) {
        case "remarcou":
          return { title: T.remarcou.title(who), body: T.remarcou.body(when) };
        case "cancelou":
          return { title: T.cancelou.title(who), body: T.cancelou.body };
        case "aprovar":
          return { title: T.aprovar.title(who), body: T.aprovar.body(when) };
        case "substituir":
          return {
            title: T.substituir.title(who),
            body: T.substituir.body(input.fromLabel ? ent(input.fromLabel, "") : undefined, when),
          };
        case "correcao":
          return { title: T.correcao.title(who), body: T.correcao.body(when) };
        default:
          return {
            title: T.confirmou.title,
            body: when ? T.confirmou.bodyWhen(who, when) : T.confirmou.body(who),
          };
      }
    }
    case "webhook_auto_disabled": {
      const T = L.webhook_auto_disabled;
      // `reason` vem do worker de entregas (texto técnico do servidor), não é traduzido.
      return { title: T.title(ent(input.webhookName, T.noName)), body: bodyOf(input.reason ?? T.body) };
    }
    case "support_reply": {
      const T = L.support_reply;
      const ref = `#${Math.max(0, Math.floor(input.ticketNumber))}`;
      const n = Math.max(1, Math.floor(input.count ?? 1));
      const title = input.kind === "resolved" ? T.resolved(ref) : n === 1 ? T.one(ref) : T.many(ref, n);
      return { title, body: body(input.subject) };
    }
    case "approval_requested": {
      const T = L.approval_requested;
      const who = ent(input.actorName ?? "", T.agent);
      const name = input.entityName ? ` ${entity(input.entityName, "")}`.trimEnd() : "";
      const title =
        input.kind === "campaign_launch"
          ? T.campaign(who, name)
          : input.kind === "group_post_activate"
            ? T.groupPost(who, name)
            : input.kind === "opt_out_remove"
              ? T.optOut(who)
              : T.custom(who);
      return { title, body: bodyOf(input.note) };
    }
    case "catalog_flag": {
      const T = L.catalog_flag;
      return { title: T.title(ent(input.actorName, F.someone), ent(input.itemName, T.item)), body: T.reasons[input.reason] };
    }
    case "private_contact_removed": {
      const T = L.private_contact_removed;
      const actor = ent(input.actorName, F.someone);
      const stage = input.stageName ? T.stage(ent(input.stageName, F.funnelOf)) : null;
      const where = [ent(input.channelName, F.number), input.phoneLast4].filter(Boolean).join(" ");
      return { title: T.title(actor), body: stage ? `${stage} · ${where}` : where };
    }
    case "lead_assigned": {
      const lead = contactOf(input.leadTitle);
      return {
        title: input.actorName ? L.lead_assigned.by(ent(input.actorName, F.someone), lead) : L.lead_assigned.title(lead),
      };
    }
    case "appointment_conflict": {
      const T = L.appointment_conflict;
      const what = input.resourceName ? ent(input.resourceName, F.aResource) : F.aResource;
      const cause =
        input.kind === "resource_closed"
          ? T.closed(what, input.dateLabel)
          : input.kind === "capacity"
            ? T.capacity(what)
            : T.removed(what);
      if (input.problem) return { title: T.problemTitle, body: T.problemBody(cause, input.count) };
      return { title: input.count === 1 ? T.one : T.many(input.count), body: T.body(cause) };
    }
  }
}

/** Todos os tipos que o formatador cobre (paridade com o schema). */
export const COPY_TYPES = [
  "task_assigned",
  "task_comment_mention",
  "task_due_soon",
  "task_overdue",
  "handoff_requested",
  "handoff_resolved",
  "ai_draft_pending",
  "campaign_completed",
  "campaign_paused",
  "group_joined",
  "group_mention",
  "group_post_pending",
  "group_post_failed",
  "group_opportunity",
  "group_digest",
  "ai_followup_needs_human",
  "conversation_transferred",
  "conversation_returned_to_ai",
  "channel_session_lost",
  "ai_spend_warning",
  "ai_spend_reached",
  "new_message",
  "lead_assigned",
  "plan_usage_warning",
  "plan_usage_reached",
  "plan_overage_cap_reached",
  "trial_ending",
  "plan_read_only",
  "plan_payment_overdue",
  "plan_payment_received",
  "plan_charge_upcoming",
  "plan_changed",
  "plan_change_scheduled",
  "plan_cancel_scheduled",
  "plan_canceled",
  "plan_refunded",
  "appointment_conflict",
  "appointment_no_outcome",
  "appointment_pending_approval",
  "appointment_created",
  "appointment_suggestion",
  "appointment_ai_booked",
  "appointment_changed_by_other",
  "support_reply",
  "approval_requested",
  "webhook_auto_disabled",
  "private_contact_removed",
  "catalog_flag",
] as const satisfies readonly CopyInput["type"][];
