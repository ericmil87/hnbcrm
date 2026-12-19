import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { ReactElement } from "react";
import { LOCALE_STORAGE_KEY } from "@/i18n/locale";

const reloadIntoLocale = vi.fn();
vi.mock("@/i18n/deviceLocale", async (original) => ({
  ...(await original<typeof import("@/i18n/deviceLocale")>()),
  reloadIntoLocale: (...args: unknown[]) => reloadIntoLocale(...args),
}));

import { DeviceLanguageButton, PublicLanguageButton, PublicLanguageLinks } from "./LanguageSwitcher";

const ALL = ["pt-BR", "es", "en"] as const;

/** Mounts `ui` at `url`, with the basename main.tsx gives a prefixed page (`/es/...` -> `/es`). */
function renderAt(url: string, ui: ReactElement) {
  const prefix = /^\/(es|en)(\/|$)/.exec(url)?.[1];
  const router = createMemoryRouter([{ path: "*", element: ui }], {
    initialEntries: [url],
    ...(prefix ? { basename: `/${prefix}` } : {}),
  });
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  reloadIntoLocale.mockReset();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("PublicLanguageLinks (rodapé)", () => {
  it("só português habilitado: não aparece (padrão do build sem VITE_I18N_LOCALES)", () => {
    expect(renderAt("/precos", <PublicLanguageLinks />).container).toBeEmptyDOMElement();
    expect(renderAt("/precos", <PublicLanguageLinks locales={["pt-BR"]} />).container).toBeEmptyDOMElement();
  });

  it("em /es/precos: a mesma página em cada idioma, com o atual marcado", () => {
    renderAt("/es/precos", <PublicLanguageLinks locales={ALL} />);
    const nav = screen.getByRole("navigation", { name: "Idioma" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/precos", "/es/precos", "/en/precos"]);
    expect(links.map((a) => a.getAttribute("hreflang"))).toEqual(["pt-BR", "es", "en"]);
    expect(within(nav).getByRole("link", { name: "Español" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Português (Brasil)" })).not.toHaveAttribute("aria-current");
  });

  it("na home em português, só os idiomas habilitados", () => {
    renderAt("/", <PublicLanguageLinks locales={["pt-BR", "en"]} />);
    const links = within(screen.getByRole("navigation", { name: "Idioma" })).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/", "/en"]);
  });
});

describe("PublicLanguageButton (cabeçalho)", () => {
  it("só português habilitado: não aparece", () => {
    expect(renderAt("/", <PublicLanguageButton />).container).toBeEmptyDOMElement();
  });

  it("abre a URL equivalente no idioma escolhido, sem gravar nada no aparelho", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    renderAt("/en/funcionalidades", <PublicLanguageButton locales={ALL} />);
    const trigger = screen.getByRole("button", { name: "Escolher idioma" });
    expect(trigger.className).toContain("min-h-11");
    expect(trigger.className).toContain("min-w-11");
    await userEvent.click(trigger);
    expect(screen.getByRole("menuitemradio", { name: "English" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Español" }));
    expect(assign).toHaveBeenCalledWith("/es/funcionalidades");
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it("escolher o idioma atual não navega", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    renderAt("/precos", <PublicLanguageButton locales={ALL} />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher idioma" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Português (Brasil)" }));
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("DeviceLanguageButton (/entrar)", () => {
  it("só português habilitado: não aparece", () => {
    expect(renderAt("/entrar", <DeviceLanguageButton />).container).toBeEmptyDOMElement();
  });

  it("grava o idioma do aparelho (sem dono) e recarrega nele", async () => {
    localStorage.setItem("hnbcrm:locale-user", "user1");
    renderAt("/entrar", <DeviceLanguageButton locales={ALL} />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher idioma" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "English" }));
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en");
    expect(localStorage.getItem("hnbcrm:locale-user")).toBeNull();
    expect(reloadIntoLocale).toHaveBeenCalledWith("en", { force: true });
  });
});
