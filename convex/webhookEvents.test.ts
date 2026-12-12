// @vitest-environment node
/**
 * Catálogo único de eventos (`lib/webhookEvents.ts`), frente M. Teste de BUILD (lê os fontes, sem AST):
 *  - todo nome emitido pela porta (`scheduleWebhookEvent`, `postWebhook`, `emitAppointmentWebhook` e o mapa
 *    `STATUS_EVENT` da agenda) está no catálogo;
 *  - todo nome do catálogo é emitido em algum lugar (nada documentado que não existe, como já foi `contact.created`);
 *  - a porta tipa `event` com `WebhookEventName` (nome fora do catálogo não compila).
 * E as funções puras: sugestão, validação da inscrição, permissão por área, mascaramento, id do evento.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_AREAS,
  checkSubscriptionEvents,
  isFeedEvent,
  isKnownWebhookEvent,
  maskPiiValue,
  newEventId,
  readableEventNames,
  redactEventPayload,
  subscriptionErrorMessage,
  suggestWebhookEvent,
  unknownSubscribedEvents,
} from "./lib/webhookEvents";
import { DEFAULT_PERMISSIONS, type Permissions } from "./lib/permissions";

const CONVEX_DIR = __dirname;
const CATALOG = "lib/webhookEvents.ts";
/** Arquivos que só DOCUMENTAM eventos (não contam como emissão). */
const DOC_FILES = new Set(["llmsTxt.ts", "openapiSpec.ts", "openapiScheduling.ts", CATALOG]);
const EMITTERS = /\b(scheduleWebhookEvent|postWebhook|emitAppointmentWebhook)\s*\(/g;
const EVENT_LITERAL = /["'`]([a-zA-Z_]+(?:\.[a-zA-Z_]+)+)(\.?\$\{)?/g;

function sliceBalanced(src: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return src.slice(openIdx, i + 1);
    }
  }
  return src.slice(openIdx);
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts") && !p.includes("test-helper")) acc.push(p);
  }
  return acc;
}

const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");
const sources = walk(CONVEX_DIR).map((abs) => ({ file: rel(abs), src: readFileSync(abs, "utf8") }));
const catalogNames = new Set<string>(WEBHOOK_EVENTS.map((e) => e.name));

/** Nomes literais (e prefixos de template `x.y_${`) dentro das chamadas de emissão. */
function emittedLiterals(): { names: Map<string, string>; templates: Map<string, string> } {
  const names = new Map<string, string>();
  const templates = new Map<string, string>();
  for (const { file, src } of sources) {
    if (DOC_FILES.has(file)) continue;
    for (const m of src.matchAll(EMITTERS)) {
      const call = sliceBalanced(src, m.index! + m[0].length - 1);
      const where = `${file}:${src.slice(0, m.index).split("\n").length}`;
      for (const lit of call.matchAll(EVENT_LITERAL)) {
        if (lit[2]) templates.set(lit[1], where);
        else names.set(lit[1], where);
      }
    }
  }
  // Agenda: status → evento num mapa tipado (`STATUS_EVENT`), passado à porta por variável.
  const ops = sources.find((s) => s.file === "lib/schedBookingOps.ts")!.src;
  const map = /const STATUS_EVENT[^=]*=\s*\{([\s\S]*?)\};/.exec(ops)![1];
  for (const lit of map.matchAll(/"(appointment\.[a-z_]+)"/g)) names.set(lit[1], "lib/schedBookingOps.ts STATUS_EVENT");
  return { names, templates };
}

describe("catálogo × código (teste de build)", () => {
  const { names, templates } = emittedLiterals();

  test("a heurística acha as emissões (controle positivo)", () => {
    expect(names.size).toBeGreaterThan(90);
    expect(names.has("lead.created")).toBe(true);
    expect(names.has("group.post.sent")).toBe(true);
    expect(names.has("appointment.no_show")).toBe(true); // só existe no mapa STATUS_EVENT
    expect(templates.has("task.bulk_")).toBe(true);
  });

  test("todo nome emitido está no catálogo", () => {
    const missing = [...names.keys()].filter((n) => !catalogNames.has(n)).map((n) => `${n} (${names.get(n)})`);
    expect(missing, "Evento emitido fora do catálogo: acrescente em convex/lib/webhookEvents.ts").toEqual([]);
    for (const prefix of templates.keys()) {
      expect([...catalogNames].some((n) => n.startsWith(prefix)), `template ${prefix}\${…} sem nomes no catálogo`).toBe(true);
    }
  });

  test("todo nome do catálogo é emitido (nada documentado que não existe)", () => {
    const tasksSrc = sources.find((s) => s.file === "tasks.ts")!.src;
    const notEmitted = [...catalogNames].filter((n) => {
      if (names.has(n)) return false;
      // `task.bulk_${args.action}`: o sufixo tem de ser um valor aceito pelo validador de `action`.
      for (const prefix of templates.keys()) {
        if (n.startsWith(prefix) && tasksSrc.includes(`v.literal("${n.slice(prefix.length)}")`)) return false;
      }
      return true;
    });
    expect(notEmitted, "Evento no catálogo sem emissão no código: emita pela porta ou tire do catálogo").toEqual([]);
  });

  test("a porta tipa o evento com o catálogo (nome fora dele não compila)", () => {
    const port = sources.find((s) => s.file === "lib/webhookDispatch.ts")!.src;
    expect(port).toMatch(/event: WebhookEventName/);
    const groupPosts = sources.find((s) => s.file === "lib/groupPostOps.ts")!.src;
    expect(groupPosts).toMatch(/event: Extract<WebhookEventName/);
  });

  test("nomes únicos, área conhecida, descrições preenchidas", () => {
    expect(catalogNames.size).toBe(WEBHOOK_EVENTS.length);
    for (const e of WEBHOOK_EVENTS) {
      expect(WEBHOOK_EVENT_AREAS[e.area], e.name).toBeDefined();
      expect(e.description.length, e.name).toBeGreaterThan(3);
      expect(e.descriptionEn.length, e.name).toBeGreaterThan(3);
    }
  });

  test("os três eventos com telefone completo declaram o campo em piiFields", () => {
    const pii = Object.fromEntries(WEBHOOK_EVENTS.map((e) => [e.name, [...e.piiFields]]));
    expect(pii["contact.opted_out"]).toEqual(["phone"]);
    expect(pii["campaign.recipient_replied"]).toEqual(["phone"]);
    expect(pii["group.message.received"]).toEqual(["senderPhone"]);
  });

  test("grafias herdadas continuam (não renomear eventos assinados)", () => {
    for (const n of ["task.cancelled", "calendar_event.cancelled", "appointment.cancelled", "campaign.canceled", "handoff.canceled", "teamMember.updated", "teamMember.removed"]) {
      expect(catalogNames.has(n), n).toBe(true);
    }
  });
});

describe("validação da inscrição", () => {
  test("nome do catálogo e * passam", () => {
    expect(checkSubscriptionEvents(["lead.created", "*"])).toEqual({ ok: true });
  });

  test("nome desconhecido NOVO é recusado com sugestão", () => {
    const r = checkSubscriptionEvents(["campaign.cancelled"]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.unknown).toEqual([{ name: "campaign.cancelled", suggestion: "campaign.canceled" }]);
      expect(subscriptionErrorMessage(r.unknown)).toContain('você quis dizer "campaign.canceled"');
    }
  });

  test("nome desconhecido que a inscrição JÁ tinha continua aceito (inscrição antiga não quebra)", () => {
    expect(checkSubscriptionEvents(["contact.criado", "lead.created"], ["contact.criado"])).toEqual({ ok: true });
    expect(unknownSubscribedEvents(["contact.criado", "lead.created", "*"])).toEqual(["contact.criado"]);
  });

  test("nome aleatório não ganha sugestão forçada", () => {
    expect(suggestWebhookEvent("xyzzy-qwerty-123")).toBeNull();
    expect(suggestWebhookEvent("lead.creatd")).toBe("lead.created");
  });
});

describe("permissão por área (feed)", () => {
  test("admin lê tudo; quem só vê os PRÓPRIOS leads/conversas/tarefas não lê esses eventos da org toda", () => {
    expect(readableEventNames(DEFAULT_PERMISSIONS.admin).length).toBe(WEBHOOK_EVENTS.length);
    const own = { ...DEFAULT_PERMISSIONS.agent, leads: "view_own", inbox: "view_own", tasks: "view_own" } as Permissions;
    const names = readableEventNames(own);
    expect(names).not.toContain("lead.created");
    expect(names).not.toContain("message.received");
    expect(names).not.toContain("task.created");
    expect(names).toContain("contact.created");
    // A hierarquia é linear: `edit_own` está acima de `view_all` (o agente padrão lê; a carteira é que restringe).
    expect(readableEventNames(DEFAULT_PERMISSIONS.agent)).toContain("lead.created");
  });

  test("só contatos: lê contact.* e nada de inbox", () => {
    const none = Object.fromEntries(Object.keys(DEFAULT_PERMISSIONS.admin).map((k) => [k, "none"])) as unknown as Permissions;
    const onlyContacts = { ...none, contacts: "view" } as Permissions;
    const names = readableEventNames(onlyContacts);
    expect(names.every((n) => n.startsWith("contact."))).toBe(true);
    expect(names).toContain("contact.created");
  });
});

describe("mascaramento e id", () => {
  test("redactEventPayload mascara telefone e não altera a entrada", () => {
    const payload = { phone: "5581999992929", source: "manual", contactId: "c1" };
    const out = redactEventPayload("contact.opted_out", payload) as Record<string, unknown>;
    expect(out).toEqual({ phone: "•••••••••2929", source: "manual", contactId: "c1" });
    expect(payload.phone).toBe("5581999992929");
    expect(redactEventPayload("lead.created", { leadId: "l1", value: 10 })).toEqual({ leadId: "l1", value: 10 });
  });

  // Um caso por evento que carrega texto livre ou identificação de pessoa (feed sempre; webhook com redactPii).
  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    [
      "group.message.received",
      { messageId: "m1", groupChatId: "g1", subject: "Clientes VIP", senderLid: "123@lid", senderPhone: "5511988887777", senderName: "Ana", content: "meu cpf é 123" },
      { messageId: "m1", groupChatId: "g1", subject: "Clientes VIP", senderPhone: "•••••••••7777" },
    ],
    ["task.comment_added", { taskId: "t1", commentId: "k1", content: "ligar para a Ana 11988887777" }, { taskId: "t1", commentId: "k1" }],
    ["group.post.pending", { postId: "p1", text: "promoção para a Ana" }, { postId: "p1" }],
    ["lead.created", { leadId: "l1", title: "Ana Souza - apto 302", value: 100 }, { leadId: "l1", value: 100 }],
    ["lead.lost", { leadId: "l1", reason: "Ana disse que achou caro", lossReasonKey: "price" }, { leadId: "l1", lossReasonKey: "price" }],
    ["handoff.requested", { handoffId: "h1", leadId: "l1", reason: "cliente Ana pediu humano", summary: "resumo" }, { handoffId: "h1", leadId: "l1" }],
    ["task.followup_needs_human", { followUpId: "f1", reason: "respondeu: me liga 11988887777", reasonCode: "replied" }, { followUpId: "f1", reasonCode: "replied" }],
    [
      "contact.updated",
      { contactId: "c1", changes: { email: "a@b.co", company: "X" }, previous: { email: "c@d.co", city: "Recife" }, source: "app" },
      { contactId: "c1", changedFields: ["city", "company", "email"], source: "app" },
    ],
    [
      "contact.updated",
      { contactId: "c1", changedFields: ["phone"], changes: {}, previous: {}, source: "api" },
      { contactId: "c1", changedFields: ["phone"], source: "api" },
    ],
    [
      "appointment.created",
      { appointmentId: "a1", customer: { phones: ["5581999992929"], contactEmail: "a@b.co", notes: "alergia" }, resources: [{ name: "Sala 1", note: "x" }] },
      { appointmentId: "a1", customer: { phones: ["•••••••••2929"] }, resources: [{ name: "Sala 1" }] },
    ],
    ["contact.opted_out", { phoneMasked: "•••••2929", whatsappNumber: "5581999992929" }, { phoneMasked: "•••••2929", whatsappNumber: "•••••••••2929" }],
  ];
  test.each(cases)("política de dados pessoais: %s", (event, input, expected) => {
    expect(redactEventPayload(event, input)).toEqual(expected);
    expect(JSON.stringify(redactEventPayload(event, input))).not.toMatch(/Ana|@|\d{8,}|cpf|alergia|caro/);
  });

  test("maskPiiValue: e-mail e valores vazios", () => {
    expect(maskPiiValue("joana@exemplo.com")).toBe("j•••@exemplo.com");
    expect(maskPiiValue("")).toBe("");
    expect(maskPiiValue(undefined)).toBeUndefined();
  });

  test("newEventId é único e no formato evt_<tempo>_<12>", () => {
    const ids = new Set(Array.from({ length: 500 }, () => newEventId(1_765_000_000_000)));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(/^evt_[0-9a-z]+_[0-9a-z]{12}$/);
  });

  test("message.status_updated é só webhook (não vai ao feed)", () => {
    expect(isFeedEvent("message.status_updated")).toBe(false);
    expect(isFeedEvent("message.send_failed")).toBe(true);
    expect(isKnownWebhookEvent("message.status_updated")).toBe(true);
  });
});
