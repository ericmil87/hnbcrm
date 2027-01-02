import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";

const { transcribeVoice, saved, auth } = vi.hoisted(() => ({
  auth: { token: "token" as string | null },
  transcribeVoice: vi.fn(),
  // `none` is one array: a new one on every render would loop the panel's query cache.
  saved: { messages: [] as Record<string, unknown>[], none: [] as never[] },
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: async () => [] }),
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    if (args === "skip") return undefined;
    if (name === "auth:loggedInUser") return { _id: "user1" };
    if (name === "copilot:getThreadMessages") return saved.messages;
    if (name === "copilot:listPendingActions" || name === "copilotProposalOutcomes:threadProposals") return saved.none;
    return undefined;
  },
  useMutation: () => vi.fn(),
  useAction: () => transcribeVoice,
}));
vi.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => auth.token }));

import { CopilotPanel } from "./CopilotPanel";

const ui = (open = true) => (
  <MemoryRouter>
    <CopilotPanel organizationId={"org1" as Id<"organizations">} open={open} onClose={() => {}} />
  </MemoryRouter>
);

class FakeRecorder {
  static isTypeSupported = (type: string) => type === "audio/mp4";
  static last: FakeRecorder | null = null;
  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(_stream: unknown, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? "audio/mp4";
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array(64)], { type: this.mimeType }) });
    void this.onstop?.();
  }
}

const trackStop = vi.fn();
const getUserMedia = vi.fn();
/** Bodies of the stream requests, and what the next one answers. */
let sent: Record<string, unknown>[] = [];
let uploads = 0;
let uploadRequests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
/** A refusal of the next upload; `null` takes it. */
let uploadRefusal: (() => Response) | null = null;
let answer: () => Response;

const sse = (...events: object[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200 });
const refusal = (code: string, error = "texto do servidor") =>
  new Response(JSON.stringify({ error, code }), { status: 400 });

const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  localStorage.clear();
  sent = [];
  uploads = 0;
  uploadRequests = [];
  uploadRefusal = null;
  auth.token = "token";
  saved.messages = [];
  answer = () => sse({ type: "done" });
  transcribeVoice.mockReset().mockResolvedValue({ status: "done", text: "ligar para a Marta" });
  trackStop.mockReset();
  getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop: trackStop }] });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  URL.createObjectURL = () => "blob:fake";
  URL.revokeObjectURL = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: unknown; headers: Record<string, string> }) => {
      if (url.includes("/api/copilot/attachment?")) {
        uploadRequests.push({ url, headers: init.headers, body: init.body });
        if (uploadRefusal) return uploadRefusal();
        uploads++;
        return new Response(JSON.stringify({ storageId: `st${uploads}` }));
      }
      sent.push(JSON.parse(init.body as string));
      return answer();
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});

const button = (name: string) => screen.getByRole("button", { name });
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const status = () => screen.getByTestId("composer-status");
const png = (name = "nota.png", type = "image/png") => new File(["abc"], name, { type });
const pick = (...files: File[]) => fireEvent.change(screen.getByTestId("image-input"), { target: { files } });
const record = async () => {
  await act(async () => fireEvent.click(button("Gravar áudio")));
};
const finish = async () => {
  await act(async () => fireEvent.click(button("Concluir gravação")));
};

describe("Copiloto: voz", () => {
  it("a transcrição é acrescentada na caixa e não é enviada", async () => {
    render(ui());
    fireEvent.change(box(), { target: { value: "Hoje:" } });
    await record();
    expect(screen.getByRole("timer")).toHaveTextContent("Gravando… 0:00");
    expect(status()).toHaveTextContent("Gravando");
    expect(button("Enviar mensagem")).toBeDisabled();
    await finish();
    await waitFor(() => expect(box().value).toBe("Hoje: ligar para a Marta"));
    expect(status()).toHaveTextContent("Transcrição pronta. Revise e envie.");
    expect(transcribeVoice).toHaveBeenCalledWith({ organizationId: "org1", storageId: "st1" });
    expect(trackStop).toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(uploadRequests[0].url).toContain("/api/copilot/attachment?organizationId=org1&kind=audio");
    expect(uploadRequests[0].headers).toEqual({ "Content-Type": "audio/mp4", Authorization: "Bearer token" });
    // The announcement ends when the person touches the text.
    fireEvent.change(box(), { target: { value: "outra coisa" } });
    expect(status().textContent).toBe("");
  });

  it("cancelar solta o microfone e não sobe nada", async () => {
    render(ui());
    await record();
    fireEvent.click(button("Cancelar gravação"));
    expect(trackStop).toHaveBeenCalled();
    expect(uploads).toBe(0);
    expect(button("Gravar áudio")).toBeEnabled();
  });

  it.each(["fechar o painel", "desmontar"])("%s solta o microfone", async (how) => {
    const view = render(ui());
    await record();
    if (how === "desmontar") view.unmount();
    else view.rerender(ui(false));
    expect(trackStop).toHaveBeenCalled();
    expect(FakeRecorder.last?.state).toBe("inactive");
    expect(uploads).toBe(0);
  });

  it("fechar com o pedido de permissão aberto não deixa o microfone ligado", async () => {
    let grant: (stream: unknown) => void = () => {};
    getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)));
    const view = render(ui());
    await record();
    view.rerender(ui(false));
    await act(async () => grant({ getTracks: () => [{ stop: trackStop }] }));
    expect(trackStop).toHaveBeenCalled();
    view.rerender(ui());
    expect(screen.queryByRole("timer")).toBeNull();
    expect(button("Gravar áudio")).toBeEnabled();
  });

  it("aos 5 minutos para sozinho e transcreve", async () => {
    vi.useFakeTimers();
    try {
      render(ui());
      await record();
      await act(async () => void vi.advanceTimersByTime(299_000));
      expect(screen.getByRole("timer")).toHaveTextContent("4:59");
      await act(async () => void vi.advanceTimersByTimeAsync(1_000));
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(box().value).toBe("ligar para a Marta"));
    expect(trackStop).toHaveBeenCalled();
  });

  it("permissão negada explica como liberar", async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error("no"), { name: "NotAllowedError" }));
    render(ui());
    await record();
    expect(screen.getByTestId("composer-problem")).toHaveTextContent("Libere o microfone para este site");
    fireEvent.click(button("Fechar aviso"));
    expect(screen.queryByTestId("composer-problem")).toBeNull();
  });

  it.each([
    ["empty", "Não ouvimos nenhuma fala", false],
    ["too_large", "grande demais", false],
    ["bad_type", "formato deste áudio", false],
    ["not_found", "expirou antes de ser transcrito. Grave de novo", false],
    ["unavailable", "transcrição está indisponível", true],
    ["rate_limited", "limite de uso", true],
    ["failed", "Não foi possível transcrever", true],
  ])("%s: mostra o próximo passo", async (code, text, retry) => {
    transcribeVoice.mockResolvedValue({ status: code });
    render(ui());
    await record();
    await finish();
    expect(await screen.findByTestId("composer-problem")).toHaveTextContent(text);
    expect(status()).toHaveTextContent(text);
    expect(screen.queryByRole("button", { name: "Tentar de novo" }) !== null).toBe(retry);
    fireEvent.click(button("Descartar gravação"));
    expect(screen.queryByTestId("composer-problem")).toBeNull();
    expect(button("Gravar áudio")).toBeEnabled();
  });

  it.each([
    [413, "attachment_too_large", "grande demais", false],
    [415, "attachment_bad_type", "formato deste áudio", false],
    [429, "attachment_rate_limited", "limite de uso", true],
    [401, undefined, "Sessão expirada", true],
    [403, undefined, "Não foi possível transcrever", true],
    [500, "attachment_failed", "Não foi possível transcrever", true],
  ])("upload recusado (%s %s)", async (statusCode, code, text, retry) => {
    uploadRefusal = () => new Response(JSON.stringify({ error: "O Copiloto está desligado.", code }), { status: statusCode });
    render(ui());
    await record();
    await finish();
    expect(await screen.findByTestId("composer-problem")).toHaveTextContent(text);
    expect(screen.getByTestId("composer-problem")).not.toHaveTextContent("O Copiloto está desligado.");
    expect(screen.queryByRole("button", { name: "Tentar de novo" }) !== null).toBe(retry);
    expect(transcribeVoice).not.toHaveBeenCalled();
  });

  it("IA desligada no upload da voz: link para os recursos da IA, sem tentar de novo", async () => {
    uploadRefusal = () => new Response(JSON.stringify({ error: "x", code: "ai_disabled" }), { status: 403 });
    render(ui());
    await record();
    await finish();
    expect(await screen.findByRole("link", { name: "Abrir configurações" })).toHaveAttribute(
      "href",
      "/app/configuracoes?secao=ai-features"
    );
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  it("falhou: a gravação fica para tentar de novo", async () => {
    transcribeVoice.mockRejectedValueOnce(new Error("offline"));
    render(ui());
    await record();
    await finish();
    await screen.findByTestId("composer-problem");
    expect(button("Gravar áudio")).toBeDisabled();
    await act(async () => fireEvent.click(button("Tentar de novo")));
    await waitFor(() => expect(box().value).toBe("ligar para a Marta"));
    expect(uploads).toBe(2);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("descartar durante a transcrição ignora a resposta que chega depois", async () => {
    let done: (v: unknown) => void = () => {};
    transcribeVoice.mockReturnValue(new Promise((resolve) => (done = resolve)));
    render(ui());
    await record();
    await finish();
    await waitFor(() => expect(transcribeVoice).toHaveBeenCalled());
    expect(status()).toHaveTextContent("Transcrevendo…");
    fireEvent.click(button("Descartar gravação"));
    await act(async () => done({ status: "done", text: "tarde demais" }));
    expect(box().value).toBe("");
  });
});

describe("Copiloto: imagem", () => {
  it("habilita enviar sem texto e vai no corpo do stream", async () => {
    render(ui());
    expect(button("Enviar mensagem")).toBeDisabled();
    pick(png());
    expect(screen.getByTestId("image-preview")).toHaveTextContent("nota.png");
    expect(button("Enviar mensagem")).toBeEnabled();
    expect(uploads).toBe(0);
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ message: "", attachment: { storageId: "st1", kind: "image" } });
    expect(screen.queryByTestId("image-preview")).toBeNull();
    expect(screen.getByTestId("user-bubble")).toHaveTextContent("Imagem");
  });

  it("remover tira a imagem; o envio de texto vai sem anexo", async () => {
    render(ui());
    pick(png());
    fireEvent.click(button("Remover imagem"));
    expect(screen.queryByTestId("image-preview")).toBeNull();
    expect(button("Enviar mensagem")).toBeDisabled();
    fireEvent.change(box(), { target: { value: "oi" } });
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    expect(sent[0]).not.toHaveProperty("attachment");
    expect(uploads).toBe(0);
  });

  it.each([
    ["colar", (file: File) => fireEvent.paste(box(), { clipboardData: { files: [file], getData: () => "" } })],
    [
      "arrastar",
      (file: File) => fireEvent.drop(screen.getByTestId("copilot-scroll"), { dataTransfer: { types: ["Files"], files: [file] } }),
    ],
  ])("%s anexa a imagem", (_how, act_) => {
    render(ui());
    act_(png("foto.png"));
    expect(screen.getByTestId("image-preview")).toHaveTextContent("foto.png");
  });

  it.each([
    ["tipo", () => png("a.pdf", "application/pdf"), "não é aceito"],
    [
      "tamanho",
      () => {
        const big = png();
        Object.defineProperty(big, "size", { value: 6 * 1024 * 1024 });
        return big;
      },
      "5 MB",
    ],
  ])("%s errado: explica e não anexa", (_case, file, text) => {
    render(ui());
    pick(file());
    expect(screen.getByTestId("composer-problem")).toHaveTextContent(text);
    expect(screen.queryByTestId("image-preview")).toBeNull();
  });

  it.each([
    ["attachment_too_large", "passa de 5 MB"],
    ["attachment_bad_type", "não é aceito"],
    ["attachment_not_found", "se perdeu no caminho"],
    ["vision_disabled", "leitura de imagens está desligada"],
    ["attachment_rate_limited", "limite de anexos"],
    ["attachment_failed", "Não foi possível ler a imagem"],
  ])("%s: erro em linha e a mensagem volta para a caixa", async (code, text) => {
    answer = () => refusal(code);
    render(ui());
    pick(png());
    fireEvent.change(box(), { target: { value: "o que diz aqui?" } });
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    expect(await screen.findByTestId("composer-problem")).toHaveTextContent(text);
    expect(box().value).toBe("o que diz aqui?");
    expect(screen.getByTestId("image-preview")).toBeInTheDocument();
    expect(screen.queryByTestId("user-bubble")).toBeNull();
    expect(screen.queryByTestId("turn-error")).toBeNull();
    if (code === "vision_disabled") {
      expect(screen.getByRole("link", { name: "Abrir configurações" })).toHaveAttribute(
        "href",
        "/app/configuracoes?secao=ai-features"
      );
    }
  });

  it("o mesmo erro vindo pelo SSE", async () => {
    answer = () => sse({ type: "error", code: "vision_disabled", message: "x" });
    render(ui());
    pick(png());
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    expect(await screen.findByTestId("composer-problem")).toHaveTextContent("desligada");
    expect(screen.queryByTestId("user-bubble")).toBeNull();
  });

  it("falha genérica: tentar de novo sobe e envia outra vez", async () => {
    answer = () => {
      throw new TypeError("Failed to fetch");
    };
    render(ui());
    pick(png());
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    expect(await screen.findByTestId("composer-problem")).toHaveTextContent("Não foi possível enviar a imagem.");
    answer = () => sse({ type: "done" });
    await act(async () => fireEvent.click(button("Tentar de novo")));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ attachment: { storageId: "st2" } });
    expect(screen.queryByTestId("composer-problem")).toBeNull();
  });

  it.each([
    [413, "attachment_too_large", "passa de 5 MB"],
    [415, "attachment_bad_type", "não é aceito"],
    [429, "attachment_rate_limited", "limite de anexos"],
    [401, undefined, "Sessão expirada"],
    [403, undefined, "Não foi possível enviar a imagem."],
  ])("upload recusado (%s %s): mantém a imagem e não envia", async (statusCode, code, text) => {
    uploadRefusal = () => new Response(JSON.stringify({ error: "O Copiloto está desligado.", code }), { status: statusCode });
    render(ui());
    pick(png());
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    expect(await screen.findByTestId("composer-problem")).toHaveTextContent(text);
    expect(screen.getByTestId("image-preview")).toBeInTheDocument();
    expect(uploadRequests[0].url).toContain("kind=image");
    expect(uploadRequests[0].headers["Content-Type"]).toBe("image/png");
    expect(sent).toEqual([]);
  });

  it("sem token não chama o upload e avisa que a sessão expirou", async () => {
    auth.token = null;
    render(ui());
    pick(png());
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    expect(screen.getByTestId("composer-problem")).toHaveTextContent("Sessão expirada");
    expect(uploadRequests).toEqual([]);
  });

  it("o evento attachment vira 'Lendo a imagem…'", async () => {
    let stream: ReadableStreamDefaultController<Uint8Array>;
    const push = (event: object) =>
      act(async () => {
        stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    answer = () => new Response(new ReadableStream({ start: (controller) => void (stream = controller) }));
    render(ui());
    pick(png());
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    await push({ type: "attachment", stage: "reading_image" });
    expect(screen.getByTestId("turn-activity")).toHaveTextContent("Lendo a imagem…");
    expect(screen.getByTestId("stream-status")).toHaveTextContent("Lendo a imagem…");
    await push({ type: "thread", threadId: "t1" });
    expect(screen.queryByText(/Lendo a imagem/)).toBeNull();
    expect(screen.getByTestId("turn-activity")).toHaveTextContent("Pensando…");
    await push({ type: "delta", text: "É um recibo." });
    await act(async () => stream.close());
  });

  it("no histórico, a mensagem com imagem mostra o marcador junto da legenda", async () => {
    saved.messages = [{ _id: "u1", role: "user", content: "meu recibo", createdAt: 1, attachment: { kind: "image" } }];
    answer = () => sse({ type: "thread", threadId: "t1" }, { type: "done" });
    render(ui());
    // The history is only subscribed once there is a thread.
    fireEvent.change(box(), { target: { value: "oi" } });
    await act(async () => fireEvent.click(button("Enviar mensagem")));
    expect(screen.getAllByTestId("user-bubble")[0]).toHaveTextContent("Imagemmeu recibo");
  });
});
