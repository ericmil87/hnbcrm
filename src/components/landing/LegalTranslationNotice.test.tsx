import { afterEach, describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { i18n } from "@/i18n";
import { LegalTranslationNotice } from "./LegalTranslationNotice";

const NOTICE = "Esta é uma tradução de cortesia";

function renderNotice(href: string) {
  return render(
    <MemoryRouter>
      <LegalTranslationNotice portugueseHref={href} />
    </MemoryRouter>,
  );
}

describe("LegalTranslationNotice", () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "pt-BR", messages: {} });
  });

  it("em português não aparece", () => {
    const { container } = renderNotice("/termos");
    expect(container.textContent).not.toContain(NOTICE);
    expect(container.innerHTML).toBe("");
  });

  it("em outro idioma aparece com o link para a versão em português", () => {
    i18n.loadAndActivate({ locale: "es", messages: {} });
    const { container } = renderNotice("/privacidade");
    expect(container.textContent).toContain(NOTICE);
    expect(container.textContent).toContain("Em caso de divergência, vale a versão em português.");
    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/privacidade");
    expect(link?.textContent).toBe("a versão em português");
  });
});
