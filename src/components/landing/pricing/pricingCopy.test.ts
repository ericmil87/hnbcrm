import { describe, expect, it } from "vitest";
import { SERVICES } from "../../../../convex/lib/plans";
import { serviceName } from "./pricingCopy";

describe("serviceName", () => {
  it("em português é o rótulo do catálogo", () => {
    expect(serviceName("express")).toBe(SERVICES.implantacao.express.label);
    expect(serviceName("completa")).toBe(SERVICES.implantacao.completa.label);
    expect(serviceName("empresa")).toBe(SERVICES.implantacao.empresa.label);
    expect(serviceName("consultoria")).toBe(SERVICES.consultoria.label);
  });
});
