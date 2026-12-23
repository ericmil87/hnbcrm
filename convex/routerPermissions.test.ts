// @vitest-environment node
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  ROUTE_PERMISSIONS,
  PUBLIC_API_ROUTES,
  PERMISSION_DENIED_MESSAGE,
  READ_ONLY_KEY_DENIED_MESSAGE,
  requireRoutePermission,
  routeKey,
} from "./router";
import { isReadOnlyPermissions, presetPermissions } from "./lib/apiKeyModel";
import {
  DEFAULT_PERMISSIONS,
  getLevelsForCategory,
  type PermissionCategory,
  type Permissions,
} from "./lib/permissions";

/**
 * Guard de build do enforcement de permissão da API REST (v0.47): toda rota
 * `/api/v1/*` autenticada por `X-API-Key` precisa declarar a permissão exigida
 * em `ROUTE_PERMISSIONS` E chamar `requireRoutePermission` no handler. Rota
 * nova sem entrada no mapa (ou sem o gate) quebra a suíte — precedente de teste
 * que lê o fonte: `convex/secretScan.test.ts`.
 */

const ROUTER_PATH = path.join(__dirname, "router.ts");
const ROUTER_SOURCE = readFileSync(ROUTER_PATH, "utf8");

interface RegisteredRoute {
  method: string;
  path: string;
  key: string;
  /** Corpo da chamada `http.route({...})` — usado para inspecionar o handler. */
  block: string;
}

/** Extrai do fonte de `router.ts` todas as rotas registradas em `http.route`. */
function parseRegisteredRoutes(source: string): RegisteredRoute[] {
  const routes: RegisteredRoute[] = [];
  const marker = "http.route({";
  const starts: number[] = [];
  for (let i = source.indexOf(marker); i !== -1; i = source.indexOf(marker, i + 1)) {
    starts.push(i);
  }
  for (let i = 0; i < starts.length; i++) {
    const block = source.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : source.length);
    const header = /http\.route\(\{\s*path:\s*"([^"]+)",\s*method:\s*"([^"]+)"/.exec(block);
    if (!header) continue;
    const [, routePath, method] = header;
    routes.push({ method, path: routePath, key: routeKey(method, routePath), block });
  }
  return routes;
}

const REGISTERED = parseRegisteredRoutes(ROUTER_SOURCE);
/**
 * Rotas de negócio fora do preflight CORS: `/api/v1/*` (API key) e
 * `/api/onboarding/*` (onboarding v2, JWT do usuário com o MESMO gate
 * `requireRoutePermission` sobre as permissões do membro).
 */
const V1_ROUTES = REGISTERED.filter(
  (r) => (r.path.startsWith("/api/v1") || r.path.startsWith("/api/onboarding/")) && r.method !== "OPTIONS"
);
const PUBLIC_SET = new Set(PUBLIC_API_ROUTES);
const AUTHENTICATED = V1_ROUTES.filter((r) => !PUBLIC_SET.has(r.key));

/** Permissões de uma chave sem NENHUM acesso (todos os níveis em "none"). */
const NO_PERMISSIONS: Permissions = {
  leads: "none",
  contacts: "none",
  inbox: "none",
  tasks: "none",
  reports: "none",
  team: "none",
  settings: "none",
  auditLogs: "none",
  apiKeys: "none",
  campaigns: "none",
  agenda: "none",
  catalog: "none",
};

describe("completude do mapa rota → permissão", () => {
  test("o fonte do router foi parseado (sanidade do extrator)", () => {
    expect(REGISTERED.length).toBeGreaterThan(100);
    expect(V1_ROUTES.length).toBeGreaterThan(70);
    expect(AUTHENTICATED.length).toBeGreaterThan(60);
  });

  test("toda rota /api/v1 autenticada tem entrada em ROUTE_PERMISSIONS", () => {
    const semEntrada = AUTHENTICATED.filter((r) => !ROUTE_PERMISSIONS[r.key]).map((r) => r.key);
    expect(semEntrada).toEqual([]);
  });

  test("toda entrada de ROUTE_PERMISSIONS corresponde a uma rota registrada", () => {
    const registradas = new Set(V1_ROUTES.map((r) => r.key));
    const orfas = Object.keys(ROUTE_PERMISSIONS).filter((key) => !registradas.has(key));
    expect(orfas).toEqual([]);
  });

  test("toda rota autenticada chama requireRoutePermission com a própria chave", () => {
    const semGate = AUTHENTICATED.filter(
      (r) => !r.block.includes(`requireRoutePermission(`) ||
        !r.block.includes(`, "${r.method}", "${r.path}")`)
    ).map((r) => r.key);
    expect(semGate).toEqual([]);
  });

  test("as rotas públicas declaradas existem e não pedem chave de API", () => {
    const registradas = new Set(V1_ROUTES.map((r) => r.key));
    for (const key of PUBLIC_API_ROUTES) {
      expect(registradas.has(key), `rota pública inexistente: ${key}`).toBe(true);
    }
    const publicasComChave = V1_ROUTES.filter(
      (r) => PUBLIC_SET.has(r.key) && r.block.includes("authenticateApiKey(")
    ).map((r) => r.key);
    expect(publicasComChave).toEqual([]);
  });

  test("nenhum caminho registrado tem parâmetro (`:`): o router do Convex só casa caminho exato (E2E-3)", () => {
    // `/api/v1/files/:id` respondia 404 em texto puro para qualquer id: o `:id` só casa o texto literal.
    const comParametro = REGISTERED.filter((r) => r.path.includes(":")).map((r) => r.key);
    expect(comParametro).toEqual([]);
    const outros = [...ROUTER_SOURCE.matchAll(/(?:path|pathPrefix):\s*"([^"]*:[^"]*)"/g)].map((m) => m[1]);
    expect(outros).toEqual([]);
    expect(Object.keys(ROUTE_PERMISSIONS).filter((k) => k.includes(":"))).toEqual([]);
  });

  test("nenhuma rota ficou com o gate antigo denyDataOps", () => {
    const chamadas = ROUTER_SOURCE.match(/denyDataOps\s*\(/g) ?? [];
    expect(chamadas).toEqual([]);
  });
});

describe("validade dos pares categoria:nível", () => {
  const CATEGORIES: PermissionCategory[] = [
    "leads",
    "contacts",
    "inbox",
    "tasks",
    "reports",
    "team",
    "settings",
    "auditLogs",
    "apiKeys",
    "campaigns",
    "agenda",
    "catalog",
  ];

  test("toda categoria usada existe em lib/permissions", () => {
    for (const [key, required] of Object.entries(ROUTE_PERMISSIONS)) {
      if (required === "authenticated") continue;
      expect(CATEGORIES, `categoria inválida em ${key}`).toContain(required.category);
    }
  });

  test("todo nível usado pertence à hierarquia da sua categoria e não é \"none\"", () => {
    for (const [key, required] of Object.entries(ROUTE_PERMISSIONS)) {
      if (required === "authenticated") continue;
      const niveis = getLevelsForCategory(required.category);
      expect(niveis, `nível inválido em ${key}`).toContain(required.level);
      expect(required.level, `nível "none" não protege nada em ${key}`).not.toBe("none");
    }
  });

  test('"authenticated" (key válida basta) é restrito às rotas onde o app usa requireAuth puro', () => {
    const sentinela = Object.keys(ROUTE_PERMISSIONS)
      .filter((key) => ROUTE_PERMISSIONS[key] === "authenticated")
      .sort();
    // Feed de eventos (frente M): o gate da rota é só a chave; a permissão é POR ÁREA do evento, no handler
    // (`readableEventNames`), e nenhuma área legível = 403 (eventFeed.test.ts).
    expect(sentinela).toEqual([
      "GET /api/v1/events",
      "GET /api/v1/events/types",
      "GET /api/v1/me",
      "GET /api/v1/notifications/preferences",
      "GET /api/v1/team-members",
      "PUT /api/v1/notifications/preferences",
    ]);
  });
});

describe("sanidade dos mapeamentos-chave", () => {
  test("export e import exigem settings:manage (regra do plano v0.46)", () => {
    const dataOps = Object.keys(ROUTE_PERMISSIONS).filter((key) =>
      / \/api\/v1\/(exports|imports)/.test(key)
    );
    expect(dataOps).toHaveLength(12);
    for (const key of dataOps) {
      expect(ROUTE_PERMISSIONS[key], key).toEqual({ category: "settings", level: "manage" });
    }
  });

  test("a captura universal de lead exige o nível de criação do app (leads.createLead)", () => {
    expect(ROUTE_PERMISSIONS["POST /api/v1/inbound/lead"]).toEqual({
      category: "leads",
      level: "edit_own",
    });
  });

  test("rotas de compromissos internos usam a categoria agenda: leitura view_own, escrita edit", () => {
    const rotas = Object.keys(ROUTE_PERMISSIONS).filter((k) => k.includes("/api/v1/calendar/events"));
    expect(rotas).toHaveLength(8);
    for (const key of rotas) {
      expect(ROUTE_PERMISSIONS[key], key).toEqual({
        category: "agenda",
        level: key.startsWith("GET ") ? "view_own" : "edit",
      });
    }
  });

  test("rotas da agenda v2 (/scheduling): categoria agenda; leitura view_own, escrita edit, andamento do fechamento view_all", () => {
    const rotas = Object.keys(ROUTE_PERMISSIONS).filter((k) => k.includes("/api/v1/scheduling/"));
    expect(rotas).toHaveLength(17);
    for (const key of rotas) {
      const esperado = key === "GET /api/v1/scheduling/closures/get" ? "view_all" : key.startsWith("GET ") ? "view_own" : "edit";
      expect(ROUTE_PERMISSIONS[key], key).toEqual({ category: "agenda", level: esperado });
    }
    // sem `manage` na tabela: fechar a agenda inteira checa `manage` DENTRO do handler (e na internal)
    const dia = AUTHENTICATED.find((r) => r.key === "POST /api/v1/scheduling/resources/day")!;
    expect(dia.block).toContain('hasPermission(auth.permissions, "agenda", "manage")');
    const reabrir = AUTHENTICATED.find((r) => r.key === "POST /api/v1/scheduling/resources/reopen")!;
    expect(reabrir.block).toContain('hasPermission(auth.permissions, "agenda", "manage")');
  });

  test("escritas de agendamento só chamam as internal* da porta (nunca uma mutation pública nem escrita direta)", () => {
    const rotas = AUTHENTICATED.filter((r) => r.path.startsWith("/api/v1/scheduling/"));
    expect(rotas).toHaveLength(17);
    for (const r of rotas) {
      expect(r.block, r.key).not.toMatch(/\bapi\.scheduling/);
      expect(r.block, r.key).not.toMatch(/ctx\.db\./);
      for (const m of r.block.matchAll(/ctx\.run(?:Query|Mutation)\(\s*(internal|api)\.(\w+)\.(\w+)/g)) {
        expect(m[1], r.key).toBe("internal");
        expect(["schedulingRest", "schedulingMutations"], r.key).toContain(m[2]);
      }
    }
  });

  test("authenticateApiKey completa a chave legada (sem agenda) antes de qualquer checagem", () => {
    const bloco = ROUTER_SOURCE.slice(ROUTER_SOURCE.indexOf("async function authenticateApiKey"));
    // effectiveKeyPermissions = completeLegacyPermissions da chave, depois interseção com o membro.
    expect(bloco.slice(0, 1500)).toContain("effectiveKeyPermissions(teamMember, apiKeyRecord.permissions)");
  });

  test("P0-3: escritas exigem nível de escrita (leads edit_own, inbox reply, tasks edit_own); leituras de tarefa seguem view_own", () => {
    const expected: Record<string, { category: string; level: string }> = {
      "POST /api/v1/leads/update": { category: "leads", level: "edit_own" },
      "POST /api/v1/leads/move-stage": { category: "leads", level: "edit_own" },
      "POST /api/v1/leads/assign": { category: "leads", level: "edit_own" },
      "POST /api/v1/activities": { category: "leads", level: "edit_own" },
      "POST /api/v1/leads/handoff": { category: "inbox", level: "reply" },
      "POST /api/v1/conversations/send": { category: "inbox", level: "reply" },
      "POST /api/v1/groups/send": { category: "inbox", level: "reply" },
      "POST /api/v1/tasks/create": { category: "tasks", level: "edit_own" },
      "POST /api/v1/tasks/update": { category: "tasks", level: "edit_own" },
      "POST /api/v1/tasks/complete": { category: "tasks", level: "edit_own" },
      "POST /api/v1/tasks/delete": { category: "tasks", level: "edit_own" },
      "POST /api/v1/tasks/assign": { category: "tasks", level: "edit_own" },
      "POST /api/v1/tasks/snooze": { category: "tasks", level: "edit_own" },
      "POST /api/v1/tasks/bulk": { category: "tasks", level: "edit_own" },
      "POST /api/v1/tasks/comments/add": { category: "tasks", level: "edit_own" },
      "GET /api/v1/tasks": { category: "tasks", level: "view_own" },
      "GET /api/v1/tasks/comments": { category: "tasks", level: "view_own" },
    };
    for (const [key, level] of Object.entries(expected)) expect(ROUTE_PERMISSIONS[key], key).toEqual(level);
    expect(ROUTE_PERMISSIONS["GET /api/v1/me"]).toBe("authenticated");
  });

  test("apagar lead exige leads:full, como leads.deleteLead", () => {
    expect(ROUTE_PERMISSIONS["POST /api/v1/leads/delete"]).toEqual({
      category: "leads",
      level: "full",
    });
  });

  test("aceitar/rejeitar repasse exige inbox:reply, como handoffs.acceptHandoff", () => {
    expect(ROUTE_PERMISSIONS["POST /api/v1/handoffs/accept"]).toEqual({
      category: "inbox",
      level: "reply",
    });
    expect(ROUTE_PERMISSIONS["POST /api/v1/handoffs/reject"]).toEqual({
      category: "inbox",
      level: "reply",
    });
  });

  test("gravar arquivo exige leads:edit_own, como files.saveFile", () => {
    expect(ROUTE_PERMISSIONS["POST /api/v1/files"]).toEqual({
      category: "leads",
      level: "edit_own",
    });
  });

  test("auditoria exige auditLogs:view e o painel exige reports:view", () => {
    expect(ROUTE_PERMISSIONS["GET /api/v1/audit-logs"]).toEqual({
      category: "auditLogs",
      level: "view",
    });
    expect(ROUTE_PERMISSIONS["GET /api/v1/dashboard"]).toEqual({
      category: "reports",
      level: "view",
    });
  });
});

describe("comportamento do gate requireRoutePermission", () => {
  test("admin passa em todas as rotas mapeadas", () => {
    const negadas = Object.keys(ROUTE_PERMISSIONS).filter((key) => {
      const [method, routePath] = key.split(" ");
      return (
        requireRoutePermission({ permissions: DEFAULT_PERMISSIONS.admin }, method, routePath) !==
        null
      );
    });
    expect(negadas).toEqual([]);
  });

  test("chave sem permissão alguma recebe 403 com a mensagem padrão", async () => {
    const denied = requireRoutePermission(
      { permissions: NO_PERMISSIONS },
      "GET",
      "/api/v1/leads"
    );
    expect(denied).not.toBeNull();
    expect(denied!.status).toBe(403);
    expect(await denied!.json()).toEqual({ error: PERMISSION_DENIED_MESSAGE, code: 403 });
  });

  test('toda rota mapeada nega uma chave sem permissão alguma (exceto as "authenticated")', () => {
    const liberadas = Object.keys(ROUTE_PERMISSIONS)
      .filter((key) => {
        const [method, routePath] = key.split(" ");
        return requireRoutePermission({ permissions: NO_PERMISSIONS }, method, routePath) === null;
      })
      .sort();
    // Só as self-scoped/requireAuth-puro passam com key válida sem níveis.
    expect(liberadas).toEqual([
      "GET /api/v1/events", // filtra por área no handler; sem área legível = 403
      "GET /api/v1/events/types", // catálogo de nomes, sem dado da org
      "GET /api/v1/me",
      "GET /api/v1/notifications/preferences",
      "GET /api/v1/team-members",
    ]);
  });

  test("chave somente leitura: TODA rota mapeada que não é GET responde 403 (sem exceções), inclusive as \"authenticated\" (E2E-3)", async () => {
    // Exceções intencionais: nenhuma. Se um dia uma escrita precisar aceitar chave somente leitura, liste-a aqui com o motivo.
    const EXCECOES: Record<string, string> = {};
    const readOnly = presetPermissions("readOnly", { role: "admin" })!;
    expect(isReadOnlyPermissions(readOnly)).toBe(true);
    const escritas = Object.keys(ROUTE_PERMISSIONS).filter((k) => !k.startsWith("GET ") && !(k in EXCECOES));
    expect(escritas).toContain("PUT /api/v1/notifications/preferences");
    const liberadas = escritas.filter((key) => {
      const [method, routePath] = key.split(" ");
      return requireRoutePermission({ permissions: readOnly }, method, routePath) === null;
    });
    expect(liberadas).toEqual([]);
    const denied = requireRoutePermission({ permissions: readOnly }, "PUT", "/api/v1/notifications/preferences")!;
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: READ_ONLY_KEY_DENIED_MESSAGE, code: 403 });
    // As leituras seguem valendo para a mesma chave.
    for (const key of ["GET /api/v1/me", "GET /api/v1/notifications/preferences", "GET /api/v1/leads"]) {
      const [method, routePath] = key.split(" ");
      expect(requireRoutePermission({ permissions: readOnly }, method, routePath), key).toBeNull();
    }
    // Chave com UMA escrita qualquer não é somente leitura: o PUT self-scoped volta a passar.
    const attendance = presetPermissions("attendance", { role: "admin" })!;
    expect(requireRoutePermission({ permissions: attendance }, "PUT", "/api/v1/notifications/preferences")).toBeNull();
  });

  test("rota fora do mapa é negada (fail-closed)", () => {
    const denied = requireRoutePermission(
      { permissions: DEFAULT_PERMISSIONS.admin },
      "POST",
      "/api/v1/rota-que-nao-existe"
    );
    expect(denied).not.toBeNull();
    expect(denied!.status).toBe(403);
  });
});
