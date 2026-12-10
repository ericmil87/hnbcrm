/**
 * Deep link do painel que abre o modal de trocar plano com um canal a mais. O fluxo novo (canais, celular,
 * pró-rata) só aparece quando o SERVIDOR o indica (flag do cartão por org); o front não liga nada sozinho.
 */
export const ADD_CHANNEL_PATH = "/app/configuracoes?secao=billing&acao=adicionar-canal";
