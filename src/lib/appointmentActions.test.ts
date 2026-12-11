import { describe, expect, it, vi } from "vitest";
import { ALL_STATUSES, canTransition } from "../../convex/lib/schedStatus";
import { UNDO_BOOKING_REASON } from "../../convex/lib/schedConstants";
import { actionLabel, appointmentSummary, isFutureDay, rescheduleLinkOf, isProposalExpired, appointmentHistory, availableActions, detailBarLayout, STATUS_TARGET, type DetailAction } from "./appointmentActions";

const NOW = 1_000_000;
const ctx = (status: string, over = {}) => ({ status, canEdit: true, startTime: NOW + 3_600_000, now: NOW, ...over });

describe("availableActions", () => {
  it("quem só vê não recebe ação nenhuma", () => {
    for (const s of ALL_STATUSES) expect(availableActions(ctx(s, { canEdit: false }))).toEqual({ status: [], other: [] });
  });
  it("aguardando aprovação: aprovar e recusar", () => {
    const a = availableActions(ctx("pending_approval"));
    expect(a.status).toEqual(["approve", "decline"]);
    expect(a.other).toEqual(["reschedule"]);
  });
  it("proposta vencida (início já passou): sem aprovar, só recusar ou marcar de novo", () => {
    const a = availableActions(ctx("pending_approval", { startTime: NOW - 1 }));
    expect(a.status).toEqual(["decline", "rebook"]);
    expect(a.other).toEqual([]);
    expect(isProposalExpired("pending_approval", NOW - 1, NOW)).toBe(true);
    expect(isProposalExpired("pending_approval", NOW + 1, NOW)).toBe(false);
    expect(isProposalExpired("scheduled", NOW - 1, NOW)).toBe(false);
  });
  it("marca proposal_expired do servidor vence a proposta mesmo com horário futuro; nunca aprova nem remarca", () => {
    const a = availableActions(ctx("pending_approval", { needsAttentionCode: "proposal_expired" }));
    expect(a).toEqual({ status: ["decline", "rebook"], other: [] });
    expect(isProposalExpired("pending_approval", NOW + 1, NOW, "proposal_expired")).toBe(true);
    expect(isProposalExpired("pending_approval", NOW + 1, NOW, "no_resource")).toBe(false);
    expect(isProposalExpired("scheduled", NOW + 1, NOW, "proposal_expired")).toBe(false);
  });
  it("só proposta vencida oferece marcar de novo", () => {
    for (const s of ALL_STATUSES) expect(availableActions(ctx(s)).status, s).not.toContain("rebook");
    expect(actionLabel("rebook")).toBe("Marcar de novo");
  });
  it("desfazer some quando o servidor disse que não há o que desfazer", () => {
    expect(availableActions(ctx("cancelled", { undoUnavailable: true })).other).toEqual([]);
  });
  it("proposta de remarcação não oferece remarcar", () => {
    expect(availableActions(ctx("pending_approval", { isRescheduleProposal: true })).other).toEqual([]);
  });
  it("marcado: confirmar, chegou, atendido; faltou só depois do início", () => {
    expect(availableActions(ctx("scheduled")).status).toEqual(["confirm", "checkIn", "complete"]);
    expect(availableActions(ctx("scheduled", { startTime: NOW - 1 })).status).toContain("noShow");
    expect(availableActions(ctx("scheduled")).other).toEqual(["reschedule", "swap", "cancel"]);
  });
  it("confirmado não oferece confirmar de novo", () => {
    expect(availableActions(ctx("confirmed")).status).not.toContain("confirm");
  });
  it("chegou: só atendido; atendido: só desfazer", () => {
    expect(availableActions(ctx("checked_in")).status).toEqual(["complete"]);
    expect(availableActions(ctx("completed"))).toEqual({ status: [], other: ["undo"] });
  });
  it("faltou e cancelado só desfazem; remarcado não tem desfazer", () => {
    expect(availableActions(ctx("no_show")).other).toEqual(["undo"]);
    expect(availableActions(ctx("cancelled")).other).toEqual(["undo"]);
    expect(availableActions(ctx("rescheduled"))).toEqual({ status: [], other: [] });
  });
  it("tudo que oferecemos como mudança de status o servidor aceita para a equipe", () => {
    for (const s of ALL_STATUSES) {
      const startTime = NOW - 1;
      const { status } = availableActions(ctx(s, { startTime }));
      for (const action of status as DetailAction[]) {
        const to = STATUS_TARGET[action];
        if (action === "decline" || action === "rebook") continue; // recusar = cancelar (outra porta); marcar de novo abre o fluxo de marcar
        expect(to, action).toBeDefined();
        expect(canTransition(s, to!, "staff", NOW, startTime), `${s} -> ${to}`).toBe(true);
      }
    }
  });
  it("sem lugar: sem aprovar/confirmar/chegou; resolver, trocar, remarcar ou cancelar", () => {
    expect(availableActions(ctx("pending_approval", { unallocated: true }))).toEqual({ status: ["decline"], other: ["reschedule"] });
    expect(availableActions(ctx("scheduled", { unallocated: true }))).toEqual({ status: [], other: ["reschedule", "swap", "cancel"] });
    expect(availableActions(ctx("checked_in", { unallocated: true })).status).toEqual(["complete"]);
  });
  it("sem lugar e o horário já começou: Atendido e Faltou continuam (fecham o conflito, como na fila sem desfecho)", () => {
    for (const s of ["scheduled", "confirmed"]) {
      const a = availableActions(ctx(s, { unallocated: true, startTime: NOW - 1 }));
      expect(a.status, s).toEqual(["complete", "noShow"]);
      expect(a.status).not.toContain("confirm");
      expect(a.status).not.toContain("checkIn");
    }
  });
  it("pedido de grupo com irmão sem lugar: não oferece Aprovar (o servidor recusa o grupo todo)", () => {
    expect(availableActions(ctx("pending_approval", { partyNeedsResolve: true })).status).toEqual(["decline"]);
    expect(availableActions(ctx("scheduled", { partyNeedsResolve: true })).status).toEqual(["confirm", "checkIn", "complete"]);
  });
  it("no_resource (resolvido por fora): o servidor aceita, então segue o fluxo normal", () => {
    const c = { unallocated: true, needsAttentionCode: "no_resource" };
    expect(availableActions(ctx("pending_approval", c)).status).toEqual(["approve", "decline"]);
    expect(availableActions(ctx("scheduled", c)).status).toEqual(["confirm", "checkIn", "complete"]);
  });
  it("rótulos em PT-BR", () => {
    expect(actionLabel("decline")).toBe("Recusar proposta");
    expect(actionLabel("checkIn")).toBe("Chegou");
  });
});

describe("appointmentHistory", () => {
  it("ordem cronológica, origem e motivo do cancelamento", () => {
    const h = appointmentHistory({ origin: "ai", createdAt: 10, approvedAt: 20, cancelledAt: 30, cancelReason: " cliente viajou " });
    expect(h.map((e) => e.label)).toEqual(["Marcado (IA)", "Aprovado", "Cancelado. Motivo: cliente viajou"]);
  });
  it("só a criação quando nada mais aconteceu; máximo de 6", () => {
    expect(appointmentHistory({ origin: "staff", createdAt: 1 })).toHaveLength(1);
    const all = appointmentHistory({ origin: "staff", createdAt: 1, approvedAt: 2, clientConfirmedAt: 3, checkedInAt: 4, completedAt: 5, noShowAt: 6, cancelledAt: 7 });
    expect(all).toHaveLength(6);
    expect(all[0].at).toBe(2);
  });
});

describe("appointmentHistory com quem fez (A3d)", () => {
  it("criação com o nome de quem marcou; cai na origem quando não há nome", () => {
    expect(appointmentHistory({ origin: "ai", createdAt: 1, createdByName: " Ana " })[0].label).toBe("Marcado por Ana");
    expect(appointmentHistory({ origin: "ai", createdAt: 1, createdByName: "IA" })[0].label).toBe("Marcado por IA");
    expect(appointmentHistory({ origin: "ai", createdAt: 1 })[0].label).toBe("Marcado (IA)");
  });
  it("cada mudança de status leva o ator da auditoria; sem ator, o texto de antes", () => {
    const h = appointmentHistory({
      origin: "staff", createdAt: 1, approvedAt: 2, checkedInAt: 3, completedAt: 4, cancelledAt: 5, cancelReason: "viagem",
      statusActors: [
        { status: "scheduled", at: 2, actorName: "Bia" },
        { status: "completed", at: 4, actorName: "Ana" },
        { status: "cancelled", at: 5, actorName: "Link público" },
      ],
    });
    expect(h.map((e) => e.label)).toEqual([
      "Marcado (Equipe)",
      "Aprovado por Bia",
      "Chegou",
      "Atendimento concluído por Ana",
      "Cancelado por Link público. Motivo: viagem",
    ]);
  });
  it("ignora o 'Desfazer' ao procurar o ator e usa o último ato do status", () => {
    const h = appointmentHistory({
      origin: "staff", createdAt: 1, completedAt: 9,
      statusActors: [
        { status: "completed", at: 3, actorName: "Ana" },
        { status: "completed", at: 5, actorName: "Zé", undo: true },
        { status: "completed", at: 9, actorName: "Bia" },
      ],
    });
    expect(h[1].label).toBe("Atendimento concluído por Bia");
  });
});

import { detailPanelTitle } from "./appointmentActions";

describe("título do painel do agendamento segue a situação", () => {
  const T0 = Date.UTC(2026, 10, 24, 14, 0);
  const a = (status: string, extra: Record<string, unknown> = {}) => ({ status, startTime: T0 + 3_600_000, ...extra });
  it("cada status tem o seu título (nunca 'Horário marcado' para atendido, faltou ou cancelado)", () => {
    expect(detailPanelTitle(a("pending_approval"), T0)).toBe("Pedido aguardando aprovação");
    expect(detailPanelTitle(a("scheduled"), T0)).toBe("Horário marcado");
    expect(detailPanelTitle(a("confirmed"), T0)).toBe("Horário confirmado");
    expect(detailPanelTitle(a("checked_in"), T0)).toBe("Cliente chegou");
    expect(detailPanelTitle(a("completed"), T0)).toBe("Atendido");
    expect(detailPanelTitle(a("no_show"), T0)).toBe("Faltou");
    expect(detailPanelTitle(a("cancelled"), T0)).toBe("Cancelado");
    expect(detailPanelTitle(a("rescheduled"), T0)).toBe("Remarcado");
  });
  it("todo status do servidor tem título próprio", () => {
    const generic = detailPanelTitle(null, T0);
    for (const s of ALL_STATUSES) if (s !== "scheduled") expect(detailPanelTitle(a(s), T0)).not.toBe(generic);
  });
  it("proposta vencida, carregando e status desconhecido", () => {
    expect(detailPanelTitle(a("pending_approval", { startTime: T0 - 1 }), T0)).toBe("Proposta vencida");
    expect(detailPanelTitle(a("pending_approval", { needsAttention: { code: "proposal_expired" } }), T0)).toBe("Proposta vencida");
    expect(detailPanelTitle(undefined, T0)).toBe("Horário marcado");
    expect(detailPanelTitle(a("novo_status"), T0)).toBe("Horário marcado");
  });
});

describe("horário de um dia futuro", () => {
  it("scheduled/confirmed: só Confirmar (e Faltou nunca); Chegou e Atendido ficam para o dia", () => {
    expect(availableActions(ctx("scheduled", { futureDay: true })).status).toEqual(["confirm"]);
    expect(availableActions(ctx("confirmed", { futureDay: true })).status).toEqual([]);
    expect(availableActions(ctx("confirmed", { futureDay: true })).other).toContain("reschedule");
  });
  it("hoje e passado continuam com Chegou e Atendido", () => {
    expect(availableActions(ctx("scheduled", { futureDay: false })).status).toEqual(["confirm", "checkIn", "complete"]);
    expect(availableActions(ctx("confirmed")).status).toEqual(["checkIn", "complete"]);
  });
  it("isFutureDay compara datas locais", () => {
    expect(isFutureDay("2030-05-02", "2030-05-01")).toBe(true);
    expect(isFutureDay("2030-05-01", "2030-05-01")).toBe(false);
    expect(isFutureDay("2030-04-30", "2030-05-01")).toBe(false);
  });
});

describe("rescheduleLinkOf", () => {
  const start = Date.UTC(2030, 4, 2, 17, 0); // 14:00 em São Paulo
  it("antigo: 'Remarcado para ...' abre o novo", () => {
    const open = vi.fn();
    const link = rescheduleLinkOf("to", "n1", { startTime: start }, "America/Sao_Paulo", open);
    expect(link?.text).toMatch(/^Remarcado para .*14:00$/);
    link?.onOpen?.();
    expect(open).toHaveBeenCalledWith("n1");
  });
  it("novo: 'Remarcado de ...' abre o antigo", () => {
    const open = vi.fn();
    const link = rescheduleLinkOf("from", "o1", { startTime: start }, "America/Sao_Paulo", open);
    expect(link?.text).toMatch(/^Remarcado de /);
    link?.onOpen?.();
    expect(open).toHaveBeenCalledWith("o1");
  });
  it("sem o outro lado carregado, sem acesso ou sem id: nada; sem abrir: só texto", () => {
    expect(rescheduleLinkOf("to", "n1", undefined, "UTC")).toBeUndefined();
    expect(rescheduleLinkOf("to", "n1", null, "UTC")).toBeUndefined();
    expect(rescheduleLinkOf("to", undefined, { startTime: start }, "UTC")).toBeUndefined();
    expect(rescheduleLinkOf("to", "n1", { startTime: start }, "UTC")?.onOpen).toBeUndefined();
  });
});

describe("appointmentSummary e motivo de remarcação desfeita", () => {
  it("quem, serviço, dia e hora", () => {
    const start = Date.UTC(2030, 4, 2, 17, 0);
    expect(appointmentSummary({ contactName: "Maria", serviceName: "Sessão", startTime: start }, "America/Sao_Paulo")).toMatch(/^Maria · Sessão · .* às 14:00$/);
    expect(appointmentSummary({ guestName: "Ana", startTime: start }, "America/Sao_Paulo")).toMatch(/^Ana · .* às 14:00$/);
  });
  it("cancelado por 'Desfeito ao marcar' num horário vindo de remarcação diz 'remarcação desfeita'", () => {
    const base = { origin: "staff", createdAt: 1, cancelledAt: 5, cancelReason: UNDO_BOOKING_REASON };
    const novo = appointmentHistory({ ...base, rescheduledFromId: "velho" }).map((e) => e.label).join("|");
    expect(novo).toContain("remarcação desfeita");
    expect(novo).not.toContain("ao marcar");
    const marcado = appointmentHistory(base).map((e) => e.label).join("|");
    expect(marcado).toContain(UNDO_BOOKING_REASON);
  });
});

describe("detailBarLayout (barra do detalhe no celular)", () => {
  const variants = [{}, { startTime: NOW - 1 }, { startTime: NOW + 30 * 3_600_000, futureDay: true }, { unallocated: true }, { partyNeedsResolve: true }, { isRescheduleProposal: true }, { needsAttentionCode: "proposal_expired" }];
  it("toda ação oferecida aparece UMA vez (botão ou menu) e a barra tem no máximo 2 botões de texto", () => {
    for (const s of ALL_STATUSES) {
      for (const v of variants) {
        const actions = availableActions(ctx(s, v));
        const bar = detailBarLayout(actions, v.startTime === NOW - 1 && s === "pending_approval");
        const shown = [bar.primary, bar.secondary, ...bar.menu].filter(Boolean);
        expect(shown.slice().sort(), `${s} ${JSON.stringify(v)}`).toEqual([...actions.status, ...actions.other].sort());
      }
    }
  });
  it("Remarcar fica visível; Cancelar é o primeiro item do menu", () => {
    const bar = detailBarLayout(availableActions(ctx("confirmed")));
    expect(bar.secondary).toBe("reschedule");
    expect(bar.menu[0]).toBe("cancel");
    expect(bar.menu).not.toContain("reschedule");
  });
  it("destaque: Chegou no dia, Confirmar antes do dia, Aprovar na proposta, Recusar quando vencida", () => {
    expect(detailBarLayout(availableActions(ctx("scheduled"))).primary).toBe("checkIn");
    expect(detailBarLayout(availableActions(ctx("scheduled", { futureDay: true }))).primary).toBe("confirm");
    expect(detailBarLayout(availableActions(ctx("checked_in"))).primary).toBe("complete");
    expect(detailBarLayout(availableActions(ctx("pending_approval"))).primary).toBe("approve");
    const expired = detailBarLayout(availableActions(ctx("pending_approval", { startTime: NOW - 1 })), true);
    expect([expired.primary, expired.secondary, expired.menu]).toEqual(["decline", "rebook", []]);
  });
});
