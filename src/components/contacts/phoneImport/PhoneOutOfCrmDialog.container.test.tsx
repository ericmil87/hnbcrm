import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PhonesPreview } from "@/lib/phoneIgnoreUi";
import type { TriageRow } from "@/lib/phoneContactsTriage";

const hoisted = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: hoisted.query }),
  useMutation: () => hoisted.mutation,
}));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

import { PhoneOutOfCrmDialog } from "./PhoneOutOfCrmDialog";

const row = (key: string, phones: string[]): TriageRow => ({ key, displayName: key, phones, emails: [], familyHint: false });
const rowsOf = (n: number): TriageRow[] => Array.from({ length: n }, (_, i) => row(`r${i}`, [`5581999${String(i).padStart(6, "0")}`]));

const preview = (over: Partial<PhonesPreview> = {}): PhonesPreview => ({
  allowed: true,
  channelLabel: "WhatsApp ····5729",
  total: 1,
  invalid: 0,
  alreadyIgnored: 0,
  withConversations: 1,
  conversationsToDelete: 1,
  messageCount: 10,
  openDeals: 0,
  ...over,
});

const numbers = [{ value: "n1", label: "WhatsApp ····5729" }];
const ACK = "Entendi que não dá para desfazer";

function ui(rows: TriageRow[], over: { onApplied?: (k: string[]) => void; onClose?: () => void; channelId?: string; numbers?: typeof numbers } = {}) {
  return (
    <PhoneOutOfCrmDialog
      organizationId={"org1" as never}
      open
      rows={rows}
      numbers={over.numbers ?? numbers}
      channelId={over.channelId ?? "n1"}
      onChannelChange={() => {}}
      onClose={over.onClose ?? (() => {})}
      onApplied={over.onApplied ?? (() => {})}
    />
  );
}

beforeEach(() => {
  hoisted.query.mockReset();
  hoisted.mutation.mockReset();
  Object.values(toastMock).forEach((f) => f.mockReset());
});

describe("PhoneOutOfCrmDialog (container)", () => {
  it("prévia em pedaços de 25 somada; sem aceite o botão fica travado", async () => {
    hoisted.query.mockImplementation((_fn: unknown, args: { phones: string[] }) =>
      Promise.resolve(preview({ total: args.phones.length, conversationsToDelete: 0, withConversations: 0, messageCount: 0 })),
    );
    render(ui(rowsOf(120)));
    expect(await screen.findByText("120 telefones saem do CRM em WhatsApp ····5729.")).toBeInTheDocument();
    expect(hoisted.query).toHaveBeenCalledTimes(5);
    expect(hoisted.query.mock.calls.map((c) => c[1].phones.length).sort()).toEqual([20, 25, 25, 25, 25]);
    expect(screen.getByRole("dialog", { name: "Tirar 120 contatos do CRM?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tirar 120 do CRM" })).toBeDisabled();
  });

  it("confirma em pedaços de 25 com ack e mostra o resumo; avisa as linhas tiradas", async () => {
    hoisted.query.mockImplementation((_fn: unknown, args: { phones: string[] }) => Promise.resolve(preview({ total: args.phones.length })));
    hoisted.mutation.mockImplementation((args: { phones: string[]; ack: boolean }) =>
      Promise.resolve(
        args.phones.map((_, i) =>
          args.phones.length === 20 && i === 0
            ? { phoneLast4: "••• 0100", status: "refused", refusal: "Você não pode tirar contatos do CRM neste número." }
            : { phoneLast4: "••• 0000", status: "ignored" },
        ),
      ),
    );
    const onApplied = vi.fn();
    render(ui(rowsOf(70), { onApplied }));
    await screen.findByText("70 telefones saem do CRM em WhatsApp ····5729.");
    await userEvent.click(screen.getByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar 70 do CRM" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Resultado" })).toBeInTheDocument());
    expect(hoisted.mutation).toHaveBeenCalledTimes(3);
    expect(hoisted.mutation.mock.calls.map((c) => [c[0].phones.length, c[0].ack])).toEqual([[25, true], [25, true], [20, true]]);
    expect(screen.getByText("69 telefones tirados do CRM.")).toBeInTheDocument();
    expect(screen.getByText("1 recusado: Você não pode tirar contatos do CRM neste número.")).toBeInTheDocument();
    expect(onApplied).toHaveBeenCalledTimes(1);
    const keys = onApplied.mock.calls[0][0] as string[];
    expect(keys).toHaveLength(69);
    expect(keys).not.toContain("r50");
  });

  it("falha no meio: para, avisa e conta quem ficou sem processar", async () => {
    hoisted.query.mockImplementation((_fn: unknown, args: { phones: string[] }) => Promise.resolve(preview({ total: args.phones.length })));
    hoisted.mutation
      .mockResolvedValueOnce(Array.from({ length: 25 }, () => ({ phoneLast4: "••• 1", status: "already" })))
      .mockRejectedValueOnce(new Error("boom"));
    render(ui(rowsOf(70)));
    await screen.findByText("70 telefones saem do CRM em WhatsApp ····5729.");
    await userEvent.click(screen.getByLabelText(ACK));
    await userEvent.click(screen.getByRole("button", { name: "Tirar 70 do CRM" }));
    await screen.findByRole("dialog", { name: "Resultado" });
    expect(toastMock.error).toHaveBeenCalled();
    expect(screen.getByText("25 já estavam fora do CRM.")).toBeInTheDocument();
    expect(screen.getByText("45 telefones não foram processados. Tente de novo.")).toBeInTheDocument();
    expect(screen.getByText("Terminou com avisos")).toBeInTheDocument();
  });

  it("recusa na prévia: só o motivo, sem botão de confirmar", async () => {
    hoisted.query.mockResolvedValue(preview({ allowed: false, refusal: "Você não pode tirar contatos do CRM neste número." }));
    render(ui(rowsOf(2)));
    expect(await screen.findByText("Você não pode tirar contatos do CRM neste número.")).toBeInTheDocument();
    expect(screen.queryByLabelText(ACK)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entendi" })).toBeInTheDocument();
  });

  it("com vários números, nada é lido até escolher o WhatsApp", () => {
    render(ui(rowsOf(2), { channelId: "", numbers: [...numbers, { value: "n2", label: "Comercial" }] }));
    expect(screen.getByText("Escolha o número para ver o que será apagado.")).toBeInTheDocument();
    expect(hoisted.query).not.toHaveBeenCalled();
  });
});
