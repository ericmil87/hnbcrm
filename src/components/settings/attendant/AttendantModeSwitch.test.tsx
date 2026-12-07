import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AttendantModeSwitch } from "./AttendantModeSwitch";

const locked = { reviewed: 3, acceptanceRate: 0.5, proactive: 0, autopilotUnlocked: false };

describe("AttendantModeSwitch", () => {
  it("desbloqueado: ativa Responder sozinha com onChange", () => {
    const onChange = vi.fn();
    render(<AttendantModeSwitch value="suggest" onChange={onChange} metrics={{ ...locked, autopilotUnlocked: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Ativar Responder sozinha" }));
    expect(onChange).toHaveBeenCalledWith("autopilot");
  });

  it("em Responder sozinha: volta para Sugerir respostas e mostra o aceite antecipado", () => {
    const onChange = vi.fn();
    render(<AttendantModeSwitch value="autopilot" onChange={onChange} metrics={locked} earlyAckAt={0} />);
    fireEvent.click(screen.getByRole("button", { name: "Voltar para Sugerir respostas" }));
    expect(onChange).toHaveBeenCalledWith("suggest");
    expect(screen.getByText(/antes da hora/)).toBeInTheDocument();
  });

  it("bloqueado: o aceite de risco exige o checkbox e chama onEarlyAutopilot", async () => {
    const onEarly = vi.fn().mockResolvedValue(true);
    render(<AttendantModeSwitch value="suggest" onChange={() => {}} metrics={locked} onEarlyAutopilot={onEarly} />);
    fireEvent.click(screen.getByRole("button", { name: "Já conheço: ativar agora" }));
    const confirm = screen.getByRole("button", { name: "Ativar Responder sozinha" });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(confirm);
    await waitFor(() => expect(onEarly).toHaveBeenCalledTimes(1));
  });

  it("disabled trava os botões", () => {
    render(<AttendantModeSwitch value="autopilot" onChange={() => {}} metrics={locked} disabled />);
    expect(screen.getByRole("button", { name: "Voltar para Sugerir respostas" })).toBeDisabled();
  });

  describe("seletor de 3 modos (allowClassify)", () => {
    it("mostra as 3 opções e marca a atual", () => {
      render(<AttendantModeSwitch value="suggest" onChange={() => {}} metrics={locked} allowClassify />);
      const group = screen.getByRole("radiogroup", { name: "Modo do atendente" });
      expect(group).toBeInTheDocument();
      expect(screen.getAllByRole("radio")).toHaveLength(3);
      expect(screen.getByRole("radio", { name: /Sugerir respostas/ })).toHaveAttribute("aria-checked", "true");
      expect(screen.getByRole("radio", { name: /Só classificar/ })).toHaveAttribute("aria-checked", "false");
      expect(screen.getByText(/Quem responde é a equipe\./)).toBeInTheDocument();
    });

    it("escolher Só classificar chama onChange('classify') sem aceite de risco", () => {
      const onChange = vi.fn();
      const onEarly = vi.fn();
      render(
        <AttendantModeSwitch value="suggest" onChange={onChange} metrics={locked} onEarlyAutopilot={onEarly} allowClassify />,
      );
      fireEvent.click(screen.getByRole("radio", { name: /Só classificar/ }));
      expect(onChange).toHaveBeenCalledWith("classify");
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
      expect(onEarly).not.toHaveBeenCalled();
    });

    it("em classify: a opção fica marcada e dá para voltar a Sugerir respostas", () => {
      const onChange = vi.fn();
      render(<AttendantModeSwitch value="classify" onChange={onChange} metrics={locked} allowClassify />);
      expect(screen.getByRole("radio", { name: /Só classificar/ })).toHaveAttribute("aria-checked", "true");
      expect(screen.getByRole("radio", { name: /Responder sozinha/ })).toHaveAttribute("aria-checked", "false");
      fireEvent.click(screen.getByRole("radio", { name: /Sugerir respostas/ }));
      expect(onChange).toHaveBeenCalledWith("suggest");
    });

    it("Responder sozinha continua pedindo o aceite quando bloqueada e libera direto quando desbloqueada", () => {
      const onChange = vi.fn();
      const { unmount } = render(
        <AttendantModeSwitch value="classify" onChange={onChange} metrics={locked} onEarlyAutopilot={vi.fn()} allowClassify />,
      );
      fireEvent.click(screen.getByRole("radio", { name: /Responder sozinha/ }));
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByRole("checkbox")).toBeInTheDocument();
      unmount();
      render(<AttendantModeSwitch value="classify" onChange={onChange} metrics={{ ...locked, autopilotUnlocked: true }} allowClassify />);
      fireEvent.click(screen.getByRole("radio", { name: /Responder sozinha/ }));
      expect(onChange).toHaveBeenCalledWith("autopilot");
    });

    it("sem permissão (disabled) trava as 3 opções", () => {
      render(<AttendantModeSwitch value="suggest" onChange={() => {}} metrics={locked} disabled allowClassify />);
      for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
    });

    it("sem allowClassify (onboarding) não aparece o seletor", () => {
      render(<AttendantModeSwitch value="suggest" onChange={() => {}} metrics={locked} />);
      expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    });
  });
});
