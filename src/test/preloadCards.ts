import { CARD_COMPONENTS, type LazyCardComponent } from "@/components/cards/registry";

/**
 * Os cartões são carregados por `lazyCard` (um arquivo por família). Num teste de página inteira, o primeiro
 * `findBy…` (1 s) esperava também o Vite transformar esses arquivos, e com a máquina ocupada não dava tempo: o teste
 * falhava por carga, não por defeito. Chame em `beforeAll`: os módulos ficam em cache e o cartão monta no instante
 * seguinte, como no navegador com os arquivos já baixados.
 */
export async function preloadCards(): Promise<void> {
  await Promise.all(Object.values(CARD_COMPONENTS).map((Card) => (Card && "preload" in Card ? (Card as LazyCardComponent).preload() : undefined)));
}
