import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { ReactElement } from "react";

// A build with Spanish and English enabled (the test build itself has only Portuguese).
vi.mock("@/i18n", async (original) => ({
  ...(await original<typeof import("@/i18n")>()),
  ENABLED_LOCALES: ["pt-BR", "es", "en"],
}));

import { SEO } from "./SEO";

const SITE = "https://hnbcrm.com";

function renderAt(url: string, ui: ReactElement) {
  const prefix = /^\/(es|en)(\/|$)/.exec(url)?.[1];
  const router = createMemoryRouter([{ path: "*", element: ui }], {
    initialEntries: [url],
    ...(prefix ? { basename: `/${prefix}` } : {}),
  });
  return render(
    <HelmetProvider>
      <RouterProvider router={router} />
    </HelmetProvider>,
  );
}

const linkHref = (selector: string) => document.head.querySelector<HTMLLinkElement>(selector)?.getAttribute("href");
const alternates = () =>
  Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="alternate"]')).map((l) => [l.hreflang, l.getAttribute("href")]);

afterEach(() => {
  cleanup();
  document.head.innerHTML = "";
});

describe("SEO: language versions", () => {
  it("Portuguese page: own canonical, hreflang for every language and x-default", async () => {
    renderAt("/precos", <SEO title="Preços" canonical={`${SITE}/precos`} />);
    await waitFor(() => expect(linkHref('link[rel="canonical"]')).toBe(`${SITE}/precos`));
    expect(alternates()).toEqual([
      ["pt-BR", `${SITE}/precos`],
      ["es", `${SITE}/es/precos`],
      ["en", `${SITE}/en/precos`],
      ["x-default", `${SITE}/precos`],
    ]);
  });

  it("under /es the Portuguese canonical the page passes becomes the Spanish URL", async () => {
    renderAt("/es/precos", <SEO title="Precios" canonical={`${SITE}/precos`} />);
    await waitFor(() => expect(linkHref('link[rel="canonical"]')).toBe(`${SITE}/es/precos`));
    expect(document.head.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(`${SITE}/es/precos`);
    expect(alternates()).toHaveLength(4);
  });

  it("default canonical of the landing under /en is the prefixed root", async () => {
    renderAt("/en", <SEO />);
    await waitFor(() => expect(linkHref('link[rel="canonical"]')).toBe(`${SITE}/en`));
  });

  it("og:locale:alternate lists the other languages", async () => {
    renderAt("/", <SEO />);
    await waitFor(() => expect(document.head.querySelector('meta[property="og:locale"]')?.getAttribute("content")).toBe("pt_BR"));
    const alt = Array.from(document.head.querySelectorAll('meta[property="og:locale:alternate"]')).map((m) => m.getAttribute("content"));
    expect(alt).toEqual(["es_ES", "en_US"]);
  });

  it("no hreflang on pages without language versions or with noindex", async () => {
    renderAt("/entrar", <SEO title="Entrar" noindex />);
    await waitFor(() => expect(linkHref('link[rel="canonical"]')).toBe(`${SITE}/entrar`));
    expect(alternates()).toEqual([]);
  });
});
