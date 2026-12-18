/**
 * Cartões do tutorial guiado (plano 4.5): 5 cenas curtas de 2 bolhas, mostradas
 * depois do teste do atendente e disponíveis depois pelo menu de ajuda.
 * Só conteúdo (sem Convex): os textos das bolhas são exemplos inventados.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

export type TutorialSide = "customer" | "team" | "ai" | "copilot";

export interface TutorialBubble {
  from: TutorialSide;
  label?: string;
  text: string;
}

export interface TutorialCardData {
  id: "traducao" | "audio_imagem" | "pedido_de_ajuda" | "copiloto" | "aviso_celular";
  title: string;
  /** O que acontece, em uma ou duas frases honestas. */
  body: string;
  scene: readonly [TutorialBubble, TutorialBubble];
}

export const TUTORIAL_CARDS: readonly TutorialCardData[] = defineCopy(() => [
  {
    id: "traducao",
    title: t`Clientes de outros idiomas`,
    body: t`Quando um cliente escreve em outro idioma, você lê em português e responde em português. A mensagem sai no idioma dele.`,
    scene: [
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "customer", label: t`Cliente`, text: "Hola, ¿tienen lugar para el sábado?" },
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "team", label: t`Você vê`, text: "Olá, vocês têm vaga para sábado?" },
    ],
  },
  {
    id: "audio_imagem",
    title: t`Áudio e imagem`,
    body: t`O atendente entende nota de voz (transcrita) e lê imagens, como um comprovante. Isso depende de a IA estar ativa.`,
    scene: [
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "customer", label: t`Cliente`, text: "Nota de voz: queria saber o preço do plano." },
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "ai", label: t`Atendente IA`, text: "Entendi o seu áudio: você quer o preço do plano. Posso explicar as opções?" },
    ],
  },
  {
    id: "pedido_de_ajuda",
    title: t`Pedido de ajuda à equipe`,
    body: t`Quando o assunto é delicado ou o cliente pede uma pessoa, o atendente chama a sua equipe. A conversa aparece em Requer atenção, com um resumo.`,
    scene: [
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "customer", label: t`Cliente`, text: "Prefiro falar com uma pessoa, o meu caso é diferente." },
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "ai", label: t`Atendente IA`, text: "Claro. Vou chamar a nossa equipe e já passo o resumo da conversa." },
    ],
  },
  {
    id: "copiloto",
    title: t`Copiloto: pergunte em vez de procurar`,
    body: t`O Copiloto responde sobre os seus dados e prepara ações. Antes de mudar algo, ele mostra o que vai fazer e espera a sua confirmação.`,
    scene: [
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "team", label: t`Você`, text: "Quais clientes estão sem resposta há 3 dias?" },
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "copilot", label: t`Copiloto`, text: "Encontrei 4. Quer que eu crie uma tarefa de retorno para cada um?" },
    ],
  },
  {
    id: "aviso_celular",
    title: t`Aviso no celular`,
    body: t`Instale o HNBCRM no celular (adicionar à tela inicial) e ligue os avisos: você fica sabendo quando um cliente escreve ou pede ajuda.`,
    scene: [
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "customer", label: t`Cliente`, text: "Oi, o comprovante chegou aí?" },
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
      { from: "team", label: t`Aviso no celular`, text: "Nova mensagem de um cliente no HNBCRM." },
    ],
  },
]);
