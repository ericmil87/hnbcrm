import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConsentBannerView, type ConsentBannerViewProps } from "./ConsentBannerView";
import { bannerMode } from "./ConsentBannerRoot";
import { CookiePreferencesLink } from "./CookiePreferencesLink";
import { rawColorHits } from "@/test/rawColorDom";

function renderView(over: Partial<ConsentBannerViewProps> = {}) {
  const props: ConsentBannerViewProps = {
    mode: "choice",
    current: "unset",
    reopened: false,
    onAccept: vi.fn(),
    onReject: vi.fn(),
    onClose: vi.fn(),
    onOpenPrivacy: vi.fn(),
    ...over,
  };
  const utils = render(<ConsentBannerView {...props} />);
  return { ...utils, props };
}

describe("ConsentBannerView", () => {
  it("is a labelled, non-modal region with two equal-weight buttons and the privacy link", () => {
    renderView();
    const region = screen.getByRole("region", { name: "Cookies e medição de uso" });
    expect(region).not.toHaveAttribute("aria-modal");
    expect(screen.queryByRole("dialog")).toBeNull();
    const reject = screen.getByRole("button", { name: "Recusar" });
    const accept = screen.getByRole("button", { name: "Aceitar" });
    expect(reject.className).toBe(accept.className); // same weight, nothing pre-selected
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("link", { name: "Política de privacidade" })).toHaveAttribute("href", "/privacidade#medicao-de-uso");
  });

  it("does not steal focus when it appears by itself", () => {
    renderView();
    expect(document.activeElement).toBe(document.body);
  });

  it("calls the handlers", () => {
    const { props } = renderView();
    fireEvent.click(screen.getByRole("button", { name: "Aceitar" }));
    fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
    fireEvent.click(screen.getByRole("link", { name: "Política de privacidade" }));
    expect(props.onAccept).toHaveBeenCalledTimes(1);
    expect(props.onReject).toHaveBeenCalledTimes(1);
    expect(props.onOpenPrivacy).toHaveBeenCalledTimes(1);
  });

  it("reopened: focuses the first action, shows the current choice, Esc closes", () => {
    const { props } = renderView({ reopened: true, current: "granted" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Recusar" }));
    expect(screen.getByText("Sua escolha atual: aceitar.")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("no-tracking mode: only a notice and Fechar", () => {
    const { props } = renderView({ mode: "no-tracking", reopened: true });
    expect(screen.queryByRole("button", { name: "Aceitar" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(props.onClose).toHaveBeenCalled();
  });

  it.each(["whatsapp", "whatsapp-dark", "dark", "light"])("uses tokens only (%s)", (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const { container } = renderView();
    expect(rawColorHits(container)).toEqual([]);
  });
});

describe("bannerMode", () => {
  const base = { consent: "unset" as const, preferencesOpen: false, noTracking: false };
  it("shows on public pages and /entrar without a choice", () => {
    for (const pathname of ["/", "/precos", "/entrar", "/privacidade"]) expect(bannerMode({ ...base, pathname }), pathname).toBe("choice");
  });
  it("never inside /app, /comecar, /f, /notificacoes unless reopened", () => {
    for (const pathname of ["/app/painel", "/comecar", "/f/x", "/notificacoes/desativar"]) {
      expect(bannerMode({ ...base, pathname }), pathname).toBe("hidden");
    }
  });
  it("hidden after a choice; reopen shows it again; Do Not Track shows only the notice on reopen", () => {
    expect(bannerMode({ ...base, pathname: "/", consent: "denied" })).toBe("hidden");
    expect(bannerMode({ ...base, pathname: "/", consent: "granted", preferencesOpen: true })).toBe("choice");
    expect(bannerMode({ ...base, pathname: "/", noTracking: true })).toBe("hidden");
    expect(bannerMode({ ...base, pathname: "/", noTracking: true, preferencesOpen: true })).toBe("no-tracking");
  });
});

describe("CookiePreferencesLink", () => {
  it("renders nothing without VITE_POSTHOG_KEY (tests run unconfigured)", () => {
    const { container } = render(<CookiePreferencesLink />);
    expect(container).toBeEmptyDOMElement();
  });
});
