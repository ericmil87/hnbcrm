import { describe, expect, it } from "vitest";
import { bookingSheetGate } from "./bookingSheetGate";

const base = { permissionsLoading: false, canEdit: true };

describe("bookingSheetGate", () => {
  it("carregando: permissão ou configuração ainda não chegou", () => {
    expect(bookingSheetGate({ ...base, permissionsLoading: true, config: undefined })).toBe("loading");
    expect(bookingSheetGate({ ...base, config: undefined })).toBe("loading");
  });
  it("sem permissão: config nula ou sem agenda:edit, nunca 'sem serviços'", () => {
    expect(bookingSheetGate({ ...base, config: null })).toBe("no_permission");
    expect(bookingSheetGate({ ...base, canEdit: false, config: { services: [] } })).toBe("no_permission");
  });
  it("agenda desligada na organização: estado próprio, não 'sem serviços'", () => {
    expect(bookingSheetGate({ ...base, config: { enabled: false, services: [] } })).toBe("disabled");
  });
  it("sem serviços ativos", () => {
    expect(bookingSheetGate({ ...base, config: { services: [] } })).toBe("no_services");
    expect(bookingSheetGate({ ...base, config: { services: [{ active: false }] } })).toBe("no_services");
  });
  it("pronto com ao menos um serviço ativo", () => {
    expect(bookingSheetGate({ ...base, config: { services: [{ active: true }] } })).toBe("ready");
  });
});
