// Guarda: em produção o @lingui/core NÃO instala o compilador de mensagens. Como o português fica
// dentro do bundle em formato ICU, sem `setMessagesCompiler` (src/i18n/index.ts) todo texto com
// variável sairia cru ("Olá, {nome}") para todos os clientes, e nem `npm run test` nem `vite dev`
// mostrariam. Este teste recria os módulos com NODE_ENV=production.
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function productionI18n() {
  vi.stubEnv("NODE_ENV", "production");
  vi.resetModules();
  return (await import("./index")).i18n;
}

describe("i18n em modo produção", () => {
  it("interpola a mensagem-fonte em português sem catálogo", async () => {
    const i18n = await productionI18n();
    expect(i18n.locale).toBe("pt-BR");
    expect(i18n._({ id: "x1", message: "Olá, {nome}", values: { nome: "Ana" } })).toBe("Olá, Ana");
    expect(i18n._({ id: "x2", message: "Obrigado, '{nome}'!" })).toBe("Obrigado, {nome}!");
  });

  it("texto sem tradução no catálogo de outro idioma cai no português interpolado", async () => {
    const i18n = await productionI18n();
    i18n.loadAndActivate({ locale: "es", messages: { x3: "Hola" } });
    expect(i18n._({ id: "x3", message: "Olá" })).toBe("Hola");
    expect(i18n._({ id: "x4", message: "{count} tarefas", values: { count: 3 } })).toBe("3 tarefas");
  });
});
