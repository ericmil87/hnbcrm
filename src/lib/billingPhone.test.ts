import { describe, expect, it } from "vitest";
import { billingPhoneError, formatBrPhone, isValidBillingPhone, phoneDigits } from "./billingPhone";

describe("celular dos dados de cobrança", () => {
  it("máscara enquanto digita", () => {
    expect(formatBrPhone("")).toBe("");
    expect(formatBrPhone("1")).toBe("(1");
    expect(formatBrPhone("11")).toBe("(11");
    expect(formatBrPhone("119")).toBe("(11) 9");
    expect(formatBrPhone("11912345")).toBe("(11) 91234-5");
    expect(formatBrPhone("11912345678")).toBe("(11) 91234-5678");
    expect(formatBrPhone("119123456789999")).toBe("(11) 91234-5678");
  });
  it("tira o DDI 55 colado", () => {
    expect(phoneDigits("+55 (11) 91234-5678")).toBe("11912345678");
    expect(phoneDigits("11912345678")).toBe("11912345678");
  });
  it("validação de celular BR", () => {
    expect(isValidBillingPhone("(11) 91234-5678")).toBe(true);
    expect(isValidBillingPhone("(11) 1234-5678")).toBe(false);
    expect(isValidBillingPhone("(00) 91234-5678")).toBe(false);
  });
  it("erro: obrigatório no cartão, opcional no resto, inválido sempre", () => {
    expect(billingPhoneError("", true)).toMatch(/Informe o celular/);
    expect(billingPhoneError("", false)).toBeUndefined();
    expect(billingPhoneError("(11) 1234", false)).toMatch(/inválido/);
    expect(billingPhoneError("(11) 91234-5678", true)).toBeUndefined();
  });
});
