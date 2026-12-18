import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Id } from "../../../convex/_generated/dataModel";
import { LOCALE_STORAGE_KEY } from "@/i18n/locale";

const save = vi.fn();
vi.mock("convex/react", () => ({ useMutation: () => save }));
const reloadIntoLocale = vi.fn();
vi.mock("@/i18n/deviceLocale", async (original) => ({
  ...(await original<typeof import("@/i18n/deviceLocale")>()),
  reloadIntoLocale: (...args: unknown[]) => reloadIntoLocale(...args),
}));
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (m: string) => toastError(m) } }));

import { LanguagePicker } from "./LanguagePicker";

const ORG = "org1" as Id<"organizations">;

beforeEach(() => {
  save.mockReset();
  reloadIntoLocale.mockReset();
  toastError.mockReset();
  localStorage.clear();
});

describe("LanguagePicker", () => {
  it("não aparece enquanto só o português está liberado (fundação publicada sem tradução)", () => {
    const { container } = render(<LanguagePicker organizationId={ORG} locales={["pt-BR"]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("por padrão segue o build: sem VITE_I18N_LOCALES não aparece", () => {
    const { container } = render(<LanguagePicker organizationId={ORG} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lista cada idioma no próprio idioma e marca o atual", () => {
    render(<LanguagePicker organizationId={ORG} locales={["pt-BR", "es", "en"]} />);
    expect(screen.getByRole("group", { name: "Idioma" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Português (Brasil)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Español" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "English" })).toHaveAttribute("lang", "en");
  });

  it("ao escolher: salva na conta, grava no aparelho e recarrega", async () => {
    save.mockResolvedValue(null);
    render(<LanguagePicker organizationId={ORG} locales={["pt-BR", "es"]} />);
    await userEvent.click(screen.getByRole("button", { name: "Español" }));
    expect(save).toHaveBeenCalledWith({ organizationId: ORG, locale: "es" });
    await waitFor(() => expect(reloadIntoLocale).toHaveBeenCalledWith("es", { force: true }));
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("es");
  });

  it("clicar no idioma atual não faz nada", async () => {
    render(<LanguagePicker organizationId={ORG} locales={["pt-BR", "es"]} />);
    await userEvent.click(screen.getByRole("button", { name: "Português (Brasil)" }));
    expect(save).not.toHaveBeenCalled();
    expect(reloadIntoLocale).not.toHaveBeenCalled();
  });

  it("falha ao salvar: avisa, não recarrega e não grava no aparelho", async () => {
    save.mockRejectedValue(new Error("offline"));
    render(<LanguagePicker organizationId={ORG} locales={["pt-BR", "es"]} />);
    await userEvent.click(screen.getByRole("button", { name: "Español" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Não foi possível salvar o idioma. Tente de novo."));
    expect(reloadIntoLocale).not.toHaveBeenCalled();
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    expect(screen.getByRole("button", { name: "Español" })).toBeEnabled();
  });
});
