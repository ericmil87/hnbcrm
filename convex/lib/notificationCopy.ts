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
  | { type: "group_post_failed"; postName: string; reason?: string; kind: "paused" | "not_sent" | "ai_failed" }
  | { type: "group_opportunity"; groupName: string; label: string; memberName?: string; summary: string }
  | { type: "group_digest"; groupName: string; summary: string }
  | { type: "ai_followup_needs_human"; contactName?: string; taskTitle?: string; reason: string }
  | {
      type: "conversation_transferred";
      kind: "assign" | "transfer";
      actorName: string;
      contactName?: string;
      departmentName?: string;
      note?: string;
    }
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
  | { type: "appointment_pending_approval"; label?: string; /** Primeiro nome do cliente: SÓ para quem pode ver esse cliente (carteira); ausente = texto sem nome. */ firstName?: string; /** Primeiro pedido do dia que virou pendente pelo teto diário da IA na org (`ai.maxAiBookingsPerOrgPerDay`). */ dailyCap?: number; /** Pedidos que venceram sem resposta (job da agenda): UM aviso por org por passada, com a contagem. */ expiredCount?: number; /** Aviso ao profissional (sem a contagem da org): pedidos DELE venceram. */ expiredOwn?: boolean }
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
  | { type: "private_contact_removed"; actorName?: string; stageName?: string; channelName?: string; phoneLast4?: string };

export type CopyOptions = { timeZone?: string | null; now?: number };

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
export function scrubPii(text: string): string {
  return text
    .replace(EMAIL_RE, "[e-mail]")
    .replace(PHONE_RE, (m) => (m.replace(/\D/g, "").length >= 8 ? "[telefone]" : m));
}

/** Nome exibível: telefone/e-mail (ou vazio) vira o rótulo genérico. */
export function safeName(name: string | null | undefined, max: number, fallback: string): string {
  const raw = (name ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return fallback;
  const scrubbed = scrubPii(raw).replace(/\[(?:e-mail|telefone)\]/g, "").replace(/\s+/g, " ").trim();
  if (!/[\p{L}]/u.test(scrubbed)) return fallback;
  return truncateGraphemes(scrubbed, max);
}

export const contactLabel = (name?: string | null) => safeName(name, CONTACT_MAX, CONTACT_FALLBACK);
const entity = (name: string | null | undefined, fallback: string) => safeName(name, NAME_MAX, fallback);

function bodyOf(text: string | null | undefined): string | undefined {
  const raw = (text ?? "").trim();
  if (!raw) return undefined;
  return truncateGraphemes(scrubPii(raw), BODY_MAX);
}

// ---------------------------------------------------------------------------
// Datas no fuso da org
// ---------------------------------------------------------------------------

function dayKey(ts: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ts);
}

export function formatTimeInZone(ts: number, timeZone?: string | null): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: safeTimezone(timeZone),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ts);
}

/** "às 14:30" / "amanhã às 14:30" / "ontem às 14:30" / "em 08/11 às 14:30". */
export function whenLabel(ts: number, opts: CopyOptions): string {
  const tz = safeTimezone(opts.timeZone);
  const time = formatTimeInZone(ts, tz);
  if (opts.now === undefined) {
    const date = new Intl.DateTimeFormat("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit" }).format(ts);
    return `em ${date} às ${time}`;
  }
  const day = dayKey(ts, tz);
  const DAY = 24 * 60 * 60 * 1000;
  if (day === dayKey(opts.now, tz)) return `às ${time}`;
  if (day === dayKey(opts.now + DAY, tz)) return `amanhã às ${time}`;
  if (day === dayKey(opts.now - DAY, tz)) return `ontem às ${time}`;
  const date = new Intl.DateTimeFormat("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit" }).format(ts);
  return `em ${date} às ${time}`;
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

/** "inglês", "espanhol", "português (Portugal)" — para "(traduzido do …)". */
function languageLower(code: string): string {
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
  teamLanguage?: string
): string | undefined {
  const t = m.metadata?.translation as { status?: string; sourceLang?: string } | undefined;
  if (t?.status !== "done" || !m.translatedText?.trim()) return undefined;
  const team = teamLanguage || DEFAULT_TEAM_LANGUAGE;
  const lang = t.sourceLang && !sameLanguage(t.sourceLang, team) ? t.sourceLang : undefined;
  return lang ? `${m.translatedText.trim()} (traduzido do ${languageLower(lang)})` : m.translatedText.trim();
}

export function messagePreview(m: PreviewMessage, teamLanguage?: string): string {
  const translated = translatedPreview(m, teamLanguage);
  if (translated) return translated;
  const text = m.content?.trim() ?? "";
  switch (m.contentType) {
    case "image":
      return text && !/^\[[^\]]*\]$/.test(text) ? `Foto: ${text}` : "Foto";
    case "audio":
      return m.transcriptText?.trim() ? `Áudio: ${m.transcriptText.trim()}` : "Áudio";
    case "file":
      return "Arquivo";
    default:
      return text;
  }
}

// ---------------------------------------------------------------------------
// Formatador
// ---------------------------------------------------------------------------

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

export function notificationCopy(input: CopyInput, opts: CopyOptions = {}): NotificationCopy {
  switch (input.type) {
    case "task_assigned": {
      const task = entity(input.taskTitle, "Tarefa");
      const due = input.dueAt ? ` · vence ${whenLabel(input.dueAt, opts)}` : "";
      return {
        title: input.actorName ? `${entity(input.actorName, "Alguém")} atribuiu uma tarefa a você` : "Nova tarefa para você",
        body: bodyOf(`${task}${due}`),
      };
    }
    case "task_comment_mention":
      return {
        title: `${entity(input.actorName, "Alguém")} mencionou você em ${entity(input.taskTitle, "uma tarefa")}`,
        body: bodyOf(input.excerpt),
      };
    case "task_due_soon": {
      const task = entity(input.taskTitle, "Tarefa");
      return {
        title: input.snoozed
          ? `Lembrete: ${task}`
          : input.dueNow
          ? `${task} vence agora`
          : input.dueAt
            ? `${task} vence ${whenLabel(input.dueAt, opts)}`
            : `${task} vence em breve`,
        body: "Lembrete da tarefa",
      };
    }
    case "task_overdue":
      return {
        title: `Tarefa atrasada: ${entity(input.taskTitle, "Tarefa")}`,
        body: input.dueAt ? `Venceu ${whenLabel(input.dueAt, opts)}` : undefined,
      };
    case "handoff_requested": {
      const who = input.fromHumanName ? entity(input.fromHumanName, "Alguém") : "A IA";
      return { title: `${who} pediu ajuda: ${contactLabel(input.contactName)}`, body: bodyOf(input.reason) };
    }
    case "handoff_resolved": {
      const actor = entity(input.actorName, "Alguém");
      const contact = contactLabel(input.contactName);
      return {
        title:
          input.outcome === "accepted"
            ? `${actor} assumiu a conversa com ${contact}`
            : `${actor} devolveu à IA a conversa com ${contact}`,
      };
    }
    case "ai_draft_pending": {
      const n = Math.max(1, input.count ?? 1);
      const where = input.groupName ? `o grupo ${entity(input.groupName, "Grupo")}` : contactLabel(input.contactName);
      return {
        title: n === 1 ? `A IA sugeriu uma resposta para ${where}` : `A IA sugeriu ${n} respostas para ${where}`,
        body: "Resposta sugerida aguardando sua revisão",
      };
    }
    case "campaign_completed":
      return {
        title: `Campanha ${entity(input.campaignName, "sem nome")} concluída`,
        body: `${input.sent} ${plural(input.sent, "enviada", "enviadas")} · ${input.failed} ${plural(input.failed, "falha", "falhas")} · ${input.replied} ${plural(input.replied, "resposta", "respostas")}`,
      };
    case "campaign_paused":
      return {
        title: `Campanha ${entity(input.campaignName, "sem nome")} pausada por segurança`,
        body: bodyOf(input.reason),
      };
    case "group_joined":
      return {
        title: `Entrou no grupo ${entity(input.groupName, "sem nome")}`,
        body: "Marque Acompanhar para as mensagens deste grupo aparecerem em Conversas.",
      };
    case "group_mention": {
      const group = entity(input.groupName, "um grupo");
      const n = Math.max(1, input.count ?? 1);
      const title = input.keyword
        ? `${truncateGraphemes(input.keyword, 24)} no grupo ${group}${n > 1 ? ` (${n})` : ""}`
        : n === 1
          ? `Mencionaram você no grupo ${group}`
          : `${n} menções a você no grupo ${group}`;
      const sender = safeName(input.senderName, CONTACT_MAX, "Um membro");
      return { title, body: bodyOf(input.preview ? `${sender}: ${input.preview}` : undefined) };
    }
    case "group_post_pending":
      return { title: `Aprovar publicação ${entity(input.postName, "sem nome")}`, body: bodyOf(input.preview) };
    case "group_post_failed": {
      const post = entity(input.postName, "sem nome");
      const title =
        input.kind === "paused"
          ? `Publicação ${post} foi pausada`
          : input.kind === "not_sent"
            ? `Publicação ${post} não foi enviada`
            : `A IA não conseguiu escrever a publicação ${post}`;
      return { title, body: bodyOf(input.reason) };
    }
    case "group_opportunity":
      return {
        title: `${input.label} no grupo ${entity(input.groupName, "sem nome")}`,
        body: bodyOf(`${safeName(input.memberName, CONTACT_MAX, "Um membro")}: ${input.summary}`),
      };
    case "group_digest":
      return { title: `Resumo do dia: ${entity(input.groupName, "grupo")}`, body: bodyOf(input.summary) };
    case "ai_followup_needs_human":
      return {
        title: input.contactName
          ? `A IA não conseguiu fazer o follow-up: ${contactLabel(input.contactName)}`
          : "A IA não conseguiu fazer o follow-up",
        body: bodyOf(input.taskTitle ? `${input.taskTitle} · ${input.reason}` : input.reason),
      };
    case "conversation_transferred": {
      const actor = entity(input.actorName, "Alguém");
      const contact = contactLabel(input.contactName);
      const title =
        input.kind === "assign"
          ? `${actor} atribuiu a conversa com ${contact} a você`
          : input.departmentName
            ? `${actor} transferiu a conversa com ${contact} para ${entity(input.departmentName, "o setor")}`
            : `${actor} transferiu a conversa com ${contact} para você`;
      return { title, body: bodyOf(input.note) };
    }
    case "channel_session_lost": {
      if (input.provider === "whatsapp") {
        return {
          title: `WhatsApp ${entity(input.channelName, "Número")} perdeu a conexão`,
          body: bodyOf(input.detail),
        };
      }
      const label = entity(input.channelName, "Página");
      const page = /^página\b/i.test(label) ? label : `Página ${label}`;
      if (input.state === "revoked") return { title: `A autorização da ${page} foi removida`, body: bodyOf(input.detail) };
      if (input.state === "reauth_required") return { title: `${page} precisa ser reconectada`, body: bodyOf(input.detail) };
      return { title: `Reconecte ${label} para manter o acesso`, body: "Reconecte a conta para manter o acesso às mensagens." };
    }
    case "ai_spend_warning":
      return {
        title: `Gasto de IA em ${Math.round(input.pct)}% do teto do mês`,
        body: `Gasto aproximado ${input.costBrl} de ${input.capBrl} em ${input.month}.`,
      };
    case "ai_spend_reached":
      return input.blockMode
        ? {
            title: "Teto de gastos de IA atingido: IA só sugere respostas",
            body: bodyOf(
              `Gasto aproximado ${input.costBrl} de ${input.capBrl}. Os outros recursos de IA ficam suspensos até o próximo mês.`
            ),
          }
        : {
            title: "Teto de gastos de IA atingido",
            body: `Gasto aproximado ${input.costBrl} de ${input.capBrl}. A IA continua funcionando.`,
          };
    case "new_message": {
      const n = Math.max(1, input.count);
      const contact = contactLabel(input.contactName);
      return {
        title: n === 1 ? `Mensagem nova de ${contact}` : `${n} mensagens novas de ${contact}`,
        body: bodyOf(input.preview),
      };
    }
    case "plan_usage_warning":
      return {
        title: `${input.meter === "ai" ? "Atendimentos IA" : "Envios de campanha"} em ${Math.round(input.pct)}% da franquia do mês`,
        body: `Em ${input.month} você já usou ${Math.round(input.pct)}% da franquia do plano. Nada muda por enquanto.`,
      };
    case "plan_usage_reached":
      return input.meter === "ai"
        ? {
            title: "Franquia de atendimentos IA do mês atingida",
            body: input.overageEnabled
              ? "Os próximos contatos novos usam crédito ou excedente, dentro do teto que você definiu."
              : "Os próximos contatos novos recebem rascunho para a equipe enviar. Ligue o excedente em Configurações → Uso e fatura.",
          }
        : {
            title: "Franquia de envios de campanha do mês atingida",
            body: "As campanhas pausam sozinhas um pouco acima da franquia e retomam no próximo mês.",
          };
    case "plan_overage_cap_reached":
      return {
        title: "Teto do excedente atingido",
        body: `O teto de ${input.capBrl} em excedente do mês acabou: contatos novos recebem rascunho para a equipe enviar.`,
      };
    case "trial_ending":
      if (input.cardPending) {
        return {
          title: input.daysLeft <= 1 ? "Seu teste termina amanhã" : `Seu teste termina em ${input.daysLeft} dias`,
          body: `A cobrança no cartão ainda não foi concluída. Seu teste termina em ${input.endsAt}; confira o cartão em Configurações › Uso e fatura.`,
        };
      }
      return {
        title: input.daysLeft <= 1 ? "Seu teste termina amanhã" : `Seu teste termina em ${input.daysLeft} dias`,
        body: `O teste grátis acaba em ${input.endsAt}. Depois disso a conta fica em modo só leitura até você contratar um plano.`,
      };
    case "plan_read_only":
      if (input.reason === "trial_ended") {
        return {
          title: "Seu teste terminou: conta em modo só leitura",
          body: `${input.endsAt ? `O teste acabou em ${input.endsAt}. ` : ""}A IA e os envios estão pausados; você continua vendo e exportando seus dados. Contrate um plano para voltar.`,
        };
      }
      return {
        title: "Conta em modo só leitura",
        body: "A IA e os envios estão pausados. Você continua vendo seus dados e pode exportá-los. Contrate um plano para voltar.",
      };
    case "plan_payment_overdue":
      if (input.cardRefused) {
        const charge = `A cobrança${input.amountBrl ? ` de ${input.amountBrl}` : ""} foi recusada pelo banco.`;
        if (input.worksUntil) {
          return {
            title: "Não conseguimos cobrar o seu cartão",
            body: `${charge} Sua conta funciona até ${input.worksUntil} e depois fica em modo só leitura. Para cadastrar outro cartão, assine de novo em Configurações › Uso e fatura.`,
          };
        }
        return {
          title: "Não conseguimos cobrar o seu cartão",
          body: `${charge} Sua conta continua funcionando. Para trocar o cartão, vá em Configurações › Uso e fatura.`,
        };
      }
      return {
        title: "Pagamento em atraso",
        body: `${input.dueDate ? `A fatura com vencimento em ${input.dueDate} não foi paga. ` : "Há uma fatura vencida. "}A conta segue funcionando, mas pode passar para modo só leitura se o atraso continuar. Regularize pelo link da fatura em Configurações › Uso e fatura.`,
      };
    case "plan_payment_received":
      if (input.cardSwitch) {
        return {
          title: "Cartão cadastrado: cobrança automática ativa",
          body: `Recebemos ${input.amountBrl ?? "o pagamento"} no cartão novo${input.planLabel ? ` do plano ${input.planLabel}` : ""}. A forma de pagamento anterior foi encerrada; as próximas cobranças saem sozinhas no cartão.`,
        };
      }
      return {
        title: "Pagamento confirmado",
        body: `Recebemos ${input.amountBrl ?? "o pagamento"}${input.planLabel ? ` do plano ${input.planLabel}` : ""}. O recibo e a nota fiscal ficam na fatura, em Configurações › Uso e fatura.`,
      };
    case "plan_charge_upcoming": {
      const when = input.dueDate ? `em ${input.dueDate}` : "em breve";
      const what = input.amountBrl ?? "a próxima cobrança";
      return {
        title: "Cobrança a caminho",
        body:
          input.paymentMethod === "card"
            ? `Sua assinatura renova ${when}: ${what}, no cartão cadastrado.`
            : `Sua assinatura renova ${when}: ${what}${input.planLabel ? ` (plano ${input.planLabel})` : ""}. A fatura fica em Configurações › Uso e fatura.`,
      };
    }
    case "plan_changed":
      return { title: "Plano alterado", body: `Sua conta agora está no plano ${input.planLabel}.` };
    case "plan_change_scheduled":
      return {
        title: "Troca de plano agendada",
        body: `Seu plano muda para ${input.planLabel} em ${input.effectiveAt}, no fim do ciclo atual. Até lá, tudo segue como está.`,
      };
    case "plan_cancel_scheduled":
      return {
        title: "Cancelamento agendado",
        body: `Sua assinatura termina em ${input.endsAt}. Até lá você usa tudo normalmente; depois a conta fica em modo só leitura, com exportação liberada. Dá para reativar antes disso.`,
      };
    case "plan_canceled":
      return {
        title: "Assinatura cancelada",
        body: "A conta está em modo só leitura: você continua vendo e exportando seus dados. Para voltar, assine um plano em Configurações › Uso e fatura.",
      };
    case "plan_refunded":
      if (input.duplicate) {
        return {
          title: "Cobrança duplicada estornada",
          body: `Estornamos ${input.amountBrl ?? "o valor"}: era uma cobrança da assinatura anterior, paga depois da troca de plano. Ele volta pelo mesmo meio de pagamento em alguns dias.`,
        };
      }
      return {
        title: "Reembolso solicitado",
        body: `Devolvemos ${input.amountBrl ?? "o valor pago"}; ele volta pelo mesmo meio de pagamento em alguns dias. A conta ficou em modo só leitura e você ainda pode exportar seus dados.`,
      };
    case "appointment_no_outcome": {
      const n = Math.max(0, Math.floor(input.count));
      const title = input.capped
        ? `Mais de ${n} atendimentos de ontem ainda sem desfecho`
        : n === 1
          ? "1 atendimento de ontem ainda sem desfecho"
          : `${n} atendimentos de ontem ainda sem desfecho`;
      return { title, body: "Marque como concluído, falta ou cancelado para a agenda ficar em dia." };
    }
    case "appointment_pending_approval":
      if (input.expiredOwn) {
        return {
          title: "Seus pedidos de horário venceram sem resposta",
          body: "A vaga foi liberada na Agenda. Veja a fila de pendências: recuse o pedido ou marque o horário de novo para o cliente.",
        };
      }
      if (input.expiredCount !== undefined) {
        const n = Math.max(1, Math.floor(input.expiredCount));
        return {
          title: n === 1 ? "1 pedido de horário venceu sem resposta" : `${n} pedidos de horário venceram sem resposta`,
          body: "A vaga foi liberada na Agenda. Veja a fila de pendências: recuse o pedido ou marque o horário de novo para o cliente.",
        };
      }
      if (input.dailyCap !== undefined) {
        const n = Math.max(1, Math.floor(input.dailyCap));
        return {
          title: `A IA atingiu o teto de ${n} ${n === 1 ? "marcação" : "marcações"} de hoje`,
          body: `${input.label ? `${input.label}. ` : ""}Até amanhã, os horários que ela marcar aguardam a sua aprovação na fila de pendências da Agenda.`,
        };
      }
      return {
        title: input.firstName ? `A IA reservou um horário para ${input.firstName} e aguarda você` : "A IA reservou um horário e aguarda você",
        body: input.label
          ? `${input.label}. Aprove, escolha outro horário ou recuse na fila de pendências da Agenda.`
          : "Aprove, escolha outro horário ou recuse na fila de pendências da Agenda.",
      };
    case "appointment_ai_booked":
      if (input.kind === "rescheduled") {
        return {
          title: "A IA remarcou um horário a pedido do cliente",
          body: `${input.fromLabel ? `De ${input.fromLabel} ` : ""}${input.label ? `${input.fromLabel ? "para" : "Para"} ${input.label}. ` : ""}Já está na Agenda. Se não era para trocar, abra o horário na Agenda.`,
        };
      }
      if (input.kind === "cancelled") {
        return {
          title: "A IA cancelou um horário a pedido do cliente",
          body: `${input.label ? `${input.label}. ` : ""}O cliente confirmou o cancelamento na conversa e o horário foi liberado na Agenda.`,
        };
      }
      if (input.kind === "withdrawn") {
        return {
          title: "O cliente desistiu de um pedido de horário",
          body: `${input.label ? `${input.label}. ` : ""}O cliente confirmou na conversa e o pedido saiu da fila de pendências.`,
        };
      }
      return {
        title: "A IA marcou um horário sozinha",
        body: `${input.label ? `${input.label}. ` : ""}Já está na Agenda. Se não era para marcar, abra o horário para remarcar ou cancelar.`,
      };
    case "appointment_changed_by_other": {
      const who = input.byAi ? "A IA" : entity(input.actorName, "Alguém");
      const what = entity(input.serviceName, "Atendimento");
      const when = entity(input.whenLabel, "o horário");
      const from = entity(input.fromLabel, "o horário anterior");
      const group = input.people && input.people > 1 ? `Grupo de ${input.people} pessoas. ` : "";
      switch (input.kind) {
        case "booked":
          return { title: `${who} marcou: ${what}, ${when}`, body: `${group}Já está na sua agenda.` };
        case "rescheduled":
          return { title: `${who} remarcou: ${what}, de ${from} para ${when}`, body: "Confira o novo horário na Agenda." };
        case "moved_in":
          return { title: `${who} passou para a sua agenda: ${what}, ${when}`, body: "O horário era de outro profissional." };
        case "moved_out":
          return { title: `${who} tirou da sua agenda: ${what}, ${from}`, body: "O horário passou para outro profissional." };
        case "cancelled":
          return { title: `${who} cancelou: ${what}, ${when}`, body: `${group}O horário saiu da sua agenda.` };
        case "undone":
          return { title: `${who} desfez a marcação: ${what}, ${when}`, body: `${group}O horário saiu da sua agenda.` };
        case "reinstated":
          return { title: `${who} desfez o cancelamento: ${what}, ${when}`, body: "O horário voltou para a sua agenda." };
        case "unapproved":
          return { title: `${who} desfez a aprovação: ${what}, ${when}`, body: "O horário saiu da sua agenda e voltou a aguardar a equipe." };
        default:
          return { title: `${who} desfez a remarcação: ${what}, voltou para ${when}`, body: "O horário anterior voltou para a sua agenda." };
      }
    }
    case "appointment_created": {
      const when = entity(input.whenLabel, "o horário");
      const who = contactLabel(input.contactName);
      const tail = "Se não era isso, abra o horário na Agenda e toque em Desfazer.";
      if (input.approved) {
        return { title: `Aprovei o pedido de ${who} para ${when} a partir de uma confirmação no WhatsApp`, body: tail };
      }
      return {
        title: `Marquei ${who} para ${when} a partir de uma confirmação no WhatsApp`,
        body: input.inConflict ? `O horário já estava ocupado: foi para a fila de conflitos da Agenda. ${tail}` : tail,
      };
    }
    case "appointment_suggestion": {
      const who = contactLabel(input.contactName);
      const when = input.whenLabel ? entity(input.whenLabel, "") : "";
      switch (input.kind) {
        case "remarcou":
          return { title: `Parece que você remarcou ${who}`, body: `${when ? `Novo horário: ${when}. ` : ""}Abra Pendências para aplicar na Agenda.` };
        case "cancelou":
          return { title: `Parece que você cancelou ${who}`, body: "Abra Pendências para cancelar também na Agenda." };
        case "aprovar":
          return { title: `Parece que você confirmou o pedido de ${who}`, body: `${when ? `Pedido de ${when}. ` : ""}Abra Pendências para aprovar.` };
        case "substituir":
          return {
            title: `${who} já tem um pedido: substituir?`,
            body: `${input.fromLabel ? `Pedido de ${entity(input.fromLabel, "")}` : "Pedido em outro horário"}${when ? `; você confirmou ${when}` : ""}. Abra Pendências para trocar.`,
          };
        case "correcao":
          return { title: `Parece que você corrigiu o horário de ${who}`, body: `${when ? `Novo horário: ${when}. ` : ""}Abra Pendências para aplicar.` };
        default:
          return {
            title: "Parece uma confirmação de horário",
            body: when ? `Marcar ${who} ${when}? Abra Pendências para marcar.` : `Marcar ${who}? Abra Pendências para escolher dia e hora.`,
          };
      }
    }
    case "webhook_auto_disabled":
      return {
        title: `Webhook ${entity(input.webhookName, "sem nome")} desativado por falhas seguidas`,
        body: bodyOf(input.reason ?? "Confira o endereço em Configurações → Webhooks e reative."),
      };
    case "support_reply": {
      const ref = `#${Math.max(0, Math.floor(input.ticketNumber))}`;
      const n = Math.max(1, Math.floor(input.count ?? 1));
      const title =
        input.kind === "resolved"
          ? `Chamado ${ref} marcado como resolvido`
          : n === 1
            ? `O suporte respondeu o chamado ${ref}`
            : `O suporte respondeu o chamado ${ref} (${n} mensagens)`;
      return { title, body: bodyOf(input.subject) };
    }
    case "approval_requested": {
      const who = entity(input.actorName ?? "", "Um agente");
      const name = input.entityName ? ` ${entity(input.entityName, "")}`.trimEnd() : "";
      const what =
        input.kind === "campaign_launch"
          ? `lançar a campanha${name}`
          : input.kind === "group_post_activate"
            ? `ativar a publicação${name}`
            : input.kind === "opt_out_remove"
              ? "remover um opt-out"
              : "uma decisão sua";
      return { title: `${who} pede ${input.kind === "custom" ? what : `aprovação para ${what}`}`, body: bodyOf(input.note) };
    }
    case "private_contact_removed": {
      const actor = entity(input.actorName, "Alguém");
      const stage = input.stageName ? `Etapa ${entity(input.stageName, "do funil")}` : null;
      const where = [entity(input.channelName, "Número"), input.phoneLast4].filter(Boolean).join(" ");
      return {
        title: `${actor} tirou do CRM um contato com negócio aberto`,
        body: stage ? `${stage} · ${where}` : where,
      };
    }
    case "lead_assigned": {
      const lead = contactLabel(input.leadTitle);
      return {
        title: input.actorName ? `${entity(input.actorName, "Alguém")} atribuiu o lead ${lead} a você` : `Lead ${lead} atribuído a você`,
      };
    }
    case "appointment_conflict": {
      const what = input.resourceName ? entity(input.resourceName, "Um recurso") : "Um recurso";
      const cause =
        input.kind === "resource_closed"
          ? `${what} fechou${input.dateLabel ? ` em ${input.dateLabel}` : ""}`
          : input.kind === "capacity"
            ? `${what} passou a comportar menos pessoas ao mesmo tempo`
            : `${what} saiu da agenda`;
      if (input.problem) {
        return {
          title: "O fechamento não terminou por inteiro",
          body: `${cause}, mas o tratamento dos agendamentos parou antes do fim (${input.count} já foram para a fila de pendências). Confira a Agenda e, se preciso, repita o fechamento.`,
        };
      }
      return {
        title: input.count === 1 ? "1 agendamento precisa de novo lugar" : `${input.count} agendamentos precisam de novo lugar`,
        body: `${cause}. Nada foi cancelado nem avisado ao cliente: escolha outro recurso ou horário na fila de pendências da Agenda.`,
      };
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
] as const satisfies readonly CopyInput["type"][];
