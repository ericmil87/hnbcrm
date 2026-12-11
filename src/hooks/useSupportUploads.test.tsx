import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useSupportUploads, type UploadFn } from "./useSupportUploads";

const png = (name = "a.png", size = 10) => new File([new Uint8Array(size)], name, { type: "image/png" });

describe("useSupportUploads", () => {
  it("sobe, mostra progresso e entrega os fileIds", async () => {
    let finish!: (v: { fileId: string; name: string; mimeType: string; size: number }) => void;
    let report!: (n: number) => void;
    const upload: UploadFn = (_f, onProgress) => {
      report = onProgress;
      return new Promise((r) => (finish = r));
    };
    const { result } = renderHook(() => useSupportUploads(upload));
    act(() => result.current.add([png()]));
    expect(result.current.busy).toBe(true);
    act(() => report(0.4));
    expect(result.current.items[0].progress).toBe(0.4);
    await act(async () => finish({ fileId: "f1", name: "a.png", mimeType: "image/png", size: 10 }));
    expect(result.current.busy).toBe(false);
    expect(result.current.fileIds).toEqual(["f1"]);
  });

  it("recusa tipo inválido sem chamar o upload", () => {
    const upload = vi.fn();
    const onRejected = vi.fn();
    const { result } = renderHook(() => useSupportUploads(upload, onRejected));
    act(() => result.current.add([new File(["x"], "a.zip", { type: "application/zip" })]));
    expect(upload).not.toHaveBeenCalled();
    expect(onRejected).toHaveBeenCalledWith(expect.stringContaining("Envie imagem, PDF ou texto"));
    expect(result.current.items).toHaveLength(0);
  });

  it("aceita no máximo 5 e avisa no sexto", () => {
    const upload: UploadFn = () => new Promise(() => {});
    const onRejected = vi.fn();
    const { result } = renderHook(() => useSupportUploads(upload, onRejected));
    act(() => result.current.add(Array.from({ length: 6 }, (_, i) => png(`${i}.png`))));
    expect(result.current.items).toHaveLength(5);
    expect(onRejected).toHaveBeenCalledWith(expect.stringContaining("no máximo 5"));
  });

  it("marca erro do envio e permite remover", async () => {
    const upload: UploadFn = () => Promise.reject(new Error("Falhou aqui."));
    const { result } = renderHook(() => useSupportUploads(upload));
    act(() => result.current.add([png()]));
    await waitFor(() => expect(result.current.hasError).toBe(true));
    expect(result.current.items[0].error).toBe("Falhou aqui.");
    expect(result.current.fileIds).toEqual([]);
    act(() => result.current.remove(result.current.items[0].key));
    expect(result.current.items).toHaveLength(0);
  });

  it("remover durante o envio descarta o resultado", async () => {
    let finish!: (v: { fileId: string; name: string; mimeType: string; size: number }) => void;
    const upload: UploadFn = () => new Promise((r) => (finish = r));
    const { result } = renderHook(() => useSupportUploads(upload));
    act(() => result.current.add([png()]));
    act(() => result.current.remove(result.current.items[0].key));
    await act(async () => finish({ fileId: "f1", name: "a.png", mimeType: "image/png", size: 10 }));
    expect(result.current.items).toEqual([]);
    expect(result.current.fileIds).toEqual([]);
  });
});
