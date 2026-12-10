/**
 * Folhas da Agenda (Modal no celular, rolagem dentro do painel): com o teclado aberto o botão principal ficava abaixo
 * da dobra e o indicador de passos rolava embora. O `Modal` global NÃO muda; estas classes cancelam o respiro do corpo
 * (`p-4 md:p-6`) e fixam o rodapé/cabeçalho da própria folha. O `Modal` aplica `pb-safe` só com o teclado fechado e abaixo do conteúdo; o rodapé fixo cobre a barra do iPhone quando gruda (com o teclado fechado e em repouso o respiro soma os dois, sem esconder nada). Fundo opaco (nada fica visível por baixo) e `z-10`.
 */
export const SHEET_FOOTER = "sticky bottom-0 z-10 -mx-4 -mb-4 border-t border-border bg-surface-overlay px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-mx-6 md:-mb-6 md:px-6";
/** Indicador de passos fixo ABAIXO do cabeçalho da `AgendaSheet` (56 px = `top-14`). */
export const SHEET_HEADER = "sticky top-14 z-10 -mx-4 bg-surface-overlay px-4 py-3 md:-mx-6 md:px-6";
