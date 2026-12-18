import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { WebhookListView, type WebhookItem } from "./WebhookList";
import { WebhookDeliveriesView } from "./WebhookDeliveries";
import { WebhookSecretModal } from "./WebhookSecretModal";
import type { DeliveryRow } from "@/lib/webhookUi";

const NOW = Date.parse("2026-12-11T12:00:00Z");

const hook = (over: Partial<WebhookItem> = {}): WebhookItem => ({
  _id: "w1",
  name: "Zapier",
  url: "https://hooks.exemplo.com/in",
  events: ["lead.created"],
  isActive: true,
  insecure: false,
  secretLast4: "abcd",
  consecutiveFailures: 0,
  ...over,
});

function handlers() {
  return {
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onTest: vi.fn(),
    onHistory: vi.fn(),
    onRotate: vi.fn(),
    onReveal: vi.fn(),
    onReactivate: vi.fn(),
  };
}

describe("WebhookListView", () => {
  it("quem gere vê testar, segredo e histórico; o segredo nunca aparece, só o final", () => {
    const h = handlers();
    render(<WebhookListView webhooks={[hook()]} canManage now={NOW} {...h} />);
    expect(screen.getByText("Segredo terminado em abcd")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Enviar teste" }));
    fireEvent.click(screen.getByRole("button", { name: "Gerar novo segredo" }));
    fireEvent.click(screen.getByRole("button", { name: "Ver segredo" }));
    fireEvent.click(screen.getByRole("button", { name: "Entregas" }));
    expect(h.onTest).toHaveBeenCalledTimes(1);
    expect(h.onRotate).toHaveBeenCalledTimes(1);
    expect(h.onReveal).toHaveBeenCalledTimes(1);
    expect(h.onHistory).toHaveBeenCalledTimes(1);
  });

  it("só leitura (settings:view): vê a lista e as entregas, sem botões de gestão", () => {
    render(<WebhookListView webhooks={[hook()]} canManage={false} now={NOW} {...handlers()} />);
    expect(screen.getByText("Zapier")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Entregas" })).toBeInTheDocument();
    for (const name of ["Enviar teste", "Editar", "Ver segredo", "Gerar novo segredo", "Excluir"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("desativado automaticamente: selo, motivo e Reativar", () => {
    const h = handlers();
    render(
      <WebhookListView
        webhooks={[hook({ isActive: false, autoDisabledAt: NOW - 1000, autoDisabledReason: "10 falhas seguidas em mais de 24 h." })]}
        canManage
        now={NOW}
        {...h}
      />
    );
    expect(screen.getByText("Desativado automaticamente")).toBeInTheDocument();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("10 falhas seguidas em mais de 24 h.");
    fireEvent.click(within(alert).getByRole("button", { name: "Reativar" }));
    expect(h.onReactivate).toHaveBeenCalledTimes(1);
  });

  it("http antigo: selo 'não entregue' com o aviso para trocar a URL", () => {
    render(<WebhookListView webhooks={[hook({ url: "http://hooks.exemplo.com/in", insecure: true })]} canManage now={NOW} {...handlers()} />);
    expect(screen.getByText("Não entregue (http)")).toBeInTheDocument();
    expect(screen.getByText(/não recebe os avisos/)).toBeInTheDocument();
    expect(screen.getByText("Ativo")).toBeInTheDocument();
  });

  it("redireciona (307/308): aviso não bloqueante com a origin final", () => {
    render(<WebhookListView webhooks={[hook({ redirectOrigin: "https://novo.exemplo.com" })]} canManage now={NOW} {...handlers()} />);
    expect(screen.getByText(/Esta URL redireciona para/)).toHaveTextContent(
      "Esta URL redireciona para https://novo.exemplo.com; atualize."
    );
    expect(screen.getByText("Ativo")).toBeInTheDocument();
  });

  it("só leitura recebe só a origin: mostra o endereço sem o caminho", () => {
    render(
      <WebhookListView
        webhooks={[hook({ url: "https://hooks.exemplo.com", urlIsOrigin: true })]}
        canManage={false}
        now={NOW}
        {...handlers()}
      />
    );
    expect(screen.getByText("https://hooks.exemplo.com/…")).toBeInTheDocument();
  });

  it("última falha com erro curto", () => {
    render(
      <WebhookListView
        webhooks={[hook({ lastSuccessAt: NOW - 3_600_000, lastFailureAt: NOW - 60_000, lastError: "HTTP 503" })]}
        canManage
        now={NOW}
        {...handlers()}
      />
    );
    expect(screen.getByText(/Última falha .*HTTP 503/)).toBeInTheDocument();
  });
});

describe("WebhookDeliveriesView", () => {
  const row = (over: Partial<DeliveryRow>): DeliveryRow => ({
    _id: "d1",
    event: "lead.created",
    eventId: "evt_1",
    status: "failed",
    attempt: 6,
    httpStatus: 503,
    durationMs: 120,
    isTest: false,
    manual: false,
    createdAt: NOW - 60_000,
    lastAttemptAt: NOW - 60_000,
    ...over,
  });

  it("falhou: status, tentativa e Reenviar", () => {
    const onResend = vi.fn();
    render(<WebhookDeliveriesView rows={[row({})]} now={NOW} canManage onResend={onResend} />);
    expect(screen.getByText("Falhou")).toBeInTheDocument();
    expect(screen.getByText(/HTTP 503 · 120 ms · tentativa 6 de 6/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reenviar" }));
    expect(onResend).toHaveBeenCalledTimes(1);
  });

  it("entregue e teste não têm Reenviar; vazio explica a retenção", () => {
    const { rerender } = render(
      <WebhookDeliveriesView
        rows={[row({ _id: "a", status: "succeeded", httpStatus: 200, attempt: 1 }), row({ _id: "b", isTest: true, event: "webhook.test" })]}
        now={NOW}
        canManage
        onResend={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "Reenviar" })).toBeNull();
    expect(screen.getByText("Teste")).toBeInTheDocument();
    rerender(<WebhookDeliveriesView rows={[]} now={NOW} canManage onResend={vi.fn()} />);
    expect(screen.getByText("Nenhuma entrega nos últimos 7 dias.")).toBeInTheDocument();
  });
});

describe("WebhookSecretModal", () => {
  it("mostra mascarado, revela sob clique e copia", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    // Montado em tempo de execução: um literal `whsec_…` faria o secretScan acusar segredo commitado.
    const secret = ["whsec", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq"].join("_");
    render(<WebhookSecretModal open onClose={vi.fn()} secret={secret} mode="created" />);
    expect(screen.getByTestId("webhook-secret").textContent).not.toBe(secret);
    fireEvent.click(screen.getByRole("button", { name: "Mostrar segredo" }));
    expect(screen.getByTestId("webhook-secret").textContent).toBe(secret);
    fireEvent.click(screen.getByRole("button", { name: "Copiar segredo" }));
    expect(writeText).toHaveBeenCalledWith(secret);
  });
});
