import { describe, expect, it } from "vitest";
import { AI_AND_LINK_CAN, AI_AND_LINK_OFFER, AI_AND_LINK_SHOW, AI_AND_LINK_TEXT, AI_AND_LINK_USE, CLIENT_SELF_SERVICE_READY, aiAndLinkVerb } from "./agendaClientSelfService";

describe("concordância de 'a IA' / 'a IA e o link público'", () => {
  it("as duas variantes concordam sujeito e verbo", () => {
    expect(aiAndLinkVerb(false, "podem", "pode")).toBe("pode");
    expect(aiAndLinkVerb(true, "podem", "pode")).toBe("podem");
  });
  it("com o estado atual, a frase montada concorda", () => {
    const plural = CLIENT_SELF_SERVICE_READY;
    expect(AI_AND_LINK_TEXT).toBe(plural ? "a IA e o link público" : "a IA");
    expect(AI_AND_LINK_CAN).toBe(plural ? "podem" : "pode");
    expect(AI_AND_LINK_OFFER).toBe(plural ? "oferecem" : "oferece");
    expect(AI_AND_LINK_SHOW).toBe(plural ? "mostram" : "mostra");
    expect(AI_AND_LINK_USE).toBe(plural ? "usam" : "usa");
  });
});
