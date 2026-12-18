import { FileText, Image as ImageIcon, Mic } from "lucide-react";
import type { SimulatedVoice } from "@/lib/voiceTest";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

// Tipos e constantes do simulador do Atendente IA (fonte única, usada por AttendantSimulator).

export type SimKind = "text" | "audio" | "image" | "file";

export type SimTurn = {
  role: "customer" | "agent";
  content: string;
  audio?: boolean;
  image?: boolean;
  file?: boolean;
  /** Quem falou, no modo grupo. */
  senderName?: string;
  actions?: string[];
  /** Teste da resposta em áudio: o que a voz faria com esta resposta. */
  voice?: SimulatedVoice;
};

/** Sala fictícia do modo grupo do simulador. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (enviado ao servidor)
export const SIM_GROUP = { subject: "Grupo de clientes (teste)", participantsCount: 12 };

export const SIM_KINDS: Array<{
  kind: Exclude<SimKind, "text">;
  Icon: typeof Mic;
  label: string;
  hint: string;
  placeholder: string;
}> = defineCopy(() => [
  {
    kind: "audio",
    Icon: Mic,
    label: t`nota de voz (transcrita)`,
    hint: t`Enviar como nota de voz — o texto vira a transcrição`,
    placeholder: t`Transcrição da nota de voz…`,
  },
  {
    kind: "image",
    Icon: ImageIcon,
    label: t`imagem (lida pela IA)`,
    hint: t`Enviar como imagem — o texto vira a descrição que a leitura de imagens produziria`,
    placeholder: t`O que a IA leu na imagem (ex.: comprovante de Pix de R$ 1.247,90 em 26/08)...`,
  },
  {
    kind: "file",
    Icon: FileText,
    label: t`arquivo (só o nome chega)`,
    hint: t`Enviar como arquivo — só o NOME chega à IA, que não consegue abrir o conteúdo`,
    placeholder: t`Nome do arquivo (ex.: comprovante-pix.pdf)...`,
  },
]);

export type SimTransport = "meta" | "bridge" | "instagram" | "messenger";

export const SIM_TRANSPORT_OPTIONS: Array<{ value: SimTransport; label: string }> = defineCopy(() => [
  { value: "meta", label: t`WhatsApp oficial (Meta)` },
  { value: "bridge", label: t`WhatsApp por QR code` },
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
  { value: "instagram", label: "Instagram" },
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
  { value: "messenger", label: "Messenger" },
]);
