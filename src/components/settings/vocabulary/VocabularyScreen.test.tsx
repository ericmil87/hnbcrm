import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { VocabularyScreen } from "./VocabularyScreen";

function setup() {
  const router = createMemoryRouter(
    [{ path: "/c", element: <VocabularyScreen saved={{}} locale="pt-BR" saving={false} onSave={vi.fn(async () => true)} /> }],
    { initialEntries: ["/c?secao=vocabulary"] },
  );
  render(<RouterProvider router={router} />);
  const leave = () => act(() => router.navigate("/c?secao=general"));
  const where = () => router.state.location.search;
  return { user: userEvent.setup(), leave, where };
}

const dialog = () => screen.queryByRole("dialog", { name: "Sair sem salvar?" });

describe("VocabularyScreen: sair sem salvar", () => {
  it("sem mudança, troca de seção direto", async () => {
    const { leave, where } = setup();
    await leave();
    expect(where()).toBe("?secao=general");
    expect(dialog()).toBeNull();
  });

  it("com mudança, pergunta; continuar editando mantém o que foi escolhido", async () => {
    const { user, leave, where } = setup();
    await user.click(screen.getByRole("radio", { name: "Reserva" }));
    await leave();
    expect(dialog()).not.toBeNull();
    expect(where()).toBe("?secao=vocabulary");
    await user.click(screen.getByRole("button", { name: "Continuar editando" }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(where()).toBe("?secao=vocabulary");
    expect(screen.getByRole("radio", { name: "Reserva" })).toBeChecked();
  });

  it("com mudança, sair sem salvar segue para a outra seção", async () => {
    const { user, leave, where } = setup();
    await user.click(screen.getByRole("radio", { name: "Reserva" }));
    await leave();
    await user.click(screen.getByRole("button", { name: "Sair sem salvar" }));
    await waitFor(() => expect(where()).toBe("?secao=general"));
  });
});
