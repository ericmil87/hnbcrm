import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import { activateLocale, activeLocale } from "./index";

function Sample({ name, count }: { name: string; count: number }) {
  return (
    <section aria-label={t`Resumo`}>
      <p>
        <Trans>
          Olá, <strong>{name}</strong>. Você tem {count} tarefas.
        </Trans>
      </p>
    </section>
  );
}

afterEach(() => activateLocale("pt-BR"));

describe("<Trans> e t em componente", () => {
  it("sem provider e sem catálogo: português", () => {
    render(<Sample name="Ana" count={3} />);
    expect(screen.getByLabelText("Resumo")).toBeInTheDocument();
    expect(screen.getByText("Ana").tagName).toBe("STRONG");
    expect(screen.getByRole("paragraph")).toHaveTextContent("Olá, Ana. Você tem 3 tarefas.");
  });

  it("com catálogo: traduz mantendo a marcação e as variáveis", () => {
    i18n.loadAndActivate({
      locale: "es",
      messages: {
        [generateMessageId("Resumo")]: "Resumen",
        [generateMessageId("Olá, <0>{name}</0>. Você tem {count} tarefas.")]: "Hola, <0>{name}</0>. Tienes {count} tareas.",
      },
    });
    render(<Sample name="Ana" count={3} />);
    expect(screen.getByLabelText("Resumen")).toBeInTheDocument();
    expect(screen.getByText("Ana").tagName).toBe("STRONG");
    expect(screen.getByRole("paragraph")).toHaveTextContent("Hola, Ana. Tienes 3 tareas.");
  });
});

describe("activateLocale", () => {
  it("carrega o catálogo compilado de cada idioma e ajusta <html lang>", async () => {
    await activateLocale("es");
    expect(activeLocale()).toBe("es");
    expect(document.documentElement.lang).toBe("es");
    await activateLocale("en");
    expect(activeLocale()).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    await activateLocale("pt-BR");
    expect(document.documentElement.lang).toBe("pt-BR");
    // Carrega os três catálogos compilados (≈3 s sozinho, e cresce com eles); o padrão de 5 s estoura no CI sob carga.
  }, 20_000);
});
