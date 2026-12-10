import { describe, expect, it } from "vitest";
import { PRESENCE_AREAS } from "../../convex/lib/platformPresence";
import { presenceAreaForPath } from "./presenceArea";

describe("presenceAreaForPath", () => {
  it("maps each app tab to its allowlisted key", () => {
    expect(presenceAreaForPath("/app/painel")).toBe("painel");
    expect(presenceAreaForPath("/app/entrada")).toBe("entrada");
    expect(presenceAreaForPath("/app/formularios/abc/submissoes")).toBe("formularios");
    expect(presenceAreaForPath("/app/configuracoes")).toBe("configuracoes");
    expect(presenceAreaForPath("/app/configuracao-inicial")).toBe("configuracao-inicial");
  });
  it("sends every /admin screen as admin", () => {
    expect(presenceAreaForPath("/admin")).toBe("admin");
    expect(presenceAreaForPath("/admin/empresas/abc")).toBe("admin");
    expect(presenceAreaForPath("/admin/suporte")).toBe("admin");
  });
  it("sends unknown screens as outro", () => {
    expect(presenceAreaForPath("/app/abrir")).toBe("outro");
    expect(presenceAreaForPath("/app")).toBe("outro");
    expect(presenceAreaForPath("/qualquer")).toBe("outro");
    expect(presenceAreaForPath("/")).toBe("outro");
  });
  it("never yields a key outside the allowlist", () => {
    for (const p of ["/app/x", "/admin/y", "/comecar", "/", "/app/painel?lead=1"]) {
      expect(PRESENCE_AREAS).toContain(presenceAreaForPath(p));
    }
  });
});
