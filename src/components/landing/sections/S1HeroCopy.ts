/**
 * Textos do hero (S1). Título e subtítulo reescritos em 12/11/2026 (benefício primeiro, depois o como);
 * o restante segue a copy aprovada (`copy/landing.md`).
 * Dias de teste e reembolso vêm do catálogo via `trustLine()`, nunca digitados.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { Chip } from "../kit";
import type { OnboardingNiche } from "@/lib/onboardingEntry";

export const heroEyebrow = () => t`Humanos e IAs no mesmo time`;
export const heroTitle = () => t`Seu WhatsApp atende na hora. Até quando você não pode.`;
export const heroSubtitle = () => t`Conte como é o seu negócio, do jeito que contaria a um amigo. Em minutos nasce uma IA que atende como você atenderia e chama a equipe quando a conversa pede gente. Você testa tudo antes de conectar o seu número.`;

export const HERO_PLACEHOLDERS = defineCopy(() => [
  t`Tenho uma clínica de estética em Recife…`,
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
  "instagram.com/minhaloja",
  t`Sou corretor e perco lead fora do horário…`,
  t`Vou mandar o flyer do meu evento`,
] as const);

export const heroStaticPlaceholder = () => t`Conte sobre o seu negócio`;
export const heroFieldLabel = () => t`Mensagem para o Copiloto`;
export const heroAttachLabel = () => t`Anexar arquivo (site, PDF ou imagem)`;
export const heroMicLabel = () => t`Gravar áudio`;
export const heroSendLabel = () => t`Enviar`;
/** Aviso do hero: a parte informativa do aviso de IA, sem o tom de proibição (o aviso completo aparece na conversa). */
export const heroHint = () => t`O que você escrever aqui fica só no seu navegador até você criar a conta. A conversa é processada por IA de provedores parceiros, inclusive fora do Brasil. Para começar, basta falar do seu negócio.`;
export const heroUploadNotice = () => t`Envio de arquivo e de áudio acontece depois de criar a conta.`;

export const heroChipsLabel = () => t`Escolha o seu tipo de negócio`;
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

export const heroSecondaryCta = () => t`Ver como funciona`;
export const heroPauseLabel = () => t`Pausar animação`;
export const heroResumeLabel = () => t`Retomar animação`;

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

export const heroChatTitle = () => t`Copiloto HNBCRM`;
export const heroChatStatus = () => t`online agora`;
export const HERO_BUBBLES = defineCopy(() => [
  t`Oi! Me conta: o que você vende e como atende hoje?`,
  t`Pode escrever, mandar um áudio, o link do site ou o flyer.`,
] as const);
