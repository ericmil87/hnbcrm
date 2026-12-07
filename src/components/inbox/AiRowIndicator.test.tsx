import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { AiRowIndicator } from "./ConversationListItem";

describe("AiRowIndicator", () => {
  it("Só classificar: 'IA só classificando', sem o risco de desligada", () => {
    render(<AiRowIndicator mode="classify" />);
    expect(screen.getByRole("img", { name: "IA só classificando" })).toBeInTheDocument();
    expect(screen.queryByTestId("ai-off-slash")).not.toBeInTheDocument();
  });

  it("os outros modos mantêm o rótulo", () => {
    const { rerender } = render(<AiRowIndicator mode="auto" />);
    expect(screen.getByRole("img", { name: "IA respondendo" })).toBeInTheDocument();
    rerender(<AiRowIndicator mode="off" />);
    expect(screen.getByRole("img", { name: "IA desligada" })).toBeInTheDocument();
    expect(screen.getByTestId("ai-off-slash")).toBeInTheDocument();
  });
});
