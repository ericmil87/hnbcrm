import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Modal } from "./Modal";
import { SlideOver } from "./SlideOver";

/** Fila de Pendências (aberta primeiro) com um cartão que abre o detalhe POR CIMA (irmão depois dela, como em `AgendaPageView`). */
function Stack({ onCloseDetail = () => undefined }: { onCloseDetail?: () => void }) {
  const [detail, setDetail] = useState(false);
  return (
    <>
      <SlideOver open onClose={() => undefined} title="Pendências">
        <button type="button" onClick={() => setDetail(true)}>Cartão da fila</button>
        <button type="button">Aprovar</button>
      </SlideOver>
      <SlideOver
        open={detail}
        onClose={() => {
          onCloseDetail();
          setDetail(false);
        }}
        title="Detalhe"
      >
        <button type="button">Confirmar</button>
      </SlideOver>
    </>
  );
}

const panel = (name: string) => screen.getByRole("dialog", { name, hidden: true });

describe("SlideOver empilhado (detalhe por cima da fila de Pendências)", () => {
  it("a camada de baixo fica inerte, o foco entra no detalhe e Tab não alcança a fila escondida", async () => {
    render(<Stack />);
    expect(panel("Pendências").parentElement).not.toHaveAttribute("inert");
    await userEvent.click(screen.getByRole("button", { name: "Cartão da fila" }));
    expect(panel("Pendências").parentElement).toHaveAttribute("inert");
    expect(panel("Detalhe").parentElement).not.toHaveAttribute("inert");
    expect(panel("Detalhe").contains(document.activeElement)).toBe(true);
  });

  it("Esc fecha só o detalhe; a fila volta a ser interativa e o foco volta ao cartão que abriu", async () => {
    const onCloseDetail = vi.fn();
    render(<Stack onCloseDetail={onCloseDetail} />);
    const card = screen.getByRole("button", { name: "Cartão da fila" });
    await userEvent.click(card);
    await userEvent.keyboard("{Escape}");
    expect(onCloseDetail).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Detalhe" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Pendências" }).parentElement).not.toHaveAttribute("inert");
    expect(document.activeElement).toBe(card);
  });

  it("os dois diálogos na ordem do DOM: o detalhe vem depois da fila", async () => {
    render(<Stack />);
    await userEvent.click(screen.getByRole("button", { name: "Cartão da fila" }));
    const dialogs = screen.getAllByRole("dialog", { hidden: true }).map((d) => d.getAttribute("aria-label"));
    expect(dialogs).toEqual(["Pendências", "Detalhe"]);
  });
});

/** Camada mista: um `Modal` REAL (Cancelar horário, folha de marcar) aberto por cima de um `SlideOver` (o detalhe). */
function Mixed({ onCloseModal = () => undefined }: { onCloseModal?: () => void }) {
  const [modal, setModal] = useState(false);
  return (
    <>
      <SlideOver open onClose={() => undefined} title="Detalhe">
        <button type="button" onClick={() => setModal(true)}>Cancelar horário</button>
      </SlideOver>
      <Modal
        open={modal}
        onClose={() => {
          onCloseModal();
          setModal(false);
        }}
        title="Cancelar este horário?"
      >
        <button type="button" onClick={() => setModal(false)}>Manter horário</button>
      </Modal>
    </>
  );
}

describe("Modal por cima de um SlideOver (camada mista)", () => {
  it("o SlideOver fica inerte e o Modal segue interativo, com o foco dentro dele", async () => {
    render(<Mixed />);
    expect(panel("Detalhe").parentElement).not.toHaveAttribute("inert");
    await userEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    const modal = screen.getByRole("dialog", { name: "Cancelar este horário?" });
    expect(panel("Detalhe").parentElement).toHaveAttribute("inert");
    expect(modal).not.toHaveAttribute("inert");
    expect(modal.closest("[inert]")).toBeNull();
    expect(modal.contains(document.activeElement)).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Manter horário" }));
    expect(screen.queryByRole("dialog", { name: "Cancelar este horário?" })).toBeNull();
    // Fechou o Modal: o detalhe volta a ser interativo.
    expect(panel("Detalhe").parentElement).not.toHaveAttribute("inert");
  });

  it("Esc fecha só o Modal (o detalhe fica aberto)", async () => {
    const onCloseModal = vi.fn();
    render(<Mixed onCloseModal={onCloseModal} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancelar horário" }));
    await userEvent.keyboard("{Escape}");
    expect(onCloseModal).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Cancelar este horário?" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Detalhe" })).toBeInTheDocument();
  });
});
