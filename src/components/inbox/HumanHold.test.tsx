import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import type { Id } from "../../../convex/_generated/dataModel";
import { useExpiryRerender } from "@/hooks/useExpiryRerender";
import { autoReturnAtOf } from "@/lib/assumeIdleUi";
import { humanHoldOf, type HumanHoldFields } from "@/lib/humanHoldUi";
import { AiControlMenu } from "./AiControlMenu";
import { HumanHoldBar } from "./HumanHoldBar";

vi.mock("convex/react", () => ({ useQuery: () => undefined }));

const info = { source: "human_reply" as const, via: "device" as const, at: 0 };
const live = () => humanHoldOf({ aiPausedUntil: Date.now() + 60_000, aiPauseInfo: info }, Date.now())!;

describe("HumanHoldBar", () => {
  it("sem espera não desenha nada", () => {
    const { container } = render(<HumanHoldBar hold={null} canReply resuming={false} onResume={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("com inbox:reply, 'Voltar agora' chama a ação", async () => {
    const onResume = vi.fn();
    render(<HumanHoldBar hold={live()} canReply resuming={false} onResume={onResume} />);
    expect(screen.getByText(/porque alguém respondeu pelo celular/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Voltar agora" }));
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("sem inbox:reply ou sem poder retomar, só informa", () => {
    const { rerender } = render(<HumanHoldBar hold={live()} canReply={false} resuming={false} onResume={vi.fn()} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(<HumanHoldBar hold={{ ...live(), canResume: false }} canReply resuming={false} onResume={vi.fn()} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("volta agendada para a IA", () => {
  const bar = (at: number, over: Partial<ComponentProps<typeof HumanHoldBar>> = {}) => (
    <HumanHoldBar hold={null} canReply resuming={false} onResume={vi.fn()} autoReturnAt={at} {...over} />
  );

  it("uma linha truncada, sem botão novo", () => {
    render(bar(Date.now() + 60_000));
    const line = screen.getByText(/^Volta para a IA .* se ninguém responder$/);
    expect(line).toHaveClass("min-w-0", "truncate");
    expect(line).toHaveAttribute("title", line.textContent);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("com espera viva fica só a linha da espera", () => {
    render(bar(Date.now() + 60_000, { hold: live() }));
    expect(screen.getByText(/porque alguém respondeu pelo celular/)).toBeInTheDocument();
    expect(screen.queryByText(/Volta para a IA/)).not.toBeInTheDocument();
  });

  it("some sozinha quando o horário passa", () => {
    vi.useFakeTimers();
    try {
      const at = Date.now() + 60_000;
      function Probe() {
        const autoReturnAt = autoReturnAtOf({ aiAutoReturnAt: at }, Date.now());
        useExpiryRerender(autoReturnAt);
        return <HumanHoldBar hold={null} canReply resuming={false} onResume={vi.fn()} autoReturnAt={autoReturnAt} />;
      }
      render(<Probe />);
      expect(screen.getByText(/Volta para a IA/)).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(60_001));
      expect(screen.queryByText(/Volta para a IA/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AiControlMenu", () => {
  const menu = (conversation: HumanHoldFields, over: Partial<ComponentProps<typeof AiControlMenu>> = {}) => (
    <AiControlMenu
      conversationId={"c1" as Id<"conversations">}
      aiPausedUntil={conversation.aiPausedUntil ?? undefined}
      aiMode="auto"
      hasPendingDraft={false}
      aiState={null}
      canReply
      canEditContact={false}
      controls={{} as ComponentProps<typeof AiControlMenu>["controls"]}
      hold={humanHoldOf(conversation, Date.now())}
      onResumeNow={vi.fn()}
      {...over}
    />
  );

  it("pausa sem aiPauseInfo: botão e menu como antes", async () => {
    render(menu({ aiPausedUntil: Number.MAX_SAFE_INTEGER }));
    await userEvent.click(screen.getByRole("button", { name: "IA pausada. Abrir controles da IA" }));
    expect(screen.getByText("IA pausada nesta conversa")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Voltar agora" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Volta para a IA/)).not.toBeInTheDocument();
  });

  it("com volta agendada: botão igual e a frase no menu", async () => {
    render(menu({ aiPausedUntil: Number.MAX_SAFE_INTEGER }, { autoReturnAt: Date.now() + 60_000 }));
    await userEvent.click(screen.getByRole("button", { name: "IA pausada. Abrir controles da IA" }));
    expect(screen.getByText("IA pausada nesta conversa")).toBeInTheDocument();
    expect(screen.getByText(/^Volta para a IA .* se ninguém responder$/)).toBeInTheDocument();
  });

  it("com espera: forma curta no botão, frase completa e 'Voltar agora' no menu", async () => {
    const onResumeNow = vi.fn();
    render(menu({ aiPausedUntil: Number.MAX_SAFE_INTEGER, aiPauseInfo: info }, { onResumeNow }));
    await userEvent.click(screen.getByRole("button", { name: "IA pausada · até devolver. Abrir controles da IA" }));
    expect(screen.getByText("IA pausada até alguém devolver")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Voltar agora" }));
    expect(onResumeNow).toHaveBeenCalledOnce();
  });

  it("sem inbox:reply o menu não oferece 'Voltar agora'", async () => {
    render(menu({ aiPausedUntil: Number.MAX_SAFE_INTEGER, aiPauseInfo: info }, { canReply: false }));
    await userEvent.click(screen.getByRole("button", { name: /Abrir controles da IA/ }));
    expect(screen.queryByRole("button", { name: "Voltar agora" })).not.toBeInTheDocument();
  });
});

describe("useExpiryRerender", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const end = () => Date.now() + 60_000;
  function Probe({ until }: { until: number }) {
    useExpiryRerender(until);
    return <p>{Date.now() < until ? "viva" : "vencida"}</p>;
  }

  it("re-renderiza no vencimento e limpa o timer ao desmontar", () => {
    const { unmount } = render(<Probe until={end()} />);
    expect(screen.getByText("viva")).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(60_001));
    expect(screen.getByText("vencida")).toBeInTheDocument();
    unmount();
    const other = render(<Probe until={end()} />);
    other.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sem prazo não arma timer", () => {
    render(<Probe until={Number.MAX_SAFE_INTEGER} />);
    expect(vi.getTimerCount()).toBe(0);
  });
});
