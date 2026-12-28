import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";
import { useUnsavedGuard } from "@/components/settings/attendant/AttendantPanelFrame";
import { useOrgSwitch } from "./useOrgSwitch";

/** Como o `AuthLayout`: a org fica acima do roteamento, e a tela remonta quando ela muda. */
function Layout({ first }: { first: string | null }) {
  const [org, setOrg] = useState(first);
  const selectOrg = useOrgSwitch(org, setOrg);
  return (
    <>
      <p>Conta: {org ?? "nenhuma"}</p>
      <button onClick={() => selectOrg("b")}>Trocar</button>
      <button onClick={() => selectOrg("b", { keepUrl: true })}>Trocar com link</button>
      <Outlet key={org} context={org} />
    </>
  );
}
function Screen() {
  const [text, setText] = useState("");
  const guard = useUnsavedGuard(text !== "");
  return (
    <>
      <input aria-label="Rascunho" value={text} onChange={(e) => setText(e.target.value)} />
      {guard}
    </>
  );
}
function start(route: string, first: string | null = "a") {
  const router = createMemoryRouter([{ element: <Layout first={first} />, children: [{ path: "*", element: <Screen /> }] }], { initialEntries: [route] });
  render(<RouterProvider router={router} />);
  return router;
}
const url = (router: ReturnType<typeof start>) => router.state.location.pathname + router.state.location.search;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const write = () => fireEvent.change(screen.getByRole("textbox", { name: "Rascunho" }), { target: { value: "oi" } });

describe("useOrgSwitch", () => {
  it("sem nada por salvar, troca e limpa o link da org anterior", async () => {
    const router = start("/app/tarefas?task=t1&status=open");
    click("Trocar");
    expect(await screen.findByText("Conta: b")).toBeInTheDocument();
    expect(url(router)).toBe("/app/tarefas?status=open");
  });

  it("com mudança por salvar pergunta antes; desistir mantém conta, endereço e rascunho", async () => {
    const router = start("/app/painel?lead=l1");
    write();
    click("Trocar");
    await screen.findByRole("dialog", { name: "Sair sem salvar?" });
    expect(screen.getByText("Conta: a")).toBeInTheDocument();
    click("Continuar editando");
    expect(url(router)).toBe("/app/painel?lead=l1");
    expect(screen.getByRole("textbox", { name: "Rascunho" })).toHaveValue("oi");

    click("Trocar");
    await screen.findByRole("dialog", { name: "Sair sem salvar?" });
    click("Sair sem salvar");
    expect(await screen.findByText("Conta: b")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Rascunho" })).toHaveValue("");
    expect(url(router)).toBe("/app/painel");
  });

  it("quem desistiu e depois navega para outro lugar não troca de conta", async () => {
    const router = start("/app/painel");
    write();
    click("Trocar");
    await screen.findByRole("dialog", { name: "Sair sem salvar?" });
    click("Continuar editando");
    fireEvent.change(screen.getByRole("textbox", { name: "Rascunho" }), { target: { value: "" } });
    await act(() => router.navigate("/app/tarefas"));
    await waitFor(() => expect(url(router)).toBe("/app/tarefas"));
    expect(screen.getByText("Conta: a")).toBeInTheDocument();
  });

  it("sem org ativa o link fica", () => {
    const router = start("/app/tarefas?task=t1", null);
    click("Trocar");
    expect(screen.getByText("Conta: b")).toBeInTheDocument();
    expect(url(router)).toBe("/app/tarefas?task=t1");
  });

  it("`keepUrl` troca com org ativa sem mexer no endereço", () => {
    const router = start("/app/tarefas?task=t1");
    click("Trocar com link");
    expect(screen.getByText("Conta: b")).toBeInTheDocument();
    expect(url(router)).toBe("/app/tarefas?task=t1");
  });
});
