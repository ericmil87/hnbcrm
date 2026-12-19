// Pure TypeScript email template builders — no Node.js APIs needed.
// Texto em `lib/emailDict/<idioma>.ts` (português é a fonte da verdade). Returns { subject, html } for each template type.

import { appUrl as resolveAppUrl } from "./lib/appUrl";
import { localizeDateText } from "./lib/notificationCopy";
import { safeTimezone } from "./lib/promptDateTime";
import type { UiLocale } from "./lib/uiLocale";
import { emailDictionary } from "./lib/emailDict";
import { ptBR } from "./lib/emailDict/ptBR";

// Identidade "Encaixe" / tema padrão "Estilo WhatsApp". Claro por padrão; o bloco `prefers-color-scheme: dark`
// da casca troca as cores por valor (seletor de atributo no `style` inline), então estas constantes são
// a única fonte e qualquer cor nova deve entrar também em `DARK_OVERRIDES`.
export const BRAND = "#008069"; // botão primário (texto branco = AA)
export const BRAND_LIGHT = "#00A884";
export const BRAND_LINK = "#006B58"; // verde escuro para links/destaques sobre branco
const BG_PAGE = "#F0F2F5";
const BG_SOFT = "#F0F2F5";
const CARD_BG = "#FFFFFF";
const TEXT_PRIMARY = "#111B21";
const TEXT_SECONDARY = "#54656F";
const BORDER_COLOR = "#E9EDEF";
const OK_COLOR = "#067647";
const WARN_COLOR = "#B54708";
const BAD_COLOR = "#B42318";
const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Par claro -> escuro, aplicado por `[style*="..."]` no modo escuro do cliente de e-mail. */
const DARK_OVERRIDES: Array<[prop: "color" | "background-color" | "background" | "border-color", light: string, dark: string]> = [
  ["background-color", BG_PAGE, "#111B21"],
  ["background-color", CARD_BG, "#202C33"],
  ["background", BG_SOFT, "#111B21"],
  ["color", TEXT_PRIMARY, "#E9EDEF"],
  ["color", TEXT_SECONDARY, "#AEBAC1"],
  ["color", BRAND_LINK, "#25D3A3"],
  ["color", OK_COLOR, "#4ADE80"],
  ["color", WARN_COLOR, "#FBBF24"],
  ["color", BAD_COLOR, "#F87171"],
];

function darkCss(): string {
  const rules = DARK_OVERRIDES.map(([prop, light, dark]) => {
    const sel = `[style*="${prop}: ${light}"]`;
    return `    ${sel} { ${prop === "background" ? "background-color" : prop}: ${dark} !important; }`;
  });
  return `  @media (prefers-color-scheme: dark) {
    .em-border { border-color: #2A3942 !important; }
${rules.join("\n")}
  }`;
}

export function baseTemplate(opts: {
  preheader: string;
  content: string;
  appUrl: string;
  /** HTML já escapado de uma linha extra no rodapé (ex.: link de descadastro). */
  footerNote?: string;
  /** Idioma de quem recebe (textos fixos da casca); ausente = português. */
  locale?: UiLocale;
}): string {
  const logoUrl = safeUrl(`${resolveAppUrl()}/brand/email-logo.png`);
  const D = emailDictionary(opts.locale).shell;
  return `<!DOCTYPE html>
<html lang="${D.htmlLang}" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>HNBCRM</title>
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    body { margin: 0; padding: 0; background-color: ${BG_PAGE}; font-family: ${FONT_STACK}; -webkit-text-size-adjust: 100%; }
    .preheader { display: none !important; visibility: hidden; opacity: 0; max-height: 0; max-width: 0; overflow: hidden; mso-hide: all; }
    @media only screen and (max-width: 480px) { .em-card { padding: 24px 20px !important; } }
${darkCss()}
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: ${BG_PAGE};">
  <span class="preheader" style="display: none; max-height: 0; overflow: hidden;">${opts.preheader}</span>
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background-color: ${BG_PAGE}; padding: 24px 12px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width: 560px;">
        <!-- Logo -->
        <tr><td style="padding: 8px 0 20px; text-align: center; font-family: ${FONT_STACK};">
          <img class="em-logo" src="${logoUrl}" width="150" height="42" alt="HNBCRM" style="display: inline-block; border: 0; outline: none; height: 42px; width: 150px; font-family: ${FONT_STACK}; font-size: 22px; font-weight: 700; line-height: 42px; color: ${TEXT_PRIMARY};" />
        </td></tr>
        <!-- Content Card -->
        <tr><td class="em-card em-border" style="background-color: ${CARD_BG}; border: 1px solid ${BORDER_COLOR}; border-radius: 16px; padding: 32px; font-family: ${FONT_STACK};">
          ${opts.content}
        </td></tr>
        <!-- Footer -->
        <tr><td style="padding-top: 24px; text-align: center; color: ${TEXT_SECONDARY}; font-family: ${FONT_STACK}; font-size: 12px; line-height: 1.5;">
          <p style="margin: 0; color: ${TEXT_SECONDARY};">${D.tagline}</p>
          ${opts.footerNote ? `<p style="margin: 4px 0 0; color: ${TEXT_SECONDARY};">${opts.footerNote}</p>` : ""}
          <p style="margin: 4px 0 0;">
            <a href="${safeUrl(`${opts.appUrl}/app/configuracoes`)}" style="color: ${BRAND_LINK}; text-decoration: underline;">${D.managePrefs}</a>
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/**
 * URL de `href`: só `https:`, `http://localhost` ou caminho do app ("/..."). Qualquer outra
 * coisa (`javascript:`, `data:`, `//host`) vira "#". Sempre escapada como atributo.
 */
export function safeUrl(url: string): string {
  const u = String(url ?? "").trim();
  const ok =
    /^https:\/\//i.test(u) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(u) ||
    (u.startsWith("/") && !u.startsWith("//") && !u.startsWith("/\\"));
  return escapeHtml(ok ? u : "#");
}

/** Assunto é texto puro (sem entidades): só tira quebras de linha (header injection). */
export function line(text: unknown): string {
  return String(text ?? "").replace(/[\r\n\u2028\u2029]+/g, " ").trim();
}

/** Cópia rasa com todo valor string escapado (números/booleanos passam). Use nos campos de texto. */
export function escapeStrings<T extends object>(data: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    out[k] = typeof v === "string" ? escapeHtml(v) : v;
  }
  return out as T;
}

export function ctaButton(label: string, url: string): string {
  return `<table cellpadding="0" cellspacing="0" role="presentation" style="margin-top: 24px;">
    <tr><td style="background-color: ${BRAND}; border-radius: 9999px; padding: 0;">
      <a href="${safeUrl(url)}" style="color: #ffffff; text-decoration: none; font-weight: 600; font-size: 16px; line-height: 20px; display: inline-block; padding: 14px 32px; border-radius: 9999px; font-family: ${FONT_STACK};">${escapeHtml(label)}</a>
    </td></tr>
  </table>`;
}

/**
 * Escapa HTML de texto que veio de FORA (gerado por LLM, escrito pelo usuário).
 * Os templates antigos interpolam dados do próprio CRM; aqui o corpo é um texto
 * livre que vai ser publicado num grupo — `<script>` nele não pode virar tag
 * dentro do e-mail de aprovação.
 */
export function escapeHtml(text: string): string {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function heading(text: string): string {
  return `<h2 style="margin: 0 0 16px; font-size: 20px; font-weight: 700; color: ${TEXT_PRIMARY};">${text}</h2>`;
}

export function paragraph(text: string): string {
  return `<p style="margin: 0 0 12px; font-size: 14px; line-height: 1.6; color: ${TEXT_SECONDARY};">${text}</p>`;
}

function infoRow(label: string, value: string): string {
  return `<tr>
    <td style="padding: 8px 0; font-size: 13px; color: ${TEXT_SECONDARY}; width: 120px; vertical-align: top;">${label}</td>
    <td style="padding: 8px 0; font-size: 13px; color: ${TEXT_PRIMARY}; vertical-align: top;">${value}</td>
  </tr>`;
}

function infoTable(rows: string): string {
  return `<table cellpadding="0" cellspacing="0" role="presentation" style="width: 100%; margin-top: 16px; border-top: 1px solid ${BORDER_COLOR}; padding-top: 12px;">
    ${rows}
  </table>`;
}


/** Nome em destaque dentro de uma frase (texto já escapado). */
function strong(escaped: string): string {
  return `<strong style="color: ${TEXT_PRIMARY};">${escaped}</strong>`;
}

/** Valor do mapa só se for chave PRÓPRIA (`origin` vem de quem chama a API: "constructor" não pode achar nada). */
function own(map: Record<string, string>, key: string | undefined): string | undefined {
  return key !== undefined && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/** Data "DD/MM/AAAA" (ou mês) que o chamador formatou em português → idioma de quem recebe, já escapada. */
function dateText(text: string, locale: UiLocale | undefined): string {
  return escapeHtml(localizeDateText(text, locale) ?? text);
}

/** Tag `Intl` do idioma do e-mail (data e hora dentro do texto). */
function intlTag(locale: UiLocale | undefined): string {
  return emailDictionary(locale).intl;
}

// ──────────────────────────────────────────────
// Template Builders
// ──────────────────────────────────────────────
//
// Todo builder recebe `locale` (idioma de quem RECEBE; ausente = português) e tira as frases de
// `lib/emailDict/<idioma>.ts`. Escape e marcação ficam aqui; o dicionário só ordena palavras.
// E-mail ao cliente final da organização (`formConfirmation`) não é traduzido por este caminho.

export type TemplateResult = { subject: string; html: string };

export function buildInviteTemplate(
  data: {
    memberName: string;
    orgName: string;
    email: string;
    tempPassword: string;
    loginUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const e = escapeStrings(data);
  const appUrl = data.loginUrl.replace(/\/entrar$/, "");
  return {
    subject: D.invite.subject(line(data.orgName)),
    html: baseTemplate({
      locale,
      preheader: D.invite.preheader(e.memberName, e.orgName),
      appUrl,
      content: `
        ${heading(D.invite.title(e.orgName))}
        ${paragraph(D.invite.intro(e.memberName, strong(e.orgName)))}
        ${paragraph(D.invite.credentials)}
        ${infoTable(`
          ${infoRow(D.common.email, e.email)}
          ${infoRow(D.invite.tempPassword, `<code style="background: ${BG_SOFT}; padding: 2px 8px; border-radius: 4px; color: ${BRAND_LINK}; font-size: 14px;">${e.tempPassword}</code>`)}
        `)}
        ${ctaButton(D.invite.cta, data.loginUrl)}
      `,
    }),
  };
}

/** Oculta sequências longas de dígitos (telefone no título do lead) — LGPD. */
export function maskDigitRuns(text: string): string {
  return text.replace(/\d[\d\s().+-]{6,}\d/g, (m) => {
    const digits = m.replace(/\D/g, "");
    return digits.length >= 8 ? `••••${digits.slice(-4)}` : m;
  });
}

export function buildHandoffRequestedTemplate(
  data: {
    orgName?: string;
    leadTitle: string;
    origin?: string;
    reason?: string;
    /** O pedido de ajuda foi feito por uma PESSOA (membro de origem humano). */
    fromIsHuman?: boolean;
    /** "3" ou "20+" quando há mais de um pedido de ajuda pendente na org. */
    pendingLabel?: string;
    fromMemberName: string;
    leadUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const H = D.handoffRequested;
  const appUrl = data.leadUrl.replace(/\/app\/.*$/, "");
  const title = escapeHtml(maskDigitRuns(data.leadTitle));
  const originLabel = own(H.origins, data.origin ?? "human") ?? H.origins.human;
  // O motivo em texto livre só vai quando uma PESSOA o escreveu (membro de origem humano): o da IA pode
  // citar a conversa do cliente, e e-mail não é lugar de conteúdo de mensagem.
  const showReason = !!data.reason && data.fromIsHuman === true;
  const orgLine = data.orgName ? infoRow(D.common.company, escapeHtml(data.orgName)) : "";
  return {
    subject: data.pendingLabel
      ? H.subjectPending(line(data.pendingLabel))
      : H.subject(line(maskDigitRuns(data.leadTitle))),
    html: baseTemplate({
      locale,
      preheader: H.preheader(data.orgName ? escapeHtml(data.orgName) : undefined, title),
      appUrl,
      content: `
        ${heading(H.title)}
        ${paragraph(H.body(strong(escapeHtml(data.fromMemberName))))}
        ${infoTable(`
          ${orgLine}
          ${infoRow(D.common.lead, title)}
          ${infoRow(H.origin, escapeHtml(originLabel))}
          ${showReason ? infoRow(D.common.reason, escapeHtml(data.reason!.slice(0, 300))) : ""}
        `)}
        ${paragraph(H.hint)}
        ${ctaButton(H.cta, data.leadUrl)}
      `,
    }),
  };
}

export function buildHandoffResolvedTemplate(
  data: {
    leadTitle: string;
    status: "aceito" | "rejeitado";
    resolvedByName: string;
    leadUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const R = D.handoffResolved;
  const e = escapeStrings(data);
  const appUrl = data.leadUrl.replace(/\/app\/.*$/, "");
  const statusColor = data.status === "aceito" ? OK_COLOR : BAD_COLOR;
  // O desfecho chega em português (`aceito`/`rejeitado`); valor inesperado sai como veio.
  const status = own(R.statuses, data.status) ?? data.status;
  return {
    subject: R.subject(line(status), line(data.leadTitle)),
    html: baseTemplate({
      locale,
      preheader: R.preheader(e.leadTitle, escapeHtml(status), e.resolvedByName),
      appUrl,
      content: `
        ${heading(R.title)}
        ${paragraph(R.body(strong(e.leadTitle), `<strong style="color: ${statusColor};">${escapeHtml(status)}</strong>`, e.resolvedByName))}
        ${ctaButton(D.common.viewLead, data.leadUrl)}
      `,
    }),
  };
}

export function buildTaskOverdueTemplate(
  data: {
    taskTitle: string;
    dueDate: string;
    leadTitle?: string;
    taskUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const e = escapeStrings(data);
  const appUrl = data.taskUrl.replace(/\/app\/.*$/, "");
  return {
    subject: D.taskOverdue.subject(line(data.taskTitle)),
    html: baseTemplate({
      locale,
      preheader: D.taskOverdue.preheader(e.taskTitle),
      appUrl,
      content: `
        ${heading(D.taskOverdue.title)}
        ${paragraph(D.taskOverdue.body)}
        ${infoTable(`
          ${infoRow(D.common.task, e.taskTitle)}
          ${infoRow(D.common.dueDate, dateText(data.dueDate, locale))}
          ${e.leadTitle ? infoRow(D.common.lead, e.leadTitle) : ""}
        `)}
        ${ctaButton(D.common.viewTask, data.taskUrl)}
      `,
    }),
  };
}

export function buildTaskOverdueSummaryTemplate(
  data: {
    count: number;
    tasks: { title: string; dueDate: string; taskUrl: string }[];
    appUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const S = D.taskOverdueSummary;
  const more = data.count - data.tasks.length;
  return {
    subject: S.subject(data.count),
    html: baseTemplate({
      locale,
      preheader: S.preheader(data.count),
      appUrl: data.appUrl,
      content: `
        ${heading(S.title)}
        ${paragraph(S.body(data.count))}
        ${infoTable(data.tasks.map((t) => infoRow(escapeHtml(t.title), S.due(dateText(t.dueDate, locale)))).join(""))}
        ${more > 0 ? paragraph(S.more(more)) : ""}
        ${ctaButton(S.cta, data.tasks[0]?.taskUrl ?? data.appUrl)}
      `,
    }),
  };
}

export function buildTaskAssignedTemplate(
  data: {
    taskTitle: string;
    dueDate?: string;
    assignedByName: string;
    leadTitle?: string;
    taskUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const e = escapeStrings(data);
  const appUrl = data.taskUrl.replace(/\/app\/.*$/, "");
  return {
    subject: D.taskAssigned.subject(line(data.taskTitle)),
    html: baseTemplate({
      locale,
      preheader: D.taskAssigned.preheader(e.assignedByName, e.taskTitle),
      appUrl,
      content: `
        ${heading(D.taskAssigned.title)}
        ${paragraph(D.taskAssigned.body(strong(e.assignedByName)))}
        ${infoTable(`
          ${infoRow(D.common.task, e.taskTitle)}
          ${data.dueDate ? infoRow(D.common.dueDate, dateText(data.dueDate, locale)) : ""}
          ${e.leadTitle ? infoRow(D.common.lead, e.leadTitle) : ""}
        `)}
        ${ctaButton(D.common.viewTask, data.taskUrl)}
      `,
    }),
  };
}

export function buildTaskCommentMentionTemplate(
  data: {
    authorName: string;
    taskTitle: string;
    taskId?: string;
    taskUrl?: string;
    commentExcerpt?: string;
    appUrl?: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const e = escapeStrings(data);
  const appUrl = data.appUrl || data.taskUrl?.replace(/\/app\/.*$/, "") || resolveAppUrl();
  const taskUrl = data.taskUrl || `${appUrl}/app/tarefas?task=${data.taskId ?? ""}`;
  const excerptBlock = e.commentExcerpt
    ? `<div style="margin-top: 16px; padding: 12px 16px; background: ${BG_SOFT}; border-radius: 8px; border-left: 3px solid ${BRAND_LINK};">
        <p style="margin: 0; font-size: 13px; color: ${TEXT_SECONDARY}; line-height: 1.5; font-style: italic;">"${e.commentExcerpt}"</p>
      </div>`
    : "";
  return {
    subject: D.taskCommentMention.subject(line(data.authorName)),
    html: baseTemplate({
      locale,
      preheader: D.taskCommentMention.preheader(e.authorName, e.taskTitle),
      appUrl,
      content: `
        ${heading(D.taskCommentMention.title)}
        ${paragraph(D.taskCommentMention.body(strong(e.authorName), strong(e.taskTitle)))}
        ${excerptBlock}
        ${ctaButton(D.common.viewTask, taskUrl)}
      `,
    }),
  };
}

export function buildTaskDueSoonTemplate(
  data: {
    taskTitle: string;
    taskId?: string;
    taskUrl?: string;
    dueDate: string;
    minutesBefore?: number;
    appUrl?: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const S = D.taskDueSoon;
  const e = escapeStrings(data);
  const appUrl = data.appUrl || data.taskUrl?.replace(/\/app\/.*$/, "") || resolveAppUrl();
  const taskUrl = data.taskUrl || `${appUrl}/app/tarefas?task=${data.taskId ?? ""}`;
  const leadTime = e.minutesBefore
    ? e.minutesBefore >= 60
      ? S.hours(Math.round(e.minutesBefore / 60))
      : S.minutes(e.minutesBefore)
    : undefined;
  const dueDate = dateText(data.dueDate, locale);
  return {
    subject: S.subject(line(data.taskTitle)),
    html: baseTemplate({
      locale,
      preheader: S.preheader(e.taskTitle, dueDate),
      appUrl,
      content: `
        ${heading(S.title)}
        ${paragraph(S.body(strong(e.taskTitle), leadTime))}
        ${infoTable(`
          ${infoRow(D.common.task, e.taskTitle)}
          ${infoRow(D.common.dueDate, dueDate)}
        `)}
        ${ctaButton(D.common.viewTask, taskUrl)}
      `,
    }),
  };
}

export function buildLeadAssignedTemplate(
  data: {
    leadTitle: string;
    value?: string;
    stage?: string;
    contactName?: string;
    assignedByName: string;
    leadUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const e = escapeStrings(data);
  const appUrl = data.leadUrl.replace(/\/app\/.*$/, "");
  return {
    subject: D.leadAssigned.subject(line(data.leadTitle)),
    html: baseTemplate({
      locale,
      preheader: D.leadAssigned.preheader(e.assignedByName, e.leadTitle),
      appUrl,
      content: `
        ${heading(D.leadAssigned.title)}
        ${paragraph(D.leadAssigned.body(strong(e.assignedByName)))}
        ${infoTable(`
          ${infoRow(D.common.lead, e.leadTitle)}
          ${e.contactName ? infoRow(D.common.contact, e.contactName) : ""}
          ${e.value ? infoRow(D.common.value, e.value) : ""}
          ${e.stage ? infoRow(D.common.stage, e.stage) : ""}
        `)}
        ${ctaButton(D.common.viewLead, data.leadUrl)}
      `,
    }),
  };
}

export function buildDailyDigestTemplate(
  data: {
    date: string;
    orgName: string;
    newLeadsCount: number;
    completedTasksCount: number;
    pendingHandoffsCount: number;
    overdueTasksCount: number;
    appUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const S = D.dailyDigest;
  const e = escapeStrings(data);
  const date = localizeDateText(data.date, locale) ?? data.date;
  return {
    subject: S.subject(line(date)),
    html: baseTemplate({
      locale,
      preheader: S.preheader(e.orgName, e.newLeadsCount, e.completedTasksCount),
      appUrl: data.appUrl,
      content: `
        ${heading(S.title(escapeHtml(date)))}
        ${paragraph(S.intro(strong(e.orgName)))}
        <table cellpadding="0" cellspacing="0" role="presentation" style="width: 100%; margin-top: 16px;">
          <tr>
            <td style="width: 50%; padding: 12px; text-align: center; background: ${BG_SOFT}; border-radius: 8px;">
              <div style="font-size: 28px; font-weight: 700; color: ${BRAND_LINK};">${e.newLeadsCount}</div>
              <div style="font-size: 12px; color: ${TEXT_SECONDARY}; margin-top: 4px;">${S.newLeads}</div>
            </td>
            <td style="width: 8px;"></td>
            <td style="width: 50%; padding: 12px; text-align: center; background: ${BG_SOFT}; border-radius: 8px;">
              <div style="font-size: 28px; font-weight: 700; color: ${OK_COLOR};">${e.completedTasksCount}</div>
              <div style="font-size: 12px; color: ${TEXT_SECONDARY}; margin-top: 4px;">${S.completedTasks}</div>
            </td>
          </tr>
          <tr><td colspan="3" style="height: 8px;"></td></tr>
          <tr>
            <td style="width: 50%; padding: 12px; text-align: center; background: ${BG_SOFT}; border-radius: 8px;">
              <div style="font-size: 28px; font-weight: 700; color: ${WARN_COLOR};">${e.pendingHandoffsCount}</div>
              <div style="font-size: 12px; color: ${TEXT_SECONDARY}; margin-top: 4px;">${S.pendingHandoffs}</div>
            </td>
            <td style="width: 8px;"></td>
            <td style="width: 50%; padding: 12px; text-align: center; background: ${BG_SOFT}; border-radius: 8px;">
              <div style="font-size: 28px; font-weight: 700; color: ${e.overdueTasksCount > 0 ? BAD_COLOR : TEXT_SECONDARY};">${e.overdueTasksCount}</div>
              <div style="font-size: 12px; color: ${TEXT_SECONDARY}; margin-top: 4px;">${S.overdueTasks}</div>
            </td>
          </tr>
        </table>
        ${ctaButton(D.common.openApp, data.appUrl + "/app/painel")}
      `,
    }),
  };
}

export function buildFormSubmissionTemplate(
  data: {
    formName: string;
    contactEmail?: string;
    contactName?: string;
    leadUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const appUrl = data.leadUrl.replace(/\/app\/.*$/, "");
  // `contactName`/`contactEmail` vêm de um formulário PÚBLICO e anônimo e caem
  // na caixa da equipe: sem escape, quem preenche injeta link/HTML no e-mail.
  const formName = escapeHtml(data.formName);
  return {
    subject: D.formSubmission.subject(line(data.formName)),
    html: baseTemplate({
      locale,
      preheader: D.formSubmission.preheader(formName),
      appUrl,
      content: `
        ${heading(D.formSubmission.title)}
        ${paragraph(D.formSubmission.body(strong(formName)))}
        ${infoTable(`
          ${infoRow(D.formSubmission.form, formName)}
          ${data.contactEmail ? infoRow(D.common.email, escapeHtml(data.contactEmail)) : ""}
          ${data.contactName ? infoRow(D.common.contact, escapeHtml(data.contactName)) : ""}
        `)}
        ${ctaButton(D.common.viewLead, data.leadUrl)}
      `,
    }),
  };
}

/**
 * Confirmação ao CLIENTE FINAL que preencheu o formulário público da organização: fica sempre em português
 * (o idioma dele é o da organização, outra frente) e por isso NÃO recebe `locale`.
 */
export function buildFormConfirmationTemplate(data: {
  formName: string;
  subject?: string;
  body?: string;
  submittedData?: Record<string, string>;
  fieldLabels?: Record<string, string>;
}): TemplateResult {
  const subject = line(data.subject) || `Confirmação: ${line(data.formName)}`;

  // Replace {variable} placeholders in body
  let bodyContent = escapeHtml(data.body || "Obrigado por preencher o formulário. Recebemos a sua submissão.");
  if (data.submittedData && data.fieldLabels) {
    for (const [fieldId, rawValue] of Object.entries(data.submittedData)) {
      // Valor digitado por quem preencheu: escapado, e via função de replace
      // para que um "$&" no valor não seja interpretado como padrão.
      const value = escapeHtml(String(rawValue ?? ""));
      const label = data.fieldLabels[fieldId];
      if (label) {
        bodyContent = bodyContent.replace(new RegExp(`\\{${escapeRegExp(escapeHtml(label))}\\}`, "gi"), () => value);
      }
      bodyContent = bodyContent.replace(new RegExp(`\\{${escapeRegExp(fieldId)}\\}`, "gi"), () => value);
    }
  }

  // Build data summary
  let dataSummary = "";
  if (data.submittedData && data.fieldLabels) {
    const rows = Object.entries(data.submittedData)
      .filter(([, v]) => String(v ?? "").trim())
      .map(([fieldId, value]) => {
        const label = data.fieldLabels![fieldId] || fieldId;
        return infoRow(escapeHtml(label), escapeHtml(String(value)));
      })
      .join("");
    if (rows) {
      dataSummary = infoTable(rows);
    }
  }

  return {
    subject,
    html: baseTemplate({
      preheader: `Confirmação de envio: ${escapeHtml(data.formName)}`,
      appUrl: resolveAppUrl(),
      content: `
        ${heading("Confirmação de envio")}
        ${paragraph(bodyContent)}
        ${dataSummary}
      `,
    }),
  };
}

// ──────────────────────────────────────────────
// Template Dispatcher
// ──────────────────────────────────────────────

export function buildTemplate(
  eventType: string,
  data: Record<string, any>,
  /** Idioma de quem recebe (`memberUiLocale` do destinatário); ausente = português. */
  locale?: UiLocale,
): TemplateResult {
  switch (eventType) {
    case "invite":
      return buildInviteTemplate(data as any, locale);
    case "handoffRequested":
      return buildHandoffRequestedTemplate(data as any, locale);
    case "handoffResolved":
      return buildHandoffResolvedTemplate(data as any, locale);
    case "taskOverdue":
      return buildTaskOverdueTemplate(data as any, locale);
    case "taskOverdueSummary":
      return buildTaskOverdueSummaryTemplate(data as any, locale);
    case "taskAssigned":
      return buildTaskAssignedTemplate(data as any, locale);
    case "taskCommentMention":
      return buildTaskCommentMentionTemplate(data as any, locale);
    case "taskDueSoon":
      return buildTaskDueSoonTemplate(data as any, locale);
    case "leadAssigned":
      return buildLeadAssignedTemplate(data as any, locale);
    case "dailyDigest":
      return buildDailyDigestTemplate(data as any, locale);
    case "formSubmission":
      return buildFormSubmissionTemplate(data as any, locale);
    case "formConfirmation":
      // Cliente final da organização: sempre em português (ver o comentário do builder).
      return buildFormConfirmationTemplate(data as any);
    case "groupPostPending":
      return buildGroupPostPendingTemplate(data as any, locale);
    case "groupPostFailed":
      return buildGroupPostFailedTemplate(data as any, locale);
    case "aiSpendAlert":
      return buildAiSpendAlertTemplate(data as any, locale);
    case "channelSessionLost":
      return buildChannelSessionLostTemplate(data as any, locale);
    case "planAlert":
      return buildPlanAlertTemplate(data as any, locale);
    case "billingNotices":
      return buildBillingNoticeTemplate(data as any, "notices", locale);
    case "billingCritical":
      return buildBillingNoticeTemplate(data as any, "critical", locale);
    case "supportReply":
      return buildSupportReplyTemplate(data as any, locale);
    default:
      // Fail-closed: um typo de eventType virava um e-mail vazio ("Evento: x")
      // entregue ao cliente. `dispatchNotification` captura e loga.
      throw new Error(`Template de e-mail desconhecido: ${eventType}`);
  }
}

// ── Publicações programadas em grupos (F3) ──
//
// O e-mail existe porque a aprovação é CONTRA O RELÓGIO: o texto foi gerado N
// minutos antes do horário e, se ninguém aprovar, o `onMissedApproval` decide.
// O sino sozinho não alcança quem não está com a aba aberta.

/** "DD/MM, HH:mm" (pt/es) ou "Nov 13, 9:00 AM" (en) no fuso da publicação. */
function formatPostTime(runAt: number, timezone: string | undefined, locale: UiLocale): string {
  const timeZone = safeTimezone(timezone);
  if (locale === "en") {
    return new Date(runAt).toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  return new Date(runAt).toLocaleString(intlTag(locale), { timeZone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function buildGroupPostPendingTemplate(
  data: {
    postName: string;
    postId?: string;
    groups?: string;
    scheduledFor: string;
    /** Instante (ms) e fuso da publicação: com eles es/en reformatam o horário; sem eles vale `scheduledFor`. */
    runAt?: number;
    timezone?: string;
    text: string;
    appUrl?: string;
    missedBehavior?: "skip" | "send";
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const G = D.groupPostPending;
  const e = escapeStrings(data);
  const appUrl = data.appUrl || resolveAppUrl();
  const postUrl = `${appUrl}/app/grupos?post=${data.postId ?? ""}`;
  const missed = e.missedBehavior === "send" ? G.missedSend : G.missedSkip;
  // O português usa o texto que o chamador já formatou (byte a byte o de sempre).
  const scheduledFor =
    locale && locale !== "pt-BR" && typeof data.runAt === "number"
      ? escapeHtml(formatPostTime(data.runAt, data.timezone, locale))
      : e.scheduledFor;
  return {
    subject: G.subject(line(data.postName)),
    html: baseTemplate({
      locale,
      preheader: G.preheader(e.postName, scheduledFor),
      appUrl,
      content: `
        ${heading(G.title)}
        ${paragraph(G.body(strong(e.postName), missed))}
        ${infoTable(`
          ${infoRow(G.post, e.postName)}
          ${infoRow(G.time, scheduledFor)}
          ${e.groups ? infoRow(G.groups, e.groups) : ""}
        `)}
        ${paragraph(`<em style="color: ${TEXT_SECONDARY};">${e.text.slice(0, 1200)}</em>`)}
        ${ctaButton(G.cta, postUrl)}
      `,
    }),
  };
}

export function buildGroupPostFailedTemplate(
  data: {
    postName: string;
    postId?: string;
    reason: string;
    appUrl?: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const G = D.groupPostFailed;
  const e = escapeStrings(data);
  const appUrl = data.appUrl || resolveAppUrl();
  const postUrl = `${appUrl}/app/grupos?post=${data.postId ?? ""}`;
  return {
    subject: G.subject(line(data.postName)),
    html: baseTemplate({
      locale,
      preheader: G.preheader(e.postName, e.reason),
      appUrl,
      content: `
        ${heading(G.title)}
        ${paragraph(G.body(strong(e.postName)))}
        ${infoTable(`
          ${infoRow(G.post, e.postName)}
          ${infoRow(D.common.reason, e.reason)}
        `)}
        ${ctaButton(G.cta, postUrl)}
      `,
    }),
  };
}

// ── Gasto de IA do mês (v0.69, T04) ──
//
// Vai aos admins (settings:manage), 1×/mês por limiar. SEM PII: só números do
// mês e o nome da organização (escapado). Valores em R$ são APROXIMADOS (custo
// estimado em USD × cotação configurada) — o texto diz isso.

export function buildAiSpendAlertTemplate(
  data: {
    level: "warn" | "reached";
    orgName: string;
    month: string; // "AAAA-MM"
    costBrl: string; // já formatado, ex. "R$ 82,10"
    capBrl: string;
    pct: number;
    mode: "warn" | "block";
    appUrl?: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const A = emailDictionary(locale).aiSpendAlert;
  const appUrl = data.appUrl || resolveAppUrl();
  const settingsUrl = `${appUrl}/app/configuracoes?secao=ai-usage`;
  const pct = Math.round(data.pct);
  const reached = data.level === "reached";
  const month = localizeDateText(data.month, locale) ?? data.month;
  const consequence = !reached ? A.consequenceWarn : data.mode === "block" ? A.consequenceBlock : A.consequenceNotify;
  const title = reached ? A.titleReached : A.titleWarn;
  return {
    subject: reached ? A.subjectReached(line(month)) : A.subjectWarn(pct, line(month)),
    html: baseTemplate({
      locale,
      preheader: A.preheader(escapeHtml(data.orgName), pct, escapeHtml(month)),
      appUrl,
      content: `
        ${heading(title)}
        ${paragraph(A.intro(strong(escapeHtml(data.orgName)), pct))}
        ${infoTable(`
          ${infoRow(A.month, escapeHtml(month))}
          ${infoRow(A.spend, escapeHtml(data.costBrl))}
          ${infoRow(A.cap, escapeHtml(data.capBrl))}
        `)}
        ${paragraph(consequence)}
        ${paragraph(`<em style="color: ${TEXT_SECONDARY};">${A.approx}</em>`)}
        ${ctaButton(A.cta, settingsUrl)}
      `,
    }),
  };
}

/** Avisos de plano (B4): o texto vem pronto do `notificationCopy` (mesmo do sino, no idioma de quem recebe). */
export function buildPlanAlertTemplate(
  data: {
    orgName: string;
    title: string;
    body?: string;
    appUrl?: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const appUrl = data.appUrl || resolveAppUrl();
  return {
    subject: D.billing.subject(line(data.title), line(data.orgName)),
    html: baseTemplate({
      locale,
      preheader: `${escapeHtml(data.orgName)}: ${escapeHtml(data.title)}`,
      appUrl,
      content: `
        ${heading(escapeHtml(data.title))}
        ${data.body ? paragraph(escapeHtml(data.body)) : ""}
        ${ctaButton(D.common.viewUsageAndBilling, `${appUrl}/app/configuracoes?secao=billing`)}
      `,
    }),
  };
}

/** Rodapé do aviso obrigatório (`billingCritical`) em português: sem link de desativar, só a explicação. */
export const BILLING_CRITICAL_FOOTER = ptBR.billing.criticalFooter;

/**
 * Avisos de cobrança (classes `billingNotices`, desativável, e `billingCritical`, obrigatório).
 * O texto vem do `notificationCopy` (mesmo do sino: `title`/`body`, no idioma de quem recebe); os dados
 * estruturados viram a tabela de detalhes. `billingNotices` EXIGE `unsubUrl` (fail-closed: sem ele o envio
 * é retido pelo despachante); `billingCritical` nunca leva link de descadastro. Valores em reais seguem
 * "R$ 1,00" em todos os idiomas.
 */
export function buildBillingNoticeTemplate(
  data: {
    type?: string;
    orgName: string;
    title: string;
    body?: string;
    amountBrl?: string;
    dueDate?: string;
    planLabel?: string;
    paymentMethod?: "card" | "invoice";
    nextChargeBrl?: string;
    nextChargeDate?: string;
    ctaUrl?: string;
    reason?: string;
    unsubUrl?: string;
    appUrl?: string;
  },
  kind: "notices" | "critical",
  locale?: UiLocale,
): TemplateResult {
  if (kind === "notices" && !data.unsubUrl) throw new Error("billingNotices: unsubUrl ausente");
  const B = emailDictionary(locale).billing;
  const appUrl = data.appUrl || resolveAppUrl();
  const defaultCta = `${appUrl}/app/configuracoes?secao=billing`;
  const method = data.paymentMethod === "card" ? B.methodCard : data.paymentMethod === "invoice" ? B.methodInvoice : "";
  const upcoming = data.type === "plan_charge_upcoming";
  const ctaLabel = upcoming && data.paymentMethod === "card" ? B.manageSubscription : upcoming ? B.viewInvoice : emailDictionary(locale).common.viewUsageAndBilling;
  const rows = [
    data.planLabel ? infoRow(B.plan, escapeHtml(data.planLabel)) : "",
    data.amountBrl ? infoRow(B.amount, escapeHtml(data.amountBrl)) : "",
    data.dueDate ? infoRow(upcoming ? B.chargeDate : B.dueDate, dateText(data.dueDate, locale)) : "",
    method ? infoRow(B.paymentMethod, escapeHtml(method)) : "",
    data.nextChargeDate
      ? infoRow(B.nextCharge, escapeHtml(`${localizeDateText(data.nextChargeDate, locale) ?? data.nextChargeDate}${data.nextChargeBrl ? `: ${data.nextChargeBrl}` : ""}`))
      : "",
  ].join("");
  const footerNote =
    kind === "notices"
      ? `${B.unsubPrompt} <a href="${safeUrl(data.unsubUrl ?? "")}" style="color: ${BRAND_LINK}; text-decoration: underline;">${B.unsubLink}</a>`
      : escapeHtml(B.criticalFooter);
  return {
    subject: B.subject(line(data.title), line(data.orgName)),
    html: baseTemplate({
      locale,
      preheader: `${escapeHtml(data.orgName)}: ${escapeHtml(data.title)}`,
      appUrl,
      footerNote,
      content: `
        ${heading(escapeHtml(data.title))}
        ${data.body ? paragraph(escapeHtml(data.body)) : ""}
        ${rows ? infoTable(rows) : ""}
        ${ctaButton(ctaLabel, data.ctaUrl || defaultCta)}
      `,
    }),
  };
}

/** "14/11/2026, 14:30:00" (pt), idem em es, "Nov 14, 2026, 2:30 PM" (en) — sempre no fuso de São Paulo, como antes. */
function formatSessionExpiry(ts: number, locale: UiLocale | undefined): string {
  const timeZone = "America/Sao_Paulo";
  if (locale === "en") {
    return new Date(ts).toLocaleString("en-US", { timeZone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  }
  return new Date(ts).toLocaleString(intlTag(locale), { timeZone });
}

export function buildChannelSessionLostTemplate(
  data: {
    orgName: string;
    channelName: string;
    phoneDisplay?: string; // já mascarado
    state: string;
    detail?: string;
    expiresAt?: number;
    pausedCampaigns?: number;
    pausedGroupPosts?: number;
    /** "meta_messaging" = Instagram/Messenger (F4): cópia neutra, sem "WhatsApp". */
    provider?: string;
    appUrl?: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const C = D.channelSessionLost;
  const appUrl = data.appUrl || resolveAppUrl();
  const url = `${appUrl}/app/configuracoes?secao=${data.provider === "meta_messaging" ? "instagram" : "channels"}`;
  if (data.provider === "meta_messaging") {
    const M = C.meta;
    const expiring = data.state === "data_access_expiring";
    const name = maskDigitRuns(data.channelName);
    const revoked = data.state === "revoked";
    return {
      subject: revoked ? M.subjectRevoked(name) : expiring ? M.subjectExpiring(name) : M.subjectOther(name),
      html: baseTemplate({
        locale,
        preheader: expiring
          ? M.preheaderExpiring(escapeHtml(data.orgName), escapeHtml(name))
          : M.preheaderOther(escapeHtml(data.orgName), escapeHtml(name)),
        appUrl,
        content: `
        ${heading(expiring ? M.titleExpiring : revoked ? M.titleRevoked : M.titleOther)}
        ${paragraph(
          expiring
            ? M.bodyExpiring(strong(escapeHtml(name)), escapeHtml(data.orgName))
            : M.bodyOther(strong(escapeHtml(name)), escapeHtml(data.orgName))
        )}
        ${data.detail ? paragraph(escapeHtml(data.detail)) : ""}
        ${ctaButton(D.common.viewChannels, url)}
      `,
      }),
    };
  }
  const label = data.phoneDisplay ? `${data.channelName} (${data.phoneDisplay})` : data.channelName;
  const stateLabel = own(C.states, data.state) ?? C.stateFallback;
  const paused: string[] = [];
  if (data.pausedCampaigns) paused.push(C.campaigns(data.pausedCampaigns));
  if (data.pausedGroupPosts) paused.push(C.groupPosts(data.pausedGroupPosts));
  const expires = data.expiresAt ? formatSessionExpiry(data.expiresAt, locale) : "";
  return {
    subject: C.subject(maskDigitRuns(label)),
    html: baseTemplate({
      locale,
      preheader: C.preheader(escapeHtml(data.orgName), escapeHtml(maskDigitRuns(data.channelName))),
      appUrl,
      content: `
        ${heading(C.title)}
        ${paragraph(C.body(strong(escapeHtml(maskDigitRuns(label))), escapeHtml(data.orgName)))}
        ${infoTable(`
          ${infoRow(D.common.company, escapeHtml(data.orgName))}
          ${infoRow(C.channel, escapeHtml(maskDigitRuns(label)))}
          ${infoRow(C.status, escapeHtml(stateLabel))}
          ${expires ? infoRow(C.expires, escapeHtml(expires)) : ""}
          ${paused.length ? infoRow(C.paused, escapeHtml(paused.join(C.and))) : ""}
        `)}
        ${data.detail ? paragraph(escapeHtml(data.detail)) : ""}
        ${ctaButton(D.common.viewChannels, url)}
      `,
    }),
  };
}

// ── Suporte (chamados da Ajuda) ──
//
// E-mail de reserva (`SAFETY_NET_EMAIL_CLASS.supportReply`): sai só se o aviso do sino ainda
// não foi lido. Sem o texto da resposta (fica no app); o assunto é o que o próprio membro escreveu.

export function buildSupportReplyTemplate(
  data: {
    ticketNumber: number;
    ticketId?: string;
    subject?: string;
    orgName?: string;
    kind?: "reply" | "resolved";
    appUrl?: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const S = D.supportReply;
  const appUrl = data.appUrl || resolveAppUrl();
  const ticketId = typeof data.ticketId === "string" && /^[a-z0-9]+$/i.test(data.ticketId) ? data.ticketId : "";
  const url = `${appUrl}/app/suporte${ticketId ? `?ticket=${ticketId}` : ""}`;
  const ref = `#${Math.max(0, Math.floor(Number(data.ticketNumber) || 0))}`;
  const resolved = data.kind === "resolved";
  const subject = data.subject ? escapeHtml(data.subject) : "";
  return {
    subject: resolved ? S.subjectResolved(ref) : S.subjectReply(ref),
    html: baseTemplate({
      locale,
      preheader: resolved ? S.preheaderResolved(ref) : S.preheaderReply(ref),
      appUrl,
      content: `
        ${heading(resolved ? S.titleResolved : S.titleReply)}
        ${paragraph(resolved ? S.bodyResolved(strong(ref)) : S.bodyReply(strong(ref)))}
        ${infoTable(`
          ${data.orgName ? infoRow(D.common.company, escapeHtml(data.orgName)) : ""}
          ${subject ? infoRow(S.subject, subject) : ""}
        `)}
        ${ctaButton(S.cta, url)}
      `,
    }),
  };
}
