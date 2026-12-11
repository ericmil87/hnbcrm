import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { AdminSupportInboxView, type AdminTicketRow } from "./AdminSupportPage";
import { AdminSupportTicketView, type AdminTicketDetail, type ComposerState } from "./AdminSupportTicketPage";
import { CannedRepliesView, type CannedReply } from "./CannedRepliesModal";
import { SupportInboxCardView } from "./SupportInboxCard";
import { AdminShell } from "../AdminShell";
import { SupportNavBadge } from "./SupportNavBadge";
import type { ComposerMode } from "@/lib/adminSupport";

const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const noop = () => undefined;
const inRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

const row = (over: Partial<AdminTicketRow> = {}): AdminTicketRow => ({
  _id: "t1",
  number: 12,
  organizationId: "o1",
  orgName: "Acme",
  subject: "Não conecta o WhatsApp",
  category: "problema",
  priority: "urgente",
  blockingWork: true,
  status: "open",
  lastMessageAt: NOW - 5 * 60_000,
  lastMessagePreview: "Já tentei reiniciar",
  unreadBySupport: 2,
  requesterName: "Ana",
  requesterEmail: "ana@acme.com",
  planKey: "profissional",
  planStatus: "trial",
  ...over,
});

describe("AdminSupportInboxView", () => {
  const base = { pageStatus: "Exhausted" as const, onLoadMore: noop, filter: "open" as const, onFilterChange: noop, onOpenCanned: noop, now: NOW };

  it("loading and empty (per filter)", () => {
    const { rerender } = inRouter(<AdminSupportInboxView {...base} rows={undefined} desktop={false} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminSupportInboxView {...base} rows={[]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("Nenhum chamado esperando resposta")).toBeInTheDocument();
    rerender(<MemoryRouter><AdminSupportInboxView {...base} filter="todos" rows={[]} desktop={false} /></MemoryRouter>);
    expect(screen.getByText("Nenhum chamado encontrado")).toBeInTheDocument();
  });

  it("cards carry every signal of a chamado and use support-side wording", () => {
    inRouter(<AdminSupportInboxView {...base} rows={[row()]} desktop={false} />);
    expect(screen.getByRole("link", { name: /#12 Não conecta o WhatsApp/ })).toHaveAttribute("href", "/admin/suporte/t1");
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    const list = screen.getByRole("list");
    expect(within(list).getByText("Aguardando resposta nossa")).toBeInTheDocument();
    expect(within(list).getByText("Urgente")).toBeInTheDocument();
    expect(within(list).getByText("Impedindo o trabalho")).toBeInTheDocument();
    expect(within(list).getByText("Não lido")).toBeInTheDocument();
    expect(within(list).getByText("Já tentei reiniciar")).toBeInTheDocument();
    expect(within(list).getByText(/Profissional · Teste grátis/)).toBeInTheDocument();
    expect(within(list).getByText(/Ana · Problema/)).toBeInTheDocument();
    expect(within(list).getByText("há 5 min")).toBeInTheDocument();
    expect(screen.queryByText("Aguardando você")).toBeNull();
  });

  it("desktop table, no unread marker when read", () => {
    inRouter(<AdminSupportInboxView {...base} rows={[row({ unreadBySupport: 0, blockingWork: false })]} desktop />);
    const table = screen.getByRole("table", { name: "Chamados de suporte" });
    for (const h of ["Chamado", "Empresa", "Solicitante", "Categoria", "Prioridade", "Status", "Atividade"]) {
      expect(within(table).getByRole("columnheader", { name: h })).toBeInTheDocument();
    }
    expect(within(table).queryByText("Não lido")).toBeNull();
    expect(within(table).queryByText("Impedindo o trabalho")).toBeNull();
  });

  it("filter, load more and canned replies entry", async () => {
    const onFilterChange = vi.fn();
    const onLoadMore = vi.fn();
    const onOpenCanned = vi.fn();
    inRouter(<AdminSupportInboxView {...base} pageStatus="CanLoadMore" onFilterChange={onFilterChange} onLoadMore={onLoadMore} onOpenCanned={onOpenCanned} rows={[row()]} desktop={false} />);
    const user = userEvent.setup();
    expect(screen.getByLabelText("Status")).toHaveValue("open");
    await user.selectOptions(screen.getByLabelText("Status"), "waiting_customer");
    expect(onFilterChange).toHaveBeenCalledWith("waiting_customer");
    await user.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(onLoadMore).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Respostas prontas" }));
    expect(onOpenCanned).toHaveBeenCalled();
  });
});

const detail: AdminTicketDetail = {
  ticket: {
    _id: "t1",
    number: 12,
    organizationId: "o1",
    orgName: "Acme",
    subject: "Não conecta o WhatsApp",
    category: "problema",
    priority: "alta",
    blockingWork: true,
    status: "open",
    unreadBySupport: 1,
    firstResponseAt: null,
    resolvedAt: null,
    closedAt: null,
    createdAt: Date.UTC(2026, 11, 9, 15),
    planKey: "escala",
    planStatus: "active",
    context: { area: "/app/configuracoes", appVersion: "1.2.3", viewport: "390x844", theme: "whatsapp" },
  },
  requester: { memberId: "m1", name: "Ana", email: "ana@acme.com", role: "admin", removed: false },
  messages: [
    { _id: "a", authorType: "user", authorName: "Ana", body: "Socorro", internal: false, createdAt: NOW - 3000, files: [] },
    { _id: "b", authorType: "support", authorName: "Eric", body: "Vou olhar", internal: false, createdAt: NOW - 2000, files: [] },
    { _id: "c", authorType: "support", authorName: "Eric", body: "Parece o plano vencido", internal: true, createdAt: NOW - 1000, files: [] },
    { _id: "d", authorType: "system", authorName: "HNBCRM", body: "Status alterado", internal: false, createdAt: NOW, files: [] },
  ],
  truncated: false,
};

const canned: CannedReply[] = [{ _id: "c1", title: "Reiniciar o QR", body: "Gere um novo QR code.", updatedAt: 1 }];

function Harness(props: { data?: AdminTicketDetail | null; wide?: boolean; onSend?: ComposerState["onSend"]; onSetStatus?: () => void; onSetPriority?: () => void; onManage?: () => void; initialMode?: ComposerMode }) {
  const [mode, setMode] = useState<ComposerMode>(props.initialMode ?? "reply");
  const [value, setValue] = useState("");
  return (
    <MemoryRouter>
      <AdminSupportTicketView
        data={props.data === undefined ? detail : props.data}
        canned={canned}
        wide={props.wide ?? false}
        onSetStatus={props.onSetStatus ?? noop}
        onSetPriority={props.onSetPriority ?? noop}
        onManageCanned={props.onManage ?? noop}
        composer={{
          mode,
          onModeChange: setMode,
          value,
          onChange: setValue,
          onSend: props.onSend ?? noop,
          sending: false,
          attachments: [],
          onPickFiles: noop,
          onRemoveFile: noop,
          uploading: false,
        }}
      />
    </MemoryRouter>
  );
}

describe("AdminSupportTicketView", () => {
  it("loading and not found", () => {
    const { rerender } = render(<Harness data={undefined} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<Harness data={null} />);
    expect(screen.getByText("Chamado não encontrado")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Voltar para o suporte" })).toHaveAttribute("href", "/admin/suporte");
  });

  it("shows the thread with the internal note visibly distinct and labeled", () => {
    render(<Harness />);
    const thread = screen.getByRole("list", { name: "Mensagens do chamado" });
    expect(within(thread).getByText("Socorro")).toBeInTheDocument();
    expect(within(thread).getByText("Status alterado")).toBeInTheDocument();
    expect(within(thread).getAllByText("Nota interna — o cliente não vê")).toHaveLength(1);
    const note = within(thread).getByText("Parece o plano vencido").closest("div");
    expect(note?.className).toMatch(/border-dashed/);
    const reply = within(thread).getByText("Vou olhar").closest("div");
    expect(reply?.className).not.toMatch(/border-dashed/);
  });

  it("shows requester, company/plan, technical context and dates (collapsible on mobile)", () => {
    render(<Harness />);
    expect(screen.getByText("Detalhes do chamado")).toBeInTheDocument();
    expect(screen.getByText("ana@acme.com")).toBeInTheDocument();
    expect(screen.getByText("Administrador")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Acme" })).toHaveAttribute("href", "/admin/empresas/o1");
    expect(screen.getByText("Escala")).toBeInTheDocument();
    expect(screen.getByText("/app/configuracoes")).toBeInTheDocument();
    expect(screen.getByText("390x844")).toBeInTheDocument();
    expect(screen.getByText("Primeira resposta")).toBeInTheDocument();
  });

  it("wide layout puts the panels in a side column", () => {
    render(<Harness wide />);
    expect(screen.getByRole("complementary", { name: "Detalhes do chamado" })).toBeInTheDocument();
  });

  it("flags a truncated thread", () => {
    render(<Harness data={{ ...detail, truncated: true }} />);
    expect(screen.getByText("Mostrando as últimas 200 mensagens deste chamado.")).toBeInTheDocument();
  });

  it("reply mode: send goes to the customer, with a resolve shortcut", async () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Enviar ao cliente" })).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "Resposta ao cliente" }), "Pronto");
    await user.click(screen.getByRole("button", { name: "Enviar ao cliente" }));
    expect(onSend).toHaveBeenLastCalledWith({ resolve: false });
    await user.click(screen.getByRole("button", { name: "Enviar e marcar como resolvido" }));
    expect(onSend).toHaveBeenLastCalledWith({ resolve: true });
  });

  it("note mode: different label, no resolve shortcut, explicit hint", async () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Nota interna" }));
    expect(screen.getByRole("button", { name: "Salvar nota interna" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Enviar ao cliente" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enviar e marcar como resolvido" })).toBeNull();
    expect(screen.getByText(/só o suporte vê, o cliente não é avisado/)).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Nota interna" }), "ligar amanhã");
    await user.click(screen.getByRole("button", { name: "Salvar nota interna" }));
    expect(onSend).toHaveBeenCalledWith({ resolve: false });
  });

  it("inserts a canned reply into the composer and opens the manager", async () => {
    const onManage = vi.fn();
    render(<Harness onManage={onManage} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Resposta ao cliente" }), "Olá");
    await user.selectOptions(screen.getByLabelText("Resposta pronta"), "c1");
    expect(screen.getByRole("textbox", { name: "Resposta ao cliente" })).toHaveValue("Olá\n\nGere um novo QR code.");
    await user.click(screen.getByRole("button", { name: "Gerenciar respostas prontas" }));
    expect(onManage).toHaveBeenCalled();
  });

  it("changes status (support wording) and priority", async () => {
    const onSetStatus = vi.fn();
    const onSetPriority = vi.fn();
    render(<Harness onSetStatus={onSetStatus} onSetPriority={onSetPriority} />);
    const user = userEvent.setup();
    const status = screen.getByLabelText("Status do chamado");
    expect(within(status).getByRole("option", { name: "Aguardando cliente" })).toBeInTheDocument();
    expect(within(status).queryByRole("option", { name: "Aguardando você" })).toBeNull();
    await user.selectOptions(status, "resolved");
    expect(onSetStatus).toHaveBeenCalledWith("resolved");
    await user.selectOptions(screen.getByLabelText("Prioridade"), "baixa");
    expect(onSetPriority).toHaveBeenCalledWith("baixa");
  });
});

describe("CannedRepliesView", () => {
  function setup(replies: CannedReply[] | undefined) {
    const onSave = vi.fn(async () => undefined);
    const onDelete = vi.fn(async () => undefined);
    render(<CannedRepliesView open onClose={noop} replies={replies} onSave={onSave} onDelete={onDelete} />);
    return { onSave, onDelete };
  }

  it("loading and empty", () => {
    setup(undefined);
    expect(screen.getByRole("status")).toBeInTheDocument();
    cleanup();
    setup([]);
    expect(screen.getByText(/Nenhuma resposta pronta ainda/)).toBeInTheDocument();
  });

  it("creates", async () => {
    const { onSave } = setup(canned);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Nova resposta pronta" }));
    expect(screen.getByRole("button", { name: "Salvar resposta" })).toBeDisabled();
    await user.type(screen.getByLabelText("Título"), "Boas-vindas");
    await user.type(screen.getByLabelText("Texto"), "Olá, tudo bem?");
    await user.click(screen.getByRole("button", { name: "Salvar resposta" }));
    expect(onSave).toHaveBeenCalledWith({ id: null, title: "Boas-vindas", body: "Olá, tudo bem?" });
  });

  it("edits", async () => {
    const { onSave } = setup(canned);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Editar Reiniciar o QR" }));
    await user.type(screen.getByLabelText("Título"), " 2");
    await user.click(screen.getByRole("button", { name: "Salvar resposta" }));
    expect(onSave).toHaveBeenCalledWith({ id: "c1", title: "Reiniciar o QR 2", body: "Gere um novo QR code." });
  });

  it("asks for confirmation before deleting", async () => {
    const { onDelete } = setup(canned);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Excluir Reiniciar o QR" }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByText("Excluir resposta pronta?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Excluir" }));
    expect(onDelete).toHaveBeenCalledWith("c1");
  });
});

describe("overview card and nav badge", () => {
  it("card: loading, counts, capped and missing window", () => {
    const { rerender } = inRouter(<SupportInboxCardView counts={undefined} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    rerender(<MemoryRouter><SupportInboxCardView counts={{ open: 4, waitingCustomer: 2, unansweredSince: 1, capped: false }} /></MemoryRouter>);
    expect(screen.getByText("Sem resposta há mais de 24 h").nextElementSibling).toHaveTextContent("1");
    expect(screen.getByText("Abertos").nextElementSibling).toHaveTextContent("4");
    expect(screen.getByRole("link", { name: "Abrir caixa de entrada" })).toHaveAttribute("href", "/admin/suporte");
    rerender(<MemoryRouter><SupportInboxCardView counts={{ open: 200, waitingCustomer: 0, unansweredSince: null, capped: true }} /></MemoryRouter>);
    expect(screen.getByText("Abertos").nextElementSibling).toHaveTextContent("200+");
  });

  it("nav badge: shows the count on Suporte, nothing at zero, and no badge (no crash) if the query throws", async () => {
    h.answers["supportAdmin:inboxCounts"] = { open: 3, waitingCustomer: 0, unansweredSince: 0, capped: false };
    const { rerender } = inRouter(<AdminShell supportBadge={<SupportNavBadge />}>x</AdminShell>);
    expect(screen.getAllByRole("link", { name: "Suporte, 3 aguardando resposta" }).length).toBeGreaterThan(0);
    h.answers["supportAdmin:inboxCounts"] = { open: 0, waitingCustomer: 0, unansweredSince: 0, capped: false };
    rerender(<MemoryRouter><AdminShell supportBadge={<SupportNavBadge />}>y</AdminShell></MemoryRouter>);
    expect(screen.queryByRole("link", { name: /aguardando resposta/ })).toBeNull();
    expect(screen.getAllByRole("link", { name: "Suporte" }).length).toBeGreaterThan(0);
    // a throwing query is contained by the badge's own boundary
    h.throwOn = "supportAdmin:inboxCounts";
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanup();
    inRouter(<AdminShell supportBadge={<SupportNavBadge />}>z</AdminShell>);
    expect(screen.getAllByRole("link", { name: "Suporte" }).length).toBeGreaterThan(0);
    expect(screen.getByText("z")).toBeInTheDocument();
    quiet.mockRestore();
    h.throwOn = null;
  });
});

// ── Containers (Convex edge mocked) ───────────────────────────────────────────

const h = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  asked: [] as Array<{ name: string; args: unknown }>,
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  throwOn: null as string | null,
}));

vi.mock("convex/react", async () => {
  const server = await import("convex/server");
  type Ref = Parameters<typeof server.getFunctionName>[0];
  return {
    useQuery: (ref: Ref, args: unknown) => {
      if (args === "skip") return undefined;
      const name = server.getFunctionName(ref);
      h.asked.push({ name, args });
      if (h.throwOn === name) throw new Error("boom");
      return h.answers[name];
    },
    usePaginatedQuery: (ref: Ref, args: unknown) => {
      const name = server.getFunctionName(ref);
      h.asked.push({ name, args });
      const results = h.answers[name] as unknown[] | undefined;
      return { results: results ?? [], status: results === undefined ? "LoadingFirstPage" : "Exhausted", loadMore: vi.fn() };
    },
    useMutation: (ref: Ref) => {
      const name = server.getFunctionName(ref);
      return (h.mutations[name] ??= vi.fn(async () => ({ messageId: "m", status: "waiting_customer" })));
    },
  };
});

const TICKET_ID = "k17abcdefghijklmnopqrstuvwxyz12";

async function mountTicket(id = TICKET_ID) {
  const { AdminSupportTicketPage } = await import("./AdminSupportTicketPage");
  return render(
    <MemoryRouter initialEntries={[`/admin/suporte/${id}`]}>
      <Routes>
        <Route path="/admin/suporte/:ticketId" element={<AdminSupportTicketPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("support containers", () => {
  beforeEach(() => {
    h.answers = {};
    h.asked = [];
    h.mutations = {};
    h.throwOn = null;
  });

  it("inbox: the filter lives in the URL and defaults to open", async () => {
    const { AdminSupportPage } = await import("./AdminSupportPage");
    h.answers["supportAdmin:listTickets"] = [row()];
    const view = render(
      <MemoryRouter initialEntries={["/admin/suporte"]}>
        <Routes>
          <Route path="/admin/suporte" element={<AdminSupportPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("link", { name: /#12/ })).toBeInTheDocument();
    expect(h.asked.find((q) => q.name === "supportAdmin:listTickets")?.args).toEqual({ status: "open" });
    view.unmount();
    h.asked = [];
    render(
      <MemoryRouter initialEntries={["/admin/suporte?status=waiting_customer"]}>
        <Routes>
          <Route path="/admin/suporte" element={<AdminSupportPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole("link", { name: /#12/ });
    expect(h.asked.find((q) => q.name === "supportAdmin:listTickets")?.args).toEqual({ status: "waiting_customer" });
    cleanup();
    h.asked = [];
    render(
      <MemoryRouter initialEntries={["/admin/suporte?status=todos"]}>
        <Routes>
          <Route path="/admin/suporte" element={<AdminSupportPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole("link", { name: /#12/ });
    expect(h.asked.find((q) => q.name === "supportAdmin:listTickets")?.args).toEqual({});
  });

  it("ticket: calls markRead when it opens with unread messages", async () => {
    h.answers["supportAdmin:getTicket"] = detail;
    h.answers["supportAdmin:listCannedReplies"] = canned;
    await mountTicket();
    await waitFor(() => expect(h.mutations["supportAdmin:markRead"]).toHaveBeenCalledWith({ ticketId: TICKET_ID }));
    expect(h.mutations["supportAdmin:markRead"]).toHaveBeenCalledTimes(1);
  });

  it("ticket: does not call markRead when nothing is unread", async () => {
    h.answers["supportAdmin:getTicket"] = { ...detail, ticket: { ...detail.ticket, unreadBySupport: 0 } };
    await mountTicket();
    await screen.findByRole("heading", { level: 1 });
    expect(h.mutations["supportAdmin:markRead"]).not.toHaveBeenCalled();
  });

  it("ticket: not found (null) and malformed ids never reach getTicket", async () => {
    h.answers["supportAdmin:getTicket"] = null;
    await mountTicket();
    expect(await screen.findByText("Chamado não encontrado")).toBeInTheDocument();
    cleanup();
    h.asked = [];
    await mountTicket("not-an-id");
    expect(await screen.findByText("Chamado não encontrado")).toBeInTheDocument();
    expect(h.asked.some((q) => q.name === "supportAdmin:getTicket")).toBe(false);
  });

  it("ticket: a note is sent with internal true, never as a public reply", async () => {
    h.answers["supportAdmin:getTicket"] = { ...detail, ticket: { ...detail.ticket, unreadBySupport: 0 } };
    await mountTicket();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "Nota interna" }));
    await user.type(screen.getByRole("textbox", { name: "Nota interna" }), "  cobrar na sexta ");
    await user.click(screen.getByRole("button", { name: "Salvar nota interna" }));
    const reply = h.mutations["supportAdmin:reply"];
    await waitFor(() => expect(reply).toHaveBeenCalledTimes(1));
    expect(reply).toHaveBeenCalledWith({ ticketId: TICKET_ID, body: "cobrar na sexta", internal: true });
    for (const call of reply.mock.calls) expect((call[0] as { internal: boolean }).internal).not.toBe(false);
    // the field is cleared after a successful save
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Nota interna" })).toHaveValue(""));
  });

  it("ticket: send and resolve sends a public reply with setStatus resolved", async () => {
    h.answers["supportAdmin:getTicket"] = { ...detail, ticket: { ...detail.ticket, unreadBySupport: 0 } };
    await mountTicket();
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Resposta ao cliente" }), "Resolvido, pode testar");
    await user.click(screen.getByRole("button", { name: "Enviar e marcar como resolvido" }));
    const reply = h.mutations["supportAdmin:reply"];
    await waitFor(() => expect(reply).toHaveBeenCalledWith({ ticketId: TICKET_ID, body: "Resolvido, pode testar", internal: false, setStatus: "resolved" }));
  });

  it("ticket: switching to another chamado resets draft and reply/note mode", async () => {
    h.answers["supportAdmin:getTicket"] = { ...detail, ticket: { ...detail.ticket, unreadBySupport: 0 } };
    const { AdminSupportTicketPage } = await import("./AdminSupportTicketPage");
    const { createMemoryRouter, RouterProvider } = await import("react-router");
    const B = "k17bbbbbbbbbbbbbbbbbbbbbbbbbbb12";
    const router = createMemoryRouter([{ path: "/admin/suporte/:ticketId", element: <AdminSupportTicketPage /> }], { initialEntries: [`/admin/suporte/${TICKET_ID}`] });
    render(<RouterProvider router={router} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "Nota interna" }));
    await user.type(screen.getByRole("textbox", { name: "Nota interna" }), "rascunho do cliente A");
    await router.navigate(`/admin/suporte/${B}`);
    const box = await screen.findByRole("textbox", { name: "Resposta ao cliente" });
    expect(box).toHaveValue("");
    expect(screen.getByRole("radio", { name: "Resposta ao cliente" })).toBeChecked();
    expect(screen.queryByDisplayValue("rascunho do cliente A")).toBeNull();
  });

  it("ticket: plain reply and status/priority changes call the right mutations", async () => {
    h.answers["supportAdmin:getTicket"] = { ...detail, ticket: { ...detail.ticket, unreadBySupport: 0 } };
    await mountTicket();
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Resposta ao cliente" }), "Oi");
    await user.click(screen.getByRole("button", { name: "Enviar ao cliente" }));
    await waitFor(() => expect(h.mutations["supportAdmin:reply"]).toHaveBeenCalledWith({ ticketId: TICKET_ID, body: "Oi", internal: false }));
    await user.selectOptions(screen.getByLabelText("Status do chamado"), "closed");
    await waitFor(() => expect(h.mutations["supportAdmin:setStatus"]).toHaveBeenCalledWith({ ticketId: TICKET_ID, status: "closed" }));
    await user.selectOptions(screen.getByLabelText("Prioridade"), "urgente");
    await waitFor(() => expect(h.mutations["supportAdmin:setPriority"]).toHaveBeenCalledWith({ ticketId: TICKET_ID, priority: "urgente" }));
  });
});
