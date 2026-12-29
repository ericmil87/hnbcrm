import { describe, expect, it } from "vitest";
import { PROPOSAL_LABELS } from "../../convex/lib/copilotProposalState";
import schedOpsSource from "../../convex/lib/schedCopilotOps.ts?raw";
import {
  CONFLICT_CANCEL_PREFIX,
  PROPOSAL_ACTS,
  goneReason,
  keepsResult,
  proposalActOf,
  proposalTitle,
} from "./copilotProposal";

describe("proposalActOf", () => {
  it("toda ferramenta que gera proposta no servidor tem um ato", () => {
    expect(Object.keys(PROPOSAL_ACTS).sort()).toEqual([...PROPOSAL_LABELS.keys()].sort());
  });

  it("perigo só para o que apaga ou cancela", () => {
    const danger = Object.keys(PROPOSAL_ACTS).filter((tool) => proposalActOf(tool, "").danger);
    expect(danger.sort()).toEqual(["cancelAppointment", "cancelCampaign", "deleteLead", "rejectAppointment"]);
  });

  it("ferramenta desconhecida: Confirmar, neutro", () => {
    for (const tool of ["ferramentaNova", "toString"]) {
      expect(proposalActOf(tool, "x")).toEqual({ confirm: "Confirmar", dismiss: "Cancelar", danger: false });
    }
  });

  it("quem cancela algo não deixa dois botões com 'Cancelar'", () => {
    expect(proposalActOf("cancelCampaign", "")).toEqual({ confirm: "Cancelar campanha", dismiss: "Não cancelar", danger: true });
  });

  it("conflito da agenda: perigo só quando a solução é cancelar", () => {
    expect(schedOpsSource).toContain("`" + CONFLICT_CANCEL_PREFIX + "${who}");
    expect(proposalActOf("resolveAgendaConflict", `${CONFLICT_CANCEL_PREFIX}Marta.`)).toMatchObject({ confirm: "Cancelar horário", danger: true });
    expect(proposalActOf("resolveAgendaConflict", "Resolver o conflito de Marta remarcando.")).toMatchObject({ confirm: "Resolver", danger: false });
  });
});

describe("goneReason", () => {
  const at = 1_000_000;
  it("antes da validade: resolvida em outro lugar, nada a dizer", () => expect(goneReason(at, at - 10_000)).toBeNull());
  it("na validade: venceu", () => {
    expect(goneReason(at, at)).toBe("expired");
    expect(goneReason(at, at + 5_000)).toBe("expired");
  });
  it("muito depois (aparelho dormindo): não dá para afirmar que venceu", () => expect(goneReason(at, at + 600_000)).toBe("closed"));
});

describe("keepsResult", () => {
  it("uma linha curta vai para o aviso rápido", () => expect(keepsResult("sendCustomerReply", "Mensagem enviada.")).toBe(false));
  it("várias linhas, texto longo ou lote ficam na tela", () => {
    expect(keepsResult("sendCustomerReply", "a\nb")).toBe(true);
    expect(keepsResult("sendCustomerReply", "a".repeat(81))).toBe(true);
    expect(keepsResult("moveLeadsBatch", "1 lead movido, 1 pulado")).toBe(true);
  });
});

it("proposalTitle é a primeira linha", () => expect(proposalTitle("Mover 2 leads\nMotivo\n\n1. Marta")).toBe("Mover 2 leads"));
