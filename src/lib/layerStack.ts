/**
 * Pilha de camadas (Modal, SlideOver). No Esc só a camada de CIMA fecha; antes, cada camada escutava o
 * `document` e uma única tecla fechava todas as aninhadas (aviso sobre folha, folha sobre painel...).
 *
 * A ordem vem de um contador tirado na primeira renderização aberta (`nextLayerOrder`): o React renderiza
 * o pai antes do filho, então uma camada filha montada no mesmo commit do pai fica por cima, mesmo que
 * seus efeitos rodem primeiro. A camada se registra ao abrir e sai ao fechar ou desmontar. Sem React.
 */
const layers = new Map<string, number>();
let counter = 0;

export function nextLayerOrder(): number {
  counter += 1;
  return counter;
}

/** Raiz DOM de cada camada que aceita ser inerte (SlideOver). A camada que NÃO é a do topo fica `inert`. */
const elements = new Map<string, HTMLElement>();

function syncInert(): void {
  let max = -Infinity;
  for (const order of layers.values()) if (order > max) max = order;
  for (const [id, el] of elements) {
    const mine = layers.get(id);
    if (mine !== undefined && mine < max) el.setAttribute("inert", "");
    else el.removeAttribute("inert");
  }
}

/** Registra (ou, com `null`, solta) a raiz DOM da camada. Imperativo de propósito: o `inert` sai no mesmo instante do `popLayer`, antes de o foco voltar. */
export function registerLayerElement(id: string, el: HTMLElement | null): void {
  if (el) elements.set(id, el);
  else elements.delete(id);
  syncInert();
}

export function pushLayer(id: string, order: number): void {
  layers.set(id, order);
  syncInert();
}

export function popLayer(id: string): void {
  layers.delete(id);
  syncInert();
}

/** A camada é a de cima (a única que reage ao Esc). */
export function isTopLayer(id: string): boolean {
  const mine = layers.get(id);
  if (mine === undefined) return false;
  for (const order of layers.values()) if (order > mine) return false;
  return true;
}

/** Só para testes. */
export function layerDepth(): number {
  return layers.size;
}
