import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

const alias = { "@": path.resolve(__dirname, "./src") };

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "backend-e-lib",
          environment: "edge-runtime",
          server: { deps: { inline: ["convex-test"] } },
          include: ["convex/**/*.test.ts", "src/**/*.test.ts"],
          // O prazo padrão (5 s) é do teste, não do produto. O 1º `convexTest` de cada arquivo carrega todos os módulos de `convex/`
          // (~1,3 s sozinho, mais de 5 s com a máquina carregada) e vários testes fazem trabalho real de CPU (ex.: bombas de PDF de
          // 400 MB). Estourar o prazo não cancela o corpo: ele segue rodando e o teste seguinte falha com "test began while previous
          // transaction was still open". Testes pesados de verdade continuam com prazo próprio, maior.
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        plugins: [react()],
        test: {
          name: "componentes",
          environment: "jsdom",
          include: ["src/**/*.test.tsx"],
          setupFiles: ["./src/test/setup.ts"],
        },
      },
    ],
  },
});
