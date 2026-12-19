// Templates de e-mail dos fluxos de autenticação (redefinir senha, boas-
// vindas). Puro TypeScript, sem APIs de Node — reusa o layout de
// convex/emailTemplates.ts (baseTemplate/ctaButton/heading/paragraph/
// escapeHtml, exportados de lá só para isso) para manter a mesma cara dos
// demais e-mails do produto.
import { appUrl } from "./lib/appUrl";
import type { UiLocale } from "./lib/uiLocale";
import { emailDictionary } from "./lib/emailDict";
import {
  baseTemplate,
  ctaButton,
  escapeHtml,
  heading,
  line,
  safeUrl,
  paragraph,
  type TemplateResult,
} from "./emailTemplates";

// Cores do tema claro "Estilo WhatsApp" (mesmos valores de emailTemplates.ts; o modo escuro do
// cliente é tratado lá por seletor de atributo sobre estes valores).
const BG_SOFT = "#F0F2F5";
const TEXT_PRIMARY = "#111B21";
const TEXT_SECONDARY = "#54656F";
const BORDER_COLOR = "#E9EDEF";
const CODE_COLOR = "#006B58";

/**
 * E-mail com o código de redefinição de senha (fluxo "reset" do Password
 * provider do Convex Auth — convex/passwordReset.ts). `code` já vem pronto
 * do gerador (8 dígitos numéricos); escapamos mesmo assim por padrão de
 * defesa em profundidade, já que ele viaja para dentro de HTML.
 */
export function buildPasswordResetTemplate(
  data: {
    code: string;
    expiresMinutes: number;
  },
  locale?: UiLocale,
): TemplateResult {
  const base = appUrl();
  const D = emailDictionary(locale).auth.reset;
  return {
    subject: D.subject,
    html: baseTemplate({
      locale,
      preheader: D.preheader(escapeHtml(data.code)),
      appUrl: base,
      content: `
        ${heading(D.title)}
        ${paragraph(D.intro)}
        <div style="margin: 24px 0; text-align: center;">
          <span style="display: inline-block; padding: 16px 32px; background: ${BG_SOFT}; border: 1px solid ${BORDER_COLOR}; border-radius: 8px; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: ${CODE_COLOR};">${escapeHtml(data.code)}</span>
        </div>
        ${paragraph(D.expires(data.expiresMinutes))}
        ${paragraph(D.ignore)}
      `,
    }),
  };
}

/**
 * E-mail com o código de 6 dígitos para confirmar o e-mail da conta (onboarding
 * v2). Sem link: o usuário digita o código na tela. `code` é numérico, mas passa
 * por escapeHtml por defesa em profundidade.
 */
export function buildEmailVerificationTemplate(
  data: {
    code: string;
    expiresMinutes: number;
  },
  locale?: UiLocale,
): TemplateResult {
  const base = appUrl();
  const D = emailDictionary(locale).auth.verification;
  return {
    subject: D.subject,
    html: baseTemplate({
      locale,
      preheader: D.preheader(escapeHtml(data.code)),
      appUrl: base,
      content: `
        ${heading(D.title)}
        ${paragraph(D.intro)}
        <div style="margin: 24px 0; text-align: center;">
          <span style="display: inline-block; padding: 16px 32px; background: ${BG_SOFT}; border: 1px solid ${BORDER_COLOR}; border-radius: 8px; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: ${CODE_COLOR};">${escapeHtml(data.code)}</span>
        </div>
        ${paragraph(D.expires(data.expiresMinutes))}
        ${paragraph(D.ignore)}
      `,
    }),
  };
}

/**
 * E-mail de boas-vindas, disparado ao criar uma organização (o admin que
 * acabou de se cadastrar — ver organizations.ts → createOrganization).
 * `memberName`/`orgName` são digitados pelo usuário no cadastro, então
 * passam por escapeHtml.
 */
export function buildWelcomeTemplate(
  data: {
    memberName: string;
    orgName: string;
    appUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const W = D.auth.welcome;
  const firstName = welcomeFirstName(data.memberName);
  const orgName = escapeHtml(data.orgName);
  const safeFirst = firstName ? escapeHtml(firstName) : undefined;
  const startUrl = `${data.appUrl}/comecar`;
  const steps = [
    W.stepStart((text) => `<a href="${safeUrl(startUrl)}" style="color: #006B58; font-weight: 600;">${text}</a>`),
    W.stepSimulator,
    W.stepConnect,
  ];
  const stepsList = `<ol style="margin: 16px 0 0; padding-left: 20px; color: ${TEXT_SECONDARY}; font-size: 15px; line-height: 1.9;">
    ${steps.map((step) => `<li style="margin-bottom: 4px;">${step}</li>`).join("")}
  </ol>`;
  return {
    subject: W.subject(firstName ? line(firstName) : undefined),
    html: baseTemplate({
      locale,
      preheader: W.preheader(safeFirst, orgName),
      appUrl: data.appUrl,
      content: `
        ${heading(W.title(safeFirst))}
        ${paragraph(W.intro(`<strong style="color: ${TEXT_PRIMARY};">${orgName}</strong>`))}
        ${stepsList}
        ${ctaButton(D.common.openApp, `${data.appUrl}/app`)}
      `,
    }),
  };
}

/** Primeiro nome para a saudação; vazio quando o "nome" falta ou é o próprio e-mail (nunca mostrar e-mail). */
function welcomeFirstName(raw: string): string {
  const name = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!name || name.includes("@")) return "";
  return name;
}

/**
 * Aviso a quem JÁ tinha conta e foi adicionado a mais uma organização (o
 * convite de conta nova usa o template "invite", com senha temporária). Sem
 * isto a pessoa nunca descobria a org nova: o seletor lembra a org anterior.
 * `orgName`/`invitedByName` são texto de usuário → escapeHtml.
 */
export function buildAddedToOrgTemplate(
  data: {
    memberName: string;
    orgName: string;
    invitedByName?: string;
    pendingPasswordChange?: boolean;
    appUrl: string;
  },
  locale?: UiLocale,
): TemplateResult {
  const D = emailDictionary(locale);
  const A = D.auth.addedToOrg;
  const memberName = escapeHtml(data.memberName);
  const orgName = escapeHtml(data.orgName);
  const by = data.invitedByName ? escapeHtml(data.invitedByName) : undefined;
  return {
    // Assunto é texto puro: vai sem escape (entidade apareceria crua).
    subject: A.subject(data.orgName),
    html: baseTemplate({
      locale,
      preheader: A.preheader(memberName, orgName),
      appUrl: data.appUrl,
      content: `
        ${heading(A.title(memberName))}
        ${paragraph(A.body(`<strong style="color: ${TEXT_PRIMARY};">${orgName}</strong>`, by))}
        ${paragraph(data.pendingPasswordChange ? A.pendingPassword : A.samePassword)}
        ${ctaButton(D.common.openApp, `${data.appUrl}/app`)}
      `,
    }),
  };
}
