import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CatalogImagesField } from "./CatalogImagesField";
import type { Id } from "../../../convex/_generated/dataModel";

vi.mock("convex/react", () => ({ useMutation: () => async () => null }));

function Field() {
  const [value, setValue] = useState("https://fotos.test/morta.jpg\nhttps://fotos.test/boa.jpg");
  return (
    <CatalogImagesField
      organizationId={"org1" as Id<"organizations">}
      value={value}
      onChange={setValue}
      onUploaded={() => {}}
      onBusyChange={() => {}}
    />
  );
}

describe("CatalogImagesField: foto que não carrega", () => {
  it("troca a miniatura quebrada pelo aviso, e a lixeira tira da lista", async () => {
    render(<Field />);
    fireEvent.error(screen.getByRole("img", { name: "Foto 1" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Foto não encontrada. Envie de novo.");
    expect(screen.queryByRole("img", { name: "Foto 1" })).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Foto 2" })).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "Mover a foto 1 para depois" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Usar a foto 2 como principal" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Remover a foto 1" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Foto 1" })).toHaveAttribute("src", "https://fotos.test/boa.jpg");
  });

  it("quebrada fora do primeiro lugar só oferece a lixeira", () => {
    render(<Field />);
    fireEvent.error(screen.getByRole("img", { name: "Foto 2" }));

    expect(screen.queryByRole("button", { name: "Usar a foto 2 como principal" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mover a foto 2 para antes" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remover a foto 2" })).toBeInTheDocument();
  });
});
