import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const aqui = path.dirname(fileURLToPath(import.meta.url));

// Config própria: os arquivos `*.run.ts` não casam com os globs da `vitest.config.mts` da raiz, então `npm run test` e o
// CI nunca os veem. Mesmo ambiente do backend lá (edge-runtime, convex-test embutido).
export default defineConfig({
  root: path.resolve(aqui, "../.."),
  envDir: aqui, // sem isto o Vite leria o .env.local da raiz (só variáveis VITE_, mas a prova não lê arquivo nenhum)
  test: {
    environment: "edge-runtime",
    server: { deps: { inline: ["convex-test"] } },
    include: ["scripts/copilot-prova/*.run.ts"],
    fileParallelism: false,
    testTimeout: 0, // quem limita é o teto de gasto e o prazo de cada turno
  },
});
