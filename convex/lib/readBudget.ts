/**
 * Verba de leitura de UMA transação: conta documentos e bytes já lidos, para parar antes do teto do Convex (16 MiB por
 * transação), que derruba a mutation inteira. Quem lê chama `add` a cada documento e confere `spent` antes do próximo.
 * Os bytes são os do JSON do documento: aproximação, por isso use com folga.
 */
export type ReadBudget = {
  readonly docs: number;
  readonly bytes: number;
  readonly spent: boolean;
  add: (doc: unknown) => void;
};

const encoder = new TextEncoder();
const sizeOf = (doc: unknown) => (doc === null || doc === undefined ? 0 : encoder.encode(JSON.stringify(doc)).length);

export function readBudget(limits: { docs: number; bytes: number }): ReadBudget {
  let docs = 0;
  let bytes = 0;
  return {
    get docs() {
      return docs;
    },
    get bytes() {
      return bytes;
    },
    get spent() {
      return docs >= limits.docs || bytes >= limits.bytes;
    },
    add(doc) {
      docs += 1;
      bytes += sizeOf(doc);
    },
  };
}
