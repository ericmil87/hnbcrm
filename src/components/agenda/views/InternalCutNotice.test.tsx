import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { InternalCutNotice } from "./InternalCutNotice";
import { readInternalMeta, toInternalItems } from "@/lib/agendaGrid";

describe("InternalCutNotice", () => {
  it("avisa em PT-BR que há mais compromissos do que cabem", () => {
    render(<InternalCutNotice />);
    expect(screen.getByRole("status")).toHaveTextContent("Há mais compromissos neste período do que cabem na tela. Reduza o período para ver todos.");
  });
});

describe("InternalCutNotice na visão Dia", () => {
  it("não pede para reduzir o período", () => {
    render(<InternalCutNotice rangeView={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("Nem todos os compromissos deste dia aparecem.");
    expect(screen.getByRole("status")).not.toHaveTextContent("Reduza o período");
  });
});

describe("readInternalMeta", () => {
  it("carregando continua indefinido; indicador ligado e itens passam adiante", () => {
    expect(readInternalMeta(undefined)).toBeUndefined();
    const m = readInternalMeta({ items: [{ _id: "e1", startTime: 1, title: "x" }], truncated: true });
    expect(m?.truncated).toBe(true);
    expect(toInternalItems(m?.items)).toHaveLength(1);
  });
  it("sem indicador ou fora do formato: não cortado, sem itens", () => {
    expect(readInternalMeta({ items: [] })).toEqual({ items: [], truncated: false });
    expect(readInternalMeta(null)).toEqual({ items: [], truncated: false });
  });
});
