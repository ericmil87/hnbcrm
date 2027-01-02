import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { writePrefs } from "@/lib/agendaPrefs";
import { dayInput, res } from "./agendaViews.fixtures";

const { queries, screenMode, book } = vi.hoisted(() => ({ queries: {} as Record<string, unknown>, screenMode: { mobile: true }, book: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn().mockResolvedValue(null) }),
  useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : queries[getFunctionName(ref)]),
  useMutation: (ref: never) => (getFunctionName(ref) === "schedulingMutations:bookAppointment" ? book : vi.fn().mockResolvedValue(null)),
}));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true, isLoading: false }) }));
vi.mock("@/hooks/useOrgTimezone", () => ({ useOrgTimezone: () => "America/Sao_Paulo" }));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: (q: string) => q.includes("max-width") && screenMode.mobile }));

import { AgendaPageView } from "./AgendaPageView";

// Segunda, 23/11/2026, 10:10 em São Paulo.
const NOW = Date.UTC(2026, 10, 23, 13, 10);
const TIMEOUT = { timeout: 8000 };
const weekly = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 540, endMin: 1080 }));
const room = (id: string, name: string) => ({ _id: id, kind: "room", name, capacity: 1, weekly, sortOrder: 0, active: true });
const config = (quickBooking: boolean) => ({
  enabled: true,
  resources: [room("sala1", "Sala 1"), room("sala2", "Sala 2")],
  services: [{ _id: "s1", name: "Sessão", durationMin: 60, active: true, requirements: [{ kind: "room" }] }],
  closures: [],
  settings: { quickBooking },
});

function renderPage(search = "?visao=dia") {
  return render(
    <RouterProvider
      router={createMemoryRouter(
        [{ path: "/app/calendario", element: <Outlet context={{ organizationId: "org1" }} />, children: [{ index: true, element: <AgendaPageView /> }] }],
        { initialEntries: [`/app/calendario${search}`] }
      )}
    />
  );
}
const sheet = () => screen.findByRole("dialog", { name: "Marcar horário" }, TIMEOUT);
/** Abre pelo "+" e devolve a folha rápida. */
async function plus() {
  fireEvent.click(await screen.findByRole("button", { name: "Marcar horário" }, TIMEOUT));
  const d = within(await sheet());
  await d.findByLabelText("Nome", undefined, TIMEOUT);
  return d;
}

describe("AgendaPageView: o '+' com a marcação rápida", { timeout: 20_000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    localStorage.clear();
    screenMode.mobile = true;
    book.mockReset().mockResolvedValue({ appointmentIds: ["a1"], duplicate: false });
    for (const k of Object.keys(queries)) delete queries[k];
    queries["schedulingConfig:getConfig"] = config(true);
    queries["scheduling:listAgendaDay"] = { enabled: true, capped: false, ...dayInput({ resources: [res("sala1", "room", { name: "Sala 1" }), res("sala2", "room", { name: "Sala 2" })] }) };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ligada: nome e pronto, hoje na próxima meia hora, na sala da ficha escolhida", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sala 1" }, TIMEOUT));
    const d = await plus();
    expect(d.getByLabelText("Dia")).toHaveValue("2026-11-23");
    expect(d.getByLabelText("Hora")).toHaveValue("10:30");
    expect(d.getByLabelText("Sala")).toHaveValue("sala1");
    fireEvent.change(d.getByLabelText("Nome"), { target: { value: "Lia" } });
    fireEvent.click(d.getByRole("button", { name: "Marcar" }));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(1));
    expect(book.mock.calls[0][0]).toMatchObject({ guestName: "Lia", startTime: Date.UTC(2026, 10, 23, 13, 30), resourceIds: ["sala1"], allowResourceFallback: false });
  });

  it("sem ficha escolhida, a primeira coluna na tela não prende a sala: fica Automático", async () => {
    renderPage();
    await screen.findByRole("button", { name: "Sala 1" }, TIMEOUT);
    const d = await plus();
    expect(d.getByLabelText("Sala")).toHaveValue("");
    fireEvent.change(d.getByLabelText("Nome"), { target: { value: "Lia" } });
    fireEvent.click(d.getByRole("button", { name: "Marcar" }));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(1));
    expect(book.mock.calls[0][0]).not.toHaveProperty("resourceIds");
  });

  it("'Todas' não prende sala; dia e sala trocados na folha valem na marcação", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Todas" }, TIMEOUT));
    const d = await plus();
    expect(d.getByLabelText("Sala")).toHaveValue("");
    fireEvent.change(d.getByLabelText("Nome"), { target: { value: "Lia" } });
    fireEvent.change(d.getByLabelText("Dia"), { target: { value: "2026-11-25" } });
    fireEvent.change(d.getByLabelText("Sala"), { target: { value: "sala2" } });
    fireEvent.click(d.getByRole("button", { name: "Marcar" }));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(1));
    expect(book.mock.calls[0][0]).toMatchObject({ startTime: Date.UTC(2026, 10, 25, 13, 30), resourceIds: ["sala2"] });
  });

  it("grupo: a alternativa escolhida é marcada no lugar que o servidor ofereceu; mudar a hora solta o lugar", async () => {
    const alt = { startTime: Date.UTC(2026, 10, 23, 17), endTime: Date.UTC(2026, 10, 23, 18), resourceIds: ["sala2"], resourceNames: ["Sala 2"], partyPlacement: "together" };
    const full = new ConvexError({ code: "sched_rules", violations: [{ code: "CAPACITY_EXCEEDED", severity: "block", message: "cheia" }], alternatives: [alt] } as never);
    book.mockRejectedValueOnce(full).mockRejectedValueOnce(full);
    renderPage();
    const d = await plus();
    fireEvent.change(d.getByLabelText("Nome"), { target: { value: "Lia" } });
    fireEvent.click(d.getByRole("radio", { name: "2" }));
    fireEvent.click(d.getByRole("button", { name: "Marcar" }));
    fireEvent.click(await d.findByRole("button", { name: /14:00 · Sala 2/ }));
    expect(d.getByLabelText("Hora")).toHaveValue("14:00");
    expect(d.getByText("seg, 23/11 · Sala 2")).toBeInTheDocument();
    fireEvent.click(d.getByRole("button", { name: "Marcar" }));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(2));
    expect(book.mock.calls[0][0]).not.toHaveProperty("resourceIds");
    expect(book.mock.calls[1][0]).toMatchObject({ startTime: alt.startTime, resourceIds: ["sala2"], allowResourceFallback: false, requireTogether: true });
    await d.findByRole("button", { name: /14:00 · Sala 2/ });
    fireEvent.change(d.getByLabelText("Hora"), { target: { value: "15:00" } });
    fireEvent.click(d.getByRole("button", { name: "Marcar" }));
    await waitFor(() => expect(book).toHaveBeenCalledTimes(3));
    expect(book.mock.calls[2][0]).not.toHaveProperty("resourceIds");
    expect(book.mock.calls[2][0]).not.toHaveProperty("requireTogether");
  });

  it("outro dia: a abertura; dia passado também tem o '+' e fica nele", async () => {
    const first = renderPage("?visao=dia&data=2026-11-26");
    let d = await plus();
    expect([d.getByLabelText("Dia"), d.getByLabelText("Hora")].map((x) => (x as HTMLInputElement).value)).toEqual(["2026-11-26", "09:00"]);
    first.unmount();
    renderPage("?visao=dia&data=2026-11-20");
    d = await plus();
    expect([d.getByLabelText("Dia"), d.getByLabelText("Hora")].map((x) => (x as HTMLInputElement).value)).toEqual(["2026-11-20", "09:00"]);
  });

  it("'Mais opções' leva à busca de cliente no dia que está na folha", async () => {
    renderPage();
    const d = await plus();
    fireEvent.change(d.getByLabelText("Dia"), { target: { value: "2026-11-25" } });
    fireEvent.click(d.getByRole("button", { name: "Mais opções" }));
    expect(await screen.findByText("Digite o nome ou o telefone do cliente.", undefined, TIMEOUT)).toBeInTheDocument();
    // A hora sugerida, que ninguém escolheu, não vai.
    expect(screen.getByText("qua, 25/11")).toBeInTheDocument();
  });

  it("botão da barra (computador) e ?nova=1 abrem a mesma folha; o atalho espera a configuração chegar", async () => {
    screenMode.mobile = false;
    const first = renderPage();
    const bar = within(await screen.findByRole("toolbar", { name: "Agenda" }, TIMEOUT));
    fireEvent.click(bar.getByRole("button", { name: "Marcar horário" }));
    expect(await within(await sheet()).findByLabelText("Nome")).toBeInTheDocument();
    first.unmount();

    delete queries["schedulingConfig:getConfig"];
    const second = renderPage("?nova=1");
    await screen.findByRole("toolbar", { name: "Agenda" }, TIMEOUT);
    expect(screen.queryByRole("dialog")).toBeNull();
    second.unmount();
    queries["schedulingConfig:getConfig"] = config(true);
    renderPage("?nova=1");
    expect(await within(await sheet()).findByLabelText("Nome")).toBeInTheDocument();
  });

  it("menu da coluna: a folha rápida já na sala dela", async () => {
    screenMode.mobile = false;
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Opções de Sala 2" }, TIMEOUT));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Marcar/ }));
    expect(await within(await sheet()).findByLabelText("Sala")).toHaveValue("sala2");
  });

  it("Semana com filtro: hoje e a sala do filtro; Mês: o dia selecionado, sem sala presa", async () => {
    writePrefs("org1", { resource: "sala2" });
    const first = renderPage("?visao=semana&data=2026-11-26");
    let d = await plus();
    expect(d.getByLabelText("Dia")).toHaveValue("2026-11-23");
    expect(d.getByLabelText("Sala")).toHaveValue("sala2");
    first.unmount();
    renderPage("?visao=mes&data=2026-11-26");
    d = await plus();
    expect(d.getByLabelText("Dia")).toHaveValue("2026-11-26");
    expect(d.getByLabelText("Sala")).toHaveValue("");
  });

  it("desligada: o '+' abre a busca de cliente, como antes, e some em dia passado", async () => {
    queries["schedulingConfig:getConfig"] = config(false);
    const first = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Marcar horário" }, TIMEOUT));
    expect(await screen.findByText("Digite o nome ou o telefone do cliente.", undefined, TIMEOUT)).toBeInTheDocument();
    expect(screen.getByText("seg, 23/11")).toBeInTheDocument();
    first.unmount();
    renderPage("?visao=dia&data=2026-11-20");
    await screen.findByRole("toolbar", { name: "Agenda" }, TIMEOUT);
    expect(screen.queryByRole("button", { name: "Marcar horário" })).toBeNull();
  });
});
