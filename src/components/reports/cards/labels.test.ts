import { describe, expect, it } from "vitest";
import { resolveLabels } from "../../../../convex/lib/orgLabels";
import { customCardName } from "./labels";

const realEstate = resolveLabels({ industry: "imobiliaria", locale: "pt-BR" });

describe("nome do cartão criado", () => {
  it("junta as escolhas com as palavras da conta", () => {
    expect(customCardName({ metric: "sales", splitBy: "custom_field" }, realEstate, "Tipo de imóvel")).toBe("Vendas por tipo de imóvel");
    expect(customCardName({ metric: "lost_leads", splitBy: "member" }, realEstate, undefined)).toBe("Leads perdidos por corretor");
    expect(customCardName({ metric: "new_leads", splitBy: "total" }, realEstate, undefined)).toBe("Leads novos");
    const hotel = resolveLabels({ industry: "hotelaria", locale: "pt-BR" });
    expect(customCardName({ metric: "sales", splitBy: "source" }, hotel, undefined)).toBe("Reservas por origem");
  });

  it("sigla e marca não perdem a maiúscula", () => {
    for (const name of ["CNPJ", "WhatsApp"]) expect(customCardName({ metric: "sales", splitBy: "custom_field" }, realEstate, name)).toBe(`Vendas por ${name}`);
  });
});
