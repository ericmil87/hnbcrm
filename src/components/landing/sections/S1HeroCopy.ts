/**
 * Textos do hero (S1). Título e subtítulo reescritos em 12/11/2026 (benefício primeiro, depois o como);
 * o restante segue a copy aprovada (`copy/landing.md`).
 * Dias de teste e reembolso vêm do catálogo via `trustLine()`, nunca digitados.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { Chip } from "../kit";
import type { OnboardingNiche } from "@/lib/onboardingEntry";
import { AI_PROCESSING_NOTICE_CORE } from "@/lib/onboardingChat";

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_EYEBROW = "Humanos e IAs no mesmo time";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_TITLE = "Seu WhatsApp atende na hora. Até quando você não pode.";
/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo) */
export const HERO_SUBTITLE =
  "Conte como é o seu negócio, do jeito que contaria a um amigo. Em minutos nasce uma IA que atende como você atenderia e chama a equipe quando a conversa pede gente. Você testa tudo antes de conectar o seu número.";
/* eslint-enable lingui/no-unlocalized-strings */

export const HERO_PLACEHOLDERS = defineCopy(() => [
  t`Tenho uma clínica de estética em Recife…`,
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
  "instagram.com/minhaloja",
  t`Sou corretor e perco lead fora do horário…`,
  t`Vou mandar o flyer do meu evento`,
] as const);

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_STATIC_PLACEHOLDER = "Conte sobre o seu negócio";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_FIELD_LABEL = "Mensagem para o Copiloto";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_ATTACH_LABEL = "Anexar arquivo (site, PDF ou imagem)";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_MIC_LABEL = "Gravar áudio";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_SEND_LABEL = "Enviar";
/** Aviso do hero: a parte informativa do aviso de IA, sem o tom de proibição (o aviso completo aparece na conversa). */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (derivado de cópia)
export const HERO_HINT = `O que você escrever aqui fica só no seu navegador até você criar a conta. ${AI_PROCESSING_NOTICE_CORE} Para começar, basta falar do seu negócio.`;
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_UPLOAD_NOTICE = "Envio de arquivo e de áudio acontece depois de criar a conta.";

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_CHIPS_LABEL = "Escolha o seu tipo de negócio";
export const HERO_CHIPS: readonly (Chip & { id: OnboardingNiche })[] = defineCopy(() => [
  { id: "clinica", label: t`Clínica` },
  { id: "terapeuta", label: t`Terapeuta` },
  { id: "corretor", label: t`Corretor` },
  { id: "loja", label: t`Loja` },
  { id: "eventos", label: t`Eventos` },
  { id: "outro", label: t`Outro` },
]);

/** Mensagem que cada chip leva ao onboarding. "Outro" só foca o campo. */
/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (enviado ao servidor) */
export const HERO_CHIP_MESSAGES: Record<OnboardingNiche, string> = {
  clinica: "Tenho uma clínica e quero atender os pacientes no WhatsApp",
  terapeuta: "Sou terapeuta e atendo online e presencial",
  corretor: "Sou corretor e perco lead fora do horário",
  loja: "Tenho uma loja e vendo pelo WhatsApp e pelo Instagram",
  eventos: "Organizo eventos e quero atender o público",
  outro: "",
};
/* eslint-enable lingui/no-unlocalized-strings */

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_SECONDARY_CTA = "Ver como funciona";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_PAUSE_LABEL = "Pausar animação";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_RESUME_LABEL = "Retomar animação";

export type HeroChatVariant = "hero" | "final";

/**
 * Rótulos acessíveis por instância: o hero e o CTA final ficam na mesma página, então
 * cada controle precisa de um nome distinto (leitor de tela, `getByRole`).
 */
export const HERO_CHAT_LABELS: Record<
  HeroChatVariant,
  { region: string; field: string; send: string; attach: string; mic: string; chips: string; pause: string; resume: string }
> = defineCopy(() => ({
  hero: {
    region: t`Conversa com Copiloto HNBCRM`,
    field: t`Mensagem para o Copiloto`,
    send: t`Enviar`,
    attach: t`Anexar arquivo (site, PDF ou imagem)`,
    mic: t`Gravar áudio`,
    chips: t`Escolha o seu tipo de negócio`,
    pause: t`Pausar animação`,
    resume: t`Retomar animação`,
  },
  final: {
    region: t`Conversa com Copiloto HNBCRM, para começar agora`,
    field: t`Mensagem para o Copiloto, para começar agora`,
    send: t`Enviar e começar`,
    attach: t`Anexar arquivo e começar (site, PDF ou imagem)`,
    mic: t`Gravar áudio e começar`,
    chips: t`Escolha o seu tipo de negócio para começar`,
    pause: t`Pausar animação do final da página`,
    resume: t`Retomar animação do final da página`,
  },
}));

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_CHAT_TITLE = "Copiloto HNBCRM";
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const HERO_CHAT_STATUS = "online agora";
export const HERO_BUBBLES = defineCopy(() => [
  t`Oi! Me conta: o que você vende e como atende hoje?`,
  t`Pode escrever, mandar um áudio, o link do site ou o flyer.`,
] as const);
