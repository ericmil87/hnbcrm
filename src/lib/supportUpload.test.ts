import { afterEach, describe, expect, it, vi } from "vitest";
import { postToStorage } from "./supportUpload";

class FakeXhr {
  static last: FakeXhr;
  status = 200;
  responseText = JSON.stringify({ storageId: "st1" });
  headers: Record<string, string> = {};
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  method = "";
  url = "";
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send() {}
}

afterEach(() => vi.unstubAllGlobals());

describe("postToStorage", () => {
  it("devolve o storageId e reporta o progresso", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const onProgress = vi.fn();
    const p = postToStorage("https://up/x", new Blob(["a"], { type: "image/png" }), onProgress);
    FakeXhr.last.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
    FakeXhr.last.onload?.();
    await expect(p).resolves.toBe("st1");
    expect(onProgress).toHaveBeenCalledWith(0.5);
    expect(FakeXhr.last.method).toBe("POST");
    expect(FakeXhr.last.headers["Content-Type"]).toBe("image/png");
  });
  it("falha com status de erro ou resposta sem storageId", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const a = postToStorage("u", new Blob(["a"]));
    FakeXhr.last.status = 500;
    FakeXhr.last.onload?.();
    await expect(a).rejects.toThrow("Não foi possível enviar o arquivo.");
    const b = postToStorage("u", new Blob(["a"]));
    FakeXhr.last.responseText = "{}";
    FakeXhr.last.onload?.();
    await expect(b).rejects.toThrow("Não foi possível enviar o arquivo.");
  });
});
