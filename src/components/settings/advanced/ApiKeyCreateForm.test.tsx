import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import { rawColorHits } from "@/test/rawColorDom";
import { ApiKeyCreateForm, effectivePresetPermissions, type ApiKeyFormMember } from "./ApiKeyCreateForm";
import { DEFAULT_PERMISSIONS, type Permissions } from "../../../../convex/lib/permissions";

const MEMBERS: ApiKeyFormMember[] = [
  { _id: "m_ai", name: "Robô Vendas", type: "ai", role: "ai" },
  { _id: "m_me", name: "Ana Admin", type: "human", role: "admin" },
  { _id: "m_other", name: "Beto Atendente", type: "human", role: "agent" },
];

function setup(currentMemberId = "m_me", extra: { canChooseMember?: boolean; creatorPermissions?: Permissions } = {}) {
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const view = renderWithRouter(
    <ApiKeyCreateForm
      members={MEMBERS}
      currentMemberId={currentMemberId}
      canChooseMember={extra.canChooseMember ?? true}
      creatorPermissions={extra.creatorPermissions}
      onSubmit={onSubmit}
      onCancel={onCancel}
    />
  );
  return { onSubmit, onCancel, container: view.container };
}

const summary = () => screen.getByRole("region", { name: "Permissões efetivas" });

describe("ApiKeyCreateForm", () => {
  it("Catálogo só entra no resumo com o módulo ligado", () => {
    setup();
    expect(within(summary()).queryByText("Catálogo")).not.toBeInTheDocument();
    const on = renderWithRouter(
      <ApiKeyCreateForm members={MEMBERS} currentMemberId="m_me" canChooseMember catalogEnabled onSubmit={() => {}} onCancel={() => {}} />,
    );
    expect(within(on.container).getByText("Catálogo")).toBeInTheDocument();
  });

  it("padrão: membro IA, preset Atendimento, sem escolha agente × pessoa; envia actsAs agent", async () => {
    const { onSubmit, container } = setup();
    expect(screen.getByRole("radio", { name: /Atendimento/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("radiogroup", { name: "Como a chave age" })).not.toBeInTheDocument();
    expect(within(summary()).getByText("Chaves API")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Nome da chave/), "Site");
    await userEvent.click(screen.getByRole("button", { name: /Criar chave/ }));
    expect(onSubmit).toHaveBeenCalledWith({
      name: "Site", teamMemberId: "m_ai", preset: "attendance", actsAs: "agent", confirmActsAsPerson: false,
    });
    expect(rawColorHits(container)).toEqual([]);
  });

  it("Somente leitura: o resumo diz que só lê e nunca passa do membro", async () => {
    setup();
    await userEvent.click(screen.getByRole("radio", { name: /Somente leitura/ }));
    expect(within(summary()).getByText("Esta chave só lê")).toBeInTheDocument();
    const ro = effectivePresetPermissions("readOnly", MEMBERS[2]);
    expect(ro.leads).toBe("view_all");
    expect(ro.apiKeys).toBe("none");
    const full = effectivePresetPermissions("member", MEMBERS[2]);
    expect(full.leads).toBe("edit_own");
  });

  it("humano: age como agente por padrão; 'age como eu' só para si e exige confirmação", async () => {
    const { onSubmit } = setup();
    await userEvent.selectOptions(screen.getByLabelText(/Membro dono da chave/), "m_other");
    const group = screen.getByRole("radiogroup", { name: "Como a chave age" });
    expect(within(group).getByRole("radio", { name: /Age como agente/ })).toHaveAttribute("aria-checked", "true");
    expect(within(group).getByRole("radio", { name: /Age como eu/ })).toBeDisabled();

    await userEvent.selectOptions(screen.getByLabelText(/Membro dono da chave/), "m_me");
    await userEvent.click(screen.getByRole("radio", { name: /Age como eu/ }));
    expect(screen.getByRole("alert")).toHaveTextContent(/em seu nome/);
    await userEvent.type(screen.getByLabelText(/Nome da chave/), "Minha");
    const create = screen.getByRole("button", { name: /Criar chave/ });
    expect(create).toBeDisabled();
    await userEvent.click(screen.getByLabelText(/Entendo e assumo/));
    expect(create).toBeEnabled();
    await userEvent.click(create);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ teamMemberId: "m_me", actsAs: "person", confirmActsAsPerson: true }));
  });

  it("trocar de membro volta para 'age como agente'", async () => {
    const { onSubmit } = setup();
    await userEvent.selectOptions(screen.getByLabelText(/Membro dono da chave/), "m_me");
    await userEvent.click(screen.getByRole("radio", { name: /Age como eu/ }));
    await userEvent.selectOptions(screen.getByLabelText(/Membro dono da chave/), "m_other");
    await userEvent.type(screen.getByLabelText(/Nome da chave/), "Outra");
    await userEvent.click(screen.getByRole("button", { name: /Criar chave/ }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ teamMemberId: "m_other", actsAs: "agent", confirmActsAsPerson: false }));
  });

  it("não admin: só a própria chave (membro travado no próprio)", async () => {
    const { onSubmit } = setup("m_other", { canChooseMember: false });
    const select = screen.getByLabelText(/Membro dono da chave/);
    expect(select).toBeDisabled();
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Beto Atendente"]);
    await userEvent.type(screen.getByLabelText(/Nome da chave/), "Minha");
    await userEvent.click(screen.getByRole("button", { name: /Criar chave/ }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ teamMemberId: "m_other" }));
  });

  it("resumo limitado pelas permissões de quem cria (chave para outro membro)", () => {
    const creator = { ...DEFAULT_PERMISSIONS.admin, leads: "view_all" } as Permissions;
    setup("m_me", { creatorPermissions: creator });
    expect(within(summary()).getByText("Leads").nextSibling).toHaveTextContent("Ver Todos");
    expect(effectivePresetPermissions("member", MEMBERS[2], creator).leads).toBe("view_all");
  });
});
