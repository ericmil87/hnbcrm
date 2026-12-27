import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AGENDA_ONLY_PERMISSIONS, DEFAULT_PERMISSIONS } from "../../../convex/lib/permissions";
import { PermissionsEditor } from "./PermissionsEditor";

describe("PermissionsEditor", () => {
  it("textos com acento: Permissões e Nível de acesso", () => {
    render(<PermissionsEditor value={DEFAULT_PERMISSIONS.admin} onChange={() => {}} role="admin" />);
    expect(screen.getByText("Permissões")).toBeInTheDocument();
    expect(screen.getByText("Nível de acesso")).toBeInTheDocument();
    expect(screen.queryByText(/Permissoes|Nivel de/)).toBeNull();
    expect(screen.getByText("Agenda")).toBeInTheDocument();
  });

  it("Catálogo só aparece com o módulo ligado", () => {
    const { rerender } = render(<PermissionsEditor value={DEFAULT_PERMISSIONS.admin} onChange={() => {}} role="admin" />);
    expect(screen.queryByText("Catálogo")).toBeNull();
    rerender(<PermissionsEditor value={DEFAULT_PERMISSIONS.admin} onChange={() => {}} role="admin" catalogEnabled />);
    expect(screen.getByText("Catálogo")).toBeInTheDocument();
  });

  it("atalho Só agenda: só para Atendente e quando dá para editar", () => {
    const onChange = vi.fn();
    const { rerender } = render(<PermissionsEditor value={DEFAULT_PERMISSIONS.agent} onChange={onChange} role="agent" />);
    fireEvent.click(screen.getByRole("button", { name: "Só agenda" }));
    expect(onChange).toHaveBeenCalledWith(AGENDA_ONLY_PERMISSIONS);
    rerender(<PermissionsEditor value={DEFAULT_PERMISSIONS.manager} onChange={onChange} role="manager" />);
    expect(screen.queryByRole("button", { name: "Só agenda" })).toBeNull();
    rerender(<PermissionsEditor value={DEFAULT_PERMISSIONS.agent} onChange={onChange} role="agent" disabled />);
    expect(screen.queryByRole("button", { name: "Só agenda" })).toBeNull();
  });
});
