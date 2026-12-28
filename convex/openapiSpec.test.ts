// @vitest-environment node
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { OPENAPI_SPEC } from "./openapiSpec";
import { SCHEDULING_WEBHOOK_EVENTS } from "./openapiScheduling";
import { ROUTE_PERMISSIONS } from "./router";
import { CATALOG_LINE_KEYS, CATALOG_LIST_PARAMS, CATALOG_WRITE_KEYS } from "./lib/catalogRestHttp";
import { WEBHOOK_EVENTS } from "./lib/webhookEvents";
import { LLMS_FULL_TXT } from "./llmsTxt";

// A spec é servida como TEXTO em GET /api/v1/openapi.json. Uma aspa escapada (`\"`) dentro do
// template literal vira aspa crua no JSON e quebra TODO cliente OpenAPI (aconteceu na v0.65:
// a descrição do reject de handoff ficou inválida até a v0.69 sem ninguém notar).
describe("openapiSpec", () => {
  test("OPENAPI_SPEC é JSON válido com paths", () => {
    const spec = JSON.parse(OPENAPI_SPEC);
    expect(spec.openapi ?? spec.swagger).toBeTruthy();
    expect(Object.keys(spec.paths ?? {}).length).toBeGreaterThan(10);
  });
});

// Agenda v2 (I1): a spec das rotas /api/v1/scheduling/* tem de casar com `ROUTE_PERMISSIONS` e com a porta de webhooks.
describe("openapiSpec: agenda v2", () => {
  const spec = JSON.parse(OPENAPI_SPEC);
  const operations = Object.entries(spec.paths as Record<string, Record<string, any>>)
    .filter(([p]) => p.startsWith("/api/v1/scheduling/"))
    .flatMap(([p, methods]) => Object.entries(methods).map(([method, o]) => ({ key: `${method.toUpperCase()} ${p}`, op: o })));

  test("toda operação /scheduling tem entrada em ROUTE_PERMISSIONS (e vice-versa), citada na descrição", () => {
    const scheduling = Object.keys(ROUTE_PERMISSIONS).filter((k) => k.includes("/api/v1/scheduling/")).sort();
    expect(operations.map((o) => o.key).sort()).toEqual(scheduling);
    for (const { key, op } of operations) {
      const perm = ROUTE_PERMISSIONS[key];
      if (perm === "authenticated") throw new Error(key);
      expect(op.description, key).toContain(`agenda: ${perm.level}`);
      expect(op.operationId, key).toBeTruthy();
    }
  });

  test("operationId único na spec inteira", () => {
    const ids: string[] = [];
    for (const methods of Object.values(spec.paths as Record<string, Record<string, any>>)) {
      for (const o of Object.values(methods)) if (o.operationId) ids.push(o.operationId);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("todo $ref aponta para um schema ou resposta que existe", () => {
    const text = OPENAPI_SPEC;
    for (const m of text.matchAll(/"\$ref": "#\/components\/(schemas|responses)\/(\w+)"/g)) {
      expect(spec.components[m[1]][m[2]], m[0]).toBeDefined();
    }
  });

  test("escritas documentam 409 estruturado; marcar documenta a idempotência", () => {
    const book = spec.paths["/api/v1/scheduling/appointments/book"].post;
    expect(book.responses["409"]).toBeDefined();
    expect(book.description).toMatch(/Idempotency-Key/);
    expect(book.parameters[0].name).toBe("Idempotency-Key");
    const err = spec.components.schemas.SchedRulesError.properties;
    expect(Object.keys(err).sort()).toEqual(["alternatives", "code", "error", "violations"]);
    expect(Object.keys(spec.components.schemas.SchedViolation.properties).sort()).toEqual(["code", "message", "severity"]);
    expect(spec.components.schemas.Slot.properties.reasonCodes).toBeDefined();
  });

  test("os eventos de webhook documentados são EXATAMENTE os que a porta emite", () => {
    const portSources = ["lib/schedBookingEffects.ts", "lib/schedBookingOps.ts", "lib/schedExceptionOps.ts"].map((f) => readFileSync(path.join(__dirname, f), "utf8")).join("\n");
    const typeBlock = /export type AppointmentWebhookEvent =([\s\S]*?);\n/.exec(readFileSync(path.join(__dirname, "lib/schedBookingEffects.ts"), "utf8"))![1];
    const emitted = [...typeBlock.matchAll(/"(appointment\.[a-z_]+)"/g)].map((m) => m[1]).sort();
    // `appointment.customer_notice_failed` (frente M) sai do aviso ao cliente, não da porta da agenda: vem do catálogo.
    const portDocumented = Object.keys(spec.webhooks).filter((k) => k.startsWith("appointment.") && k !== "appointment.customer_notice_failed");
    expect(portDocumented.sort()).toEqual(emitted);
    expect(SCHEDULING_WEBHOOK_EVENTS.slice().sort()).toEqual(emitted);
    // nenhum evento `appointment.*` fora da lista tipada é emitido por string solta
    const loose = [...portSources.matchAll(/event: "(appointment\.[a-z_]+)"/g)].map((m) => m[1]);
    for (const e of loose) expect(emitted).toContain(e);
  });
});

// Webhooks de agenda: a lista documentada (tela de desenvolvedores e llms-full) tem de conter os dois grupos. Desde a
// frente M a inscrição é validada pelo catálogo único (`lib/webhookEvents.ts`) e a documentação sai dele.
describe("webhooks assináveis: calendar_event.* e appointment.*", () => {
  const read = (rel: string) => readFileSync(path.join(__dirname, rel), "utf8");
  const emitted = [
    ...[...read("lib/calendarCore.ts").matchAll(/event: "(calendar_event\.[a-z_]+)"/g)].map((m) => m[1]),
    ...SCHEDULING_WEBHOOK_EVENTS,
  ];
  test("os eventos emitidos estão no catálogo, que a página de desenvolvedores e o llms-full leem", () => {
    // A página e o llms-full não listam nomes à mão desde a frente M: geram a lista do catálogo.
    const page = read("../src/pages/DevelopersPage.tsx");
    expect(page).toMatch(/from "\.\.\/\.\.\/convex\/lib\/webhookEvents"/);
    expect(page).toContain("WEBHOOK_EVENTS.filter((e) => e.area === area)");
    const catalog = new Set<string>(WEBHOOK_EVENTS.map((e) => e.name));
    expect(new Set(emitted).size).toBeGreaterThanOrEqual(16);
    for (const e of new Set(emitted)) {
      expect(catalog.has(e), `catálogo sem ${e}`).toBe(true);
      expect(LLMS_FULL_TXT, `llms-full sem ${e}`).toContain(`| ${e} |`);
    }
  });
  test("a inscrição aceita os nomes do catálogo ou * e casa por igualdade", () => {
    expect(read("webhooks.ts")).toMatch(/events: v\.array\(v\.string\(\)\)/);
    expect(read("webhooks.ts")).toContain("assertSubscribableEvents(");
    // "*" casa tudo, menos os eventos opt-in (volume alto), que só chegam pelo nome.
    expect(read("lib/webhookDispatch.ts")).toContain('w.events.includes(event) || (w.events.includes("*") && !isOptInEvent(event))');
  });
});

// Frente M: a spec documenta o catálogo inteiro, as rotas do feed e os parâmetros da sincronização.
describe("openapiSpec: eventos e sincronização", () => {
  const spec = JSON.parse(OPENAPI_SPEC);
  test("webhooks da spec = catálogo único", () => {
    expect(Object.keys(spec.webhooks).sort()).toEqual(WEBHOOK_EVENTS.map((e) => e.name).sort());
  });
  test("rotas /events existem na spec e em ROUTE_PERMISSIONS", () => {
    for (const p of ["/api/v1/events", "/api/v1/events/types"]) {
      expect(spec.paths[p]?.get?.operationId, p).toBeTruthy();
      expect(ROUTE_PERMISSIONS[`GET ${p}`], p).toBe("authenticated");
    }
    expect(spec.paths["/api/v1/events"].get.responses["409"]).toBeDefined();
  });
  test("updatedSince nas quatro listas e since/conversationId/leadId em /handoffs", () => {
    for (const p of ["/api/v1/leads", "/api/v1/contacts", "/api/v1/conversations", "/api/v1/tasks"]) {
      expect(spec.paths[p].get.parameters.map((x: any) => x.name), p).toContain("updatedSince");
    }
    expect(spec.paths["/api/v1/handoffs"].get.parameters.map((x: any) => x.name)).toEqual(
      expect.arrayContaining(["since", "conversationId", "leadId"])
    );
  });
});

describe("spec do Catálogo", () => {
  const spec = JSON.parse(OPENAPI_SPEC) as any;
  const operations = Object.entries(spec.paths as Record<string, Record<string, any>>)
    .filter(([path]) => path.startsWith("/api/v1/catalog/"))
    .flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({ key: `${method.toUpperCase()} ${path}`, op })));

  test("toda operação tem entrada em ROUTE_PERMISSIONS (e vice-versa), citada na descrição", () => {
    const routes = Object.keys(ROUTE_PERMISSIONS).filter((key) => key.includes("/api/v1/catalog/")).sort();
    expect(operations.map((o) => o.key).sort()).toEqual(routes);
    for (const { key, op } of operations) {
      const permission = ROUTE_PERMISSIONS[key];
      if (permission === "authenticated") throw new Error(key);
      expect(op.description, key).toContain(`catalog: ${permission.level}`);
    }
  });

  test("os campos documentados são os que a rota aceita", () => {
    const fieldsOf = (path: string) => spec.paths[`/api/v1/catalog/items/${path}`].post.requestBody.content["application/json"].schema.properties;
    expect(Object.keys(fieldsOf("create")).sort()).toEqual([...CATALOG_WRITE_KEYS, "idempotencyKey"].sort());
    expect(Object.keys(fieldsOf("update")).sort()).toEqual([...CATALOG_WRITE_KEYS, "id", "newCode", "newExternalCode"].sort());
    expect(Object.keys(fieldsOf("upsert").items.items.properties).sort()).toEqual([...CATALOG_LINE_KEYS].sort());
    expect(spec.paths["/api/v1/catalog/items"].get.parameters.map((p: any) => p.name).sort()).toEqual([...CATALOG_LIST_PARAMS].sort());
  });
});

describe("llms-full: phoneNotSaved", () => {
  const section = (heading: string) => {
    const start = LLMS_FULL_TXT.indexOf(`#### ${heading}\n`);
    expect(start).toBeGreaterThan(-1);
    const end = LLMS_FULL_TXT.indexOf("\n#### ", start + 5);
    return LLMS_FULL_TXT.slice(start, end);
  };

  test("aparece uma vez nas rotas que o devolvem e não no GET /leads", () => {
    for (const heading of ["POST /api/v1/leads/create", "POST /api/v1/inbound/lead"]) {
      expect(section(heading).split("`phoneNotSaved: true`")).toHaveLength(2);
    }
    expect(section("GET /api/v1/leads")).not.toContain("phoneNotSaved");
  });
});
