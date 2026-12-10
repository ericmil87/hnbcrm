/**
 * Folhas da Agenda (Modal no celular, rolagem dentro do painel): com o teclado aberto o botão principal ficava abaixo
 * da dobra e o indicador de passos rolava embora. O `Modal` global NÃO muda; estas classes cancelam o respiro do corpo
 * (`p-4 md:p-6`) e fixam o rodapé/cabeçalho da própria folha. Fundo opaco (nada fica visível por baixo) e `z-10`.
 */
export const SHEET_FOOTER = "sticky bottom-0 z-10 -mx-4 -mb-4 border-t border-border bg-surface-overlay px-4 py-3 md:-mx-6 md:-mb-6 md:px-6";
export const SHEET_HEADER = "sticky top-0 z-10 -mx-4 -mt-4 bg-surface-overlay px-4 py-3 md:-mx-6 md:-mt-6 md:px-6";
