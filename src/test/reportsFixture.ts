/**
 * Contas de mentira para a tela de Relatórios: responde às consultas dos cartões com as mesmas formas do
 * servidor. Nomes inventados. Serve aos testes e à conferência visual.
 *
 * A divisão e a Central têm números próprios, como no servidor: a Central conta também importados e arquivados
 * (`central`), e no período anterior não sabe parar "no mesmo ponto".
 */
import { getFunctionName, type FunctionReference } from "convex/server";
import type { CardQueryClient } from "@/components/cards/CardDataProvider";
import type { CentralData, LeadSplit, SplitGroup } from "@/components/reports/cards/data";
import { daysOfRange, previousRange } from "@/lib/reportPeriod";
import type { FieldDef } from "@/lib/cardBuilder";
import type { AccountFacts } from "@/lib/reportsScreen";
import type { TeamPeriodResult } from "@/lib/teamPeriodView";
import type { Id } from "../../convex/_generated/dataModel";
import { resolveLabels, type ResolvedLabels } from "../../convex/lib/orgLabels";
import { REPLY_TIME_BUCKETS } from "../../convex/lib/metricsCatalog";
import { LAYOUT_TEMPLATES, REPORT_PAGE_KEYS, type TemplateSegment } from "../../convex/lib/widgetCatalog";

import type { TeamSnapshot } from "@/components/dashboard/v2/data";
import { EMPTY_ACCOUNT, periodCounts, teamSnapshot } from "./dashboardFixtures";
import { SPLIT_BATCH, answerSplitBatch } from "./splitBatch";
import { NO_PERIOD_CUT } from "./teamFixture";

export const ORG = "org1";
export const TODAY = "2026-12-27";
export const NOW = Date.parse("2026-12-27T17:02:00.000Z");
export const ZONE = "America/Sao_Paulo";

type Named = { _id: string; name: string };

export interface FakeAccount {
  segment: TemplateSegment;
  industry: string;
  name: string;
  leads: number;
  /** Até o mesmo ponto do período. */
  previousLeads: number;
  /** O que ainda entrou (e fechou) no período anterior depois do mesmo ponto. */
  previousRest: { leads: number; sales: number };
  /** O que a Central conta, com importados e arquivados; o anterior, inteiro. */
  central: { leads: number; previousLeads: number; sales: number; previousSales: number };
  /** De quem entrou no período. */
  outcome: { won: number; lost: number };
  previousOutcome: { won: number; lost: number };
  sales: number;
  previousSales: number;
  /** Por moeda; vazio = ninguém anota valor. */
  values: Array<{ currency: string; total: number }>;
  previousValues: Array<{ currency: string; total: number }>;
  people: Array<[name: string, sales: number, lost: number]>;
  field: { name: string; options: Array<[label: string, count: number]>; empty: number } | null;
  sources: Array<[label: string, leads: number, won: number]>;
  replies: number[];
  previousReplies: number[];
  measured: boolean;
  /** Dia da primeira medição; ausente = servidor que ainda não diz (nem aceita `asOf`). */
  measuredSince?: string | null;
  truncated: boolean;
  /** Só o período anterior bateu no teto. */
  previousTruncated: boolean;
  losses: Array<[reason: string, count: number, key?: string]>;
  modules: AccountFacts["modules"];
  ai: boolean;
  units: Array<[name: string, color: string, leads: number, sales: number, revenue: number]>;
  campaigns: Array<[source: string, campaign: string, leads: number, sales: number, revenue: number, spend: number]>;
  departments: Array<[name: string, color: string, conversations: number, open: number]>;
  attendance: { completed: number; no_show: number; cancelled: number } | null;
}

const OFF = { units: false, departments: false, attribution: false, scheduling: false, catalog: false };

export const REAL_ESTATE: FakeAccount = {
  segment: "imobiliaria",
  industry: "imobiliaria",
  name: "Imobiliária Horizonte",
  leads: 186,
  previousLeads: 164,
  previousRest: { leads: 7, sales: 1 },
  central: { leads: 231, previousLeads: 180, sales: 19, previousSales: 16 },
  outcome: { won: 11, lost: 58 },
  previousOutcome: { won: 12, lost: 61 },
  sales: 17,
  previousSales: 14,
  values: [{ currency: "BRL", total: 7_350_000 }],
  previousValues: [{ currency: "BRL", total: 5_920_000 }],
  people: [["Ana Lima", 6, 12], ["Bruno Reis", 4, 21], ["Carla Dias", 5, 9], ["Diego Alves", 0, 14]],
  field: { name: "Tipo de imóvel", options: [["Apartamento", 74], ["Casa", 41], ["Terreno", 22], ["Comercial", 9]], empty: 40 },
  sources: [["Indicação", 31, 6], ["Instagram", 62, 2], ["Portal de imóveis", 71, 3], ["Placa na rua", 14, 0]],
  replies: [122, 88, 61, 74, 52, 31, 9],
  previousReplies: [81, 60, 55, 88, 70, 44, 15],
  measured: true,
  measuredSince: "2026-06-01",
  truncated: false,
  previousTruncated: false,
  losses: [["Parou de responder", 24, "no_response"], ["Preço", 15, "price"], ["Fechou com outro", 9, "chose_competitor"], ["Não é o momento", 6, "timing"], ["Procurava em outra cidade", 2]],
  modules: OFF,
  ai: true,
  units: [],
  campaigns: [],
  departments: [],
  attendance: null,
};

export const CLINIC: FakeAccount = {
  ...REAL_ESTATE,
  segment: "clinica",
  industry: "saude",
  name: "Clínica Aurora",
  leads: 74,
  previousLeads: 81,
  previousRest: { leads: 3, sales: 1 },
  central: { leads: 80, previousLeads: 88, sales: 27, previousSales: 26 },
  outcome: { won: 21, lost: 11 },
  previousOutcome: { won: 19, lost: 16 },
  sales: 26,
  previousSales: 24,
  values: [{ currency: "BRL", total: 41_600 }],
  previousValues: [{ currency: "BRL", total: 37_900 }],
  people: [["Helena Prado", 11, 3], ["Igor Matos", 9, 4], ["Júlia Neves", 6, 4]],
  field: { name: "Convênio", options: [["Particular", 33], ["Plano A", 18], ["Plano B", 9]], empty: 14 },
  sources: [["Indicação", 29, 11], ["Site", 25, 6], ["Instagram", 20, 4]],
  losses: [["Convênio não atendido", 6, "insurance_not_accepted"], ["Sem horário disponível", 3, "no_available_slot"], ["Preço", 2, "price"]],
  modules: { ...OFF, scheduling: true },
  ai: false,
  attendance: { completed: 82, no_show: 11, cancelled: 8 },
};

export const HOTEL: FakeAccount = {
  ...REAL_ESTATE,
  segment: "hotelaria",
  industry: "hotelaria",
  name: "Pousadas do Lago",
  leads: 389,
  previousLeads: 361,
  previousRest: { leads: 14, sales: 3 },
  central: { leads: 412, previousLeads: 390, sales: 104, previousSales: 95 },
  outcome: { won: 88, lost: 131 },
  previousOutcome: { won: 80, lost: 140 },
  sales: 101,
  previousSales: 91,
  values: [{ currency: "BRL", total: 184_300 }],
  previousValues: [{ currency: "BRL", total: 158_200 }],
  people: [["Marina Costa", 48, 40], ["Otávio Lins", 33, 51]],
  field: { name: "Ocasião", options: [["Férias", 140], ["Fim de semana", 121], ["Trabalho", 44]], empty: 107 },
  sources: [["Site", 101, 22]],
  losses: [["Sem vaga na data", 52, "no_vacancy"], ["Preço", 44, "price"], ["Parou de responder", 35, "no_response"]],
  modules: { units: true, departments: true, attribution: true, scheduling: false, catalog: false },
  units: [
    ["Pousada da Praia", "#0EA5E9", 201, 52, 96_400],
    ["Pousada da Serra", "#22C55E", 143, 34, 58_100],
    ["Pousada do Centro", "#F59E0B", 68, 18, 29_800],
  ],
  campaigns: [
    ["meta_ads", "Verão na praia", 148, 38, 71_200, 6_400],
    ["google_ads", "Pousada na serra", 96, 21, 39_500, 5_900],
    ["indicacao", "", 61, 24, 41_800, 0],
    ["sem_origem", "", 107, 21, 31_800, 0],
  ],
  departments: [["Recepção", "#0EA5E9", 391, 12], ["Reservas", "#22C55E", 214, 31], ["Eventos", "#A855F7", 22, 2]],
};

/** Reparte `total` pelos dias, sempre do mesmo jeito. */
export function spread(total: number, days: number, seed = 7): number[] {
  const weights = Array.from({ length: days }, (_, i) => 2 + ((i * seed + seed * 3) % 11));
  const sum = weights.reduce((a, b) => a + b, 0);
  let left = total;
  return weights.map((w, i) => {
    const n = i === days - 1 ? left : Math.min(left, Math.round((total * w) / sum));
    left -= n;
    return n;
  });
}

const group = (key: string, kind: SplitGroup["kind"], count: number, over: Partial<SplitGroup> = {}): SplitGroup => ({
  key,
  kind,
  label: null,
  count,
  base: null,
  values: [],
  ...over,
});

const share = (values: FakeAccount["values"], part: number, whole: number) =>
  part > 0 && whole > 0 ? values.map((v) => ({ currency: v.currency, total: Math.round((v.total * part) / whole) })) : [];

type Args = Record<string, string | number | boolean | undefined>;

function medianOf(replies: number[]) {
  const total = replies.reduce((a, b) => a + b, 0);
  let seen = 0;
  const index = replies.findIndex((n) => (seen += n) >= total / 2);
  return total > 0 ? REPLY_TIME_BUCKETS[index].key : null;
}

function leadSplit(a: FakeAccount, args: Args, isPrevious: boolean): LeadSplit {
  const { metric, splitBy } = args as { metric: LeadSplit["metric"]; splitBy: LeadSplit["splitBy"] };
  const collected = ["response_time", "inbound_messages", "ai_help_requests"].includes(metric);
  const modern = a.measuredSince !== undefined;
  if (args.asOf !== undefined && !modern) throw new Error("ArgumentValidationError: Object contains extra field `asOf`");
  const rest = isPrevious && args.asOf === undefined ? a.previousRest : { leads: 0, sales: 0 };
  const days = daysOfRange({ from: String(args.fromDay), to: String(args.toDay) });
  const values = isPrevious ? a.previousValues : a.values;
  const sales = (isPrevious ? a.previousSales : a.sales) + rest.sales;
  const outcome = isPrevious ? a.previousOutcome : a.outcome;
  const leads = (isPrevious ? a.previousLeads : a.leads) + rest.leads;
  const lost = a.people.reduce((sum, p) => sum + p[2], 0) + 2;
  const replies = isPrevious ? a.previousReplies : a.replies;
  const isSale = metric === "sales" || metric === "sales_value";
  const money = (count: number) => (metric === "sales_value" ? share(values, count, sales) : []);
  const total = {
    new_leads: leads,
    sales,
    sales_value: sales,
    sales_conversion: outcome.won,
    lost_leads: lost,
    response_time: replies.reduce((x, y) => x + y, 0),
    inbound_messages: leads * 9,
    ai_help_requests: Math.round(leads / 6),
  }[metric];
  const base = metric === "sales_conversion" ? leads : null;
  let groups: SplitGroup[] = [];
  if (metric === "response_time") groups = REPLY_TIME_BUCKETS.map((b, i) => group(b.key, "band", replies[i]));
  else if (splitBy === "day") {
    const counts = spread(total, days.length, isSale ? 5 : 7);
    groups = days.map((day, i) => group(day, "day", counts[i], { values: money(counts[i]) }));
  } else if (splitBy === "member") {
    const known = a.people.map(([name, won, off], i) => ({ name, id: `m${i}`, n: isSale ? won : metric === "lost_leads" ? off : Math.floor(total / (a.people.length + 1)) }));
    const rest = total - known.reduce((sum, p) => sum + p.n, 0);
    const baseOf = (i: number) => (base === null ? null : Math.floor(base / (known.length + 1)) + (i === known.length ? base % (known.length + 1) : 0));
    groups = known.map((p, i) => group(p.id, "person", p.n, { label: p.name, base: baseOf(i), values: money(p.n) }));
    if (rest > 0) groups.push(group("none", "none", rest, { base: baseOf(known.length), values: money(rest) }));
  } else if (splitBy === "source") {
    const countOf = ([, l, w]: FakeAccount["sources"][number]) => (metric === "new_leads" ? l : metric === "lost_leads" ? Math.floor(l / 5) : w);
    groups = a.sources
      .map((s, i) => group(`s${i}`, "source", countOf(s), { label: s[0], base: base === null ? null : s[1], values: money(countOf(s)) }))
      .sort((x, y) => (x.label ?? "").localeCompare(y.label ?? ""));
    const rest = total - groups.reduce((sum, g) => sum + g.count, 0);
    const restBase = base === null ? null : base - a.sources.reduce((sum, s) => sum + s[1], 0);
    if (rest > 0) groups.push(group("empty", "empty", rest, { base: restBase, values: money(rest) }));
  } else if (splitBy === "custom_field" && a.field) {
    const ratio = total / Math.max(1, leads);
    groups = a.field.options.map(([label, n]) =>
      group(`opt:${label}`, "option", Math.round(n * ratio), { label, base: base === null ? null : n, values: money(Math.round(n * ratio)) })
    );
    groups.push(group("empty", "empty", Math.round(a.field.empty * ratio), { base: base === null ? null : a.field.empty }));
  }
  return {
    metric,
    splitBy,
    fromDay: String(args.fromDay),
    toDay: String(args.toDay),
    total: group("total", "total", total, { base, values: metric === "sales_value" ? values : [] }),
    groups,
    medianBucket: metric === "response_time" ? medianOf(replies) : null,
    measured: collected ? a.measured : true,
    ...(collected && modern ? { measuredSince: a.measured ? a.measuredSince : null } : {}),
    ...(collected && modern && args.asOf !== undefined ? { wholeDays: true } : {}),
    truncated: a.truncated || (isPrevious && a.previousTruncated),
  };
}

function central(a: FakeAccount, args: Args, isPrevious: boolean): CentralData {
  const days = daysOfRange({ from: String(args.fromDate), to: String(args.toDate) });
  const unit = a.units.find((_, i) => `u${i}` === args.unitId);
  const leads = unit ? unit[2] : isPrevious ? a.central.previousLeads : a.central.leads;
  const converted = unit ? unit[3] : isPrevious ? a.central.previousSales : a.central.sales;
  const revenue = unit ? unit[4] : (isPrevious ? a.previousValues : a.values).reduce((sum, v) => sum + v.total, 0);
  const spend = a.campaigns.reduce((sum, c) => sum + c[5], 0);
  const paid = a.campaigns.filter((c) => c[5] > 0);
  const paidConverted = paid.reduce((sum, c) => sum + c[3], 0);
  const paidRevenue = paid.reduce((sum, c) => sum + c[4], 0);
  const lost = a.losses.reduce((sum, l) => sum + l[1], 0);
  const conversations = Math.round(leads * 1.35);
  const per = { conv: spread(conversations, days.length), lead: spread(leads, days.length), won: spread(converted, days.length, 5), money: spread(revenue, days.length, 5) };
  return {
    period: { from: String(args.fromDate), to: String(args.toDate), timezone: ZONE },
    truncated: a.truncated || (isPrevious && a.previousTruncated),
    totals: {
      conversations,
      leads,
      converted,
      lost,
      conversionRate: leads ? converted / leads : 0,
      revenue,
      avgTicket: converted ? revenue / converted : 0,
      avgFirstResponseSec: isPrevious ? 1210 : 940,
      aiResolvedRate: 0.41,
      handoffs: Math.round(leads / 5),
      transfers: 19,
      openNow: 47,
      spend,
      paidConverted,
      paidRevenue,
      cac: paidConverted ? spend / paidConverted : null,
      roas: spend ? paidRevenue / spend : null,
    },
    daily: days.map((date, i) => ({ date, conversations: per.conv[i], leads: per.lead[i], converted: per.won[i], revenue: per.money[i] })),
    byUnit: a.units.map(([name, color, l, won, value], i) => ({
      unitId: `u${i}`,
      name,
      color,
      leads: l,
      converted: won,
      conversionRate: won / l,
      revenue: value,
      avgTicket: value / won,
      spend: Math.round(spend / a.units.length),
      roas: spend ? 6.2 + i : null,
    })),
    byDepartment: a.departments.map(([name, color, n, open], i) => ({
      departmentId: `d${i}`,
      name,
      color,
      conversations: n,
      open,
      transfersIn: 4 + i,
      avgFirstResponseSec: 300 * (i + 1),
    })),
    bySource: a.campaigns.map(([source, campaign, l, won, value, cost]) => ({
      source,
      ...(campaign ? { campaignKey: campaign.toLowerCase(), campaignName: campaign } : {}),
      leads: l,
      converted: won,
      revenue: value,
      spend: cost,
      cac: won ? cost / won : null,
      roas: cost ? value / cost : null,
    })),
    lostReasons: a.losses.map(([reason, count, lossReasonKey]) => ({ reason, count, ...(lossReasonKey ? { lossReasonKey } : {}) })),
    byResponder: [
      ...a.people.map(([name, won], i) => ({ memberId: `m${i}`, name, type: "human" as const, conversations: 40 + won * 3, converted: won })),
      ...(a.ai ? [{ memberId: null, name: "Atendimento IA", type: "ai" as const, conversations: 96, converted: 9 }] : []),
      { memberId: null, name: "Sem responsável", type: "human" as const, conversations: 12, converted: 0 },
    ],
    funnel: [
      { stageId: "e1", name: "Novo", color: "#0EA5E9", count: Math.round(leads / 2) },
      { stageId: "e2", name: "Visita", color: "#F59E0B", count: Math.round(leads / 5) },
    ],
    contactKinds: [
      { kind: "lead", count: Math.round(conversations * 0.8) },
      { kind: "guest", count: Math.round(conversations * 0.15) },
      { kind: "supplier", count: Math.round(conversations * 0.05) },
    ],
  } as unknown as CentralData;
}

function series(a: FakeAccount, args: Args & { metrics?: string[] }, isPrevious: boolean) {
  const days = daysOfRange({ from: String(args.fromDay), to: String(args.toDay) });
  const factor: Record<string, number> = { messages_in: 40, conv_active: 12, conv_ai: 7, conv_human: 6, conv_both: 3 };
  const rows = ((args.metrics ?? []) as string[]).flatMap((metric) =>
    days.map((day, d) => {
      const hours = Array.from({ length: 24 }, (_, h) => (h >= 11 && h <= 23 ? Math.round((factor[metric] ?? 0) * (0.04 + (((h * 5 + d * 3) % 9) / 9) * 0.12)) : 0));
      return { day, metric, dim: "", hours, total: hours.reduce((x, y) => x + y, 0) };
    })
  );
  return {
    rows,
    truncated: a.truncated || (isPrevious && a.previousTruncated),
    ...(a.measuredSince === undefined ? {} : { measuredSince: a.measured ? a.measuredSince : null }),
  };
}

/** `team.getTeamPeriod`: as mesmas pessoas da divisão. */
export function teamPeriodOf(a: FakeAccount, args: Args): TeamPeriodResult {
  const since = a.measured ? (a.measuredSince ?? null) : null;
  const side = (fromDay: string, toDay: string, less: number): TeamPeriodResult["current"] => {
    const people = a.people.map(([name, won, lost], i) => ({ name, i, first: [2, 4, 6, 5, 3, 1, 0], reply: [9, 20, 24, 12 - i, 6, 1, 0], won: Math.max(0, won - less), lost }));
    const add = (pick: (x: (typeof people)[number]) => number[]) => REPLY_TIME_BUCKETS.map((_, i) => people.reduce((n, x) => n + pick(x)[i], 0));
    return {
      fromDay,
      toDay,
      approx: { assignments: false, metrics: false },
      truncated: NO_PERIOD_CUT,
      rows: people.map((x) => ({ key: `m${x.i}` as Id<"teamMembers">, kind: "person", memberId: `m${x.i}` as Id<"teamMembers">, name: x.name, role: "agent", ...periodCounts(x) })),
      totals: periodCounts({ first: add((x) => x.first), reply: add((x) => x.reply), won: people.reduce((n, x) => n + x.won, 0), lost: 0 }),
      median: { received: 21, messages: 180, won: 4, firstReplyMs: (8 + less) * 60_000, replyBucket: "lt15m" },
    };
  };
  const [fromDay, toDay] = [String(args.fromDay), String(args.toDay)];
  const before = previousRange({ from: fromDay, to: toDay });
  return {
    access: "team",
    now: NOW,
    current: side(fromDay, toDay, 0),
    previous: args.compare ? { ...side(before.from, before.to, 1), asOf: NOW, wholeDays: true } : null,
    measuredSince: { assignments: since, metrics: since },
  };
}

const FUNNEL: [boardId: string, boardName: string, stages: [name: string, count: number, color: string, value: number][]][] = [
  ["b1", "Vendas", [["Novo", 88, "#0EA5E9", 0], ["Em conversa", 71, "#8B5CF6", 1_200_000], ["Visita marcada", 34, "#F59E0B", 900_000], ["Proposta", 21, "#22C55E", 2_100_000]]],
  ["b2", "Locação", [["Novo", 9, "#0EA5E9", 0]]],
];

/** `team.getTeamSnapshot` com dois funis: 223 leads em aberto, R$ 4,2 mi. */
export function funnelSnapshot(a: FakeAccount, now: number): TeamSnapshot {
  const money = (total: number) => (total > 0 ? [{ currency: "BRL", total }] : []);
  const stages = FUNNEL.flatMap(([boardId, boardName, list]) =>
    list.map(([name, count, color, value], order) => ({ stageId: `${boardId}e${order}` as Id<"stages">, name, color, order, boardId: boardId as Id<"boards">, boardName, count, value })),
  );
  const base = teamSnapshot(EMPTY_ACCOUNT, now);
  return {
    ...base,
    totals: {
      ...base.totals,
      open: stages.reduce((n, s) => n + s.count, 0),
      openValue: money(stages.reduce((n, s) => n + s.value, 0)),
      byStage: stages.map(({ stageId, count }) => ({ stageId, count })),
    },
    stages: stages.map(({ count: _count, value, ...s }) => ({ ...s, openValue: money(value) })),
    truncated: { ...base.truncated, leads: a.truncated },
  };
}

/** O que cada consulta responde. Troque uma resposta (ou lance) por nome em `over`. */
export function answers(a: FakeAccount, over: Record<string, (args: Args) => unknown> = {}): (name: string, args: Args) => unknown {
  // O período de agora é o que termina hoje (ou, no contador em UTC, no dia seguinte).
  const isPrevious = (to: unknown) => String(to) < TODAY;
  const known: Record<string, (args: Args) => unknown> = {
    "organizations:getUserOrganizations": () => [{ _id: ORG, name: a.name, settings: { currency: "BRL", timezone: ZONE }, onboardingMeta: { industry: a.industry } }],
    "orgModules:getOrgModules": () => ({ ...a.modules, central: true }),
    "reports:getLeadSplit": (args) => leadSplit(a, args, isPrevious(args.toDay)),
    "reports:getLeadOutcome": (args) => {
      const side = (leads: number, o: FakeAccount["outcome"]) => ({
        fromDay: String(args.fromDay),
        toDay: String(args.toDay),
        total: leads,
        won: o.won,
        lost: o.lost,
        open: leads - o.won - o.lost,
        truncated: a.truncated,
      });
      const before = { ...side(a.previousLeads, a.previousOutcome), truncated: a.truncated || a.previousTruncated, asOf: NOW };
      return { current: side(a.leads, a.outcome), previous: args.compare ? before : null };
    },
    "team:getTeamPeriod": (args) => teamPeriodOf(a, args),
    "taskReports:getPeriod": (args) => ({
      view: "period", access: "team", fromDay: String(args.fromDay), toDay: String(args.toDay), days: [], created: 0, completed: 0, onTime: 0, late: 0,
      noDueDate: 0, medianMs: null, byKind: null, truncated: { created: false, completed: false },
    }),
    "centralAnalytics:getCentralDashboard": (args) => central(a, args, isPrevious(args.toDate)),
    "metrics:getSeries": (args) => series(a, args as Args & { metrics?: string[] }, isPrevious(args.toDay)),
    "reports:getAccess": () => ({ enabled: true, access: "team", canSeeTeam: true, reports: "on", memberId: "m0" }),
    "team:getTeamSnapshot": (args) => funnelSnapshot(a, Number(args.now)),
    "fieldDefinitions:getFieldDefinitions": () => fieldsOf(a).map((f) => ({ _id: "f1", ...f })),
    "teamMembers:getCurrentTeamMember": () => ({ _id: "m0", role: "admin", type: "human", status: "active" }),
    "units:listUnits": () => a.units.map(([name, color], i) => ({ _id: `u${i}`, name, color, status: "active", order: i })),
    "scheduling:listAgendaAppointments": (args) => {
      const n = a.attendance?.[args.status as keyof NonNullable<FakeAccount["attendance"]>] ?? 0;
      return { enabled: true, appointments: Array.from({ length: n }, () => ({})), next: null };
    },
  };
  return (name, args) => {
    const answer = over[name] ?? known[name];
    if (!answer) throw new Error(`Consulta sem resposta na conta de mentira: ${name}`);
    return answer(args);
  };
}

/** Cliente das leituras pontuais, com o registro do que foi pedido. */
type FakeCalls = Array<{ name: string; args: Args }>;
/** `calls` = o que os cartões pediram, recorte a recorte; `wire` = as idas ao servidor (um lote é uma só). */
export function fakeClient(a: FakeAccount, over: Record<string, (args: Args) => unknown> = {}): CardQueryClient & { calls: FakeCalls; wire: FakeCalls } {
  const answer = answers(a, over);
  const calls: FakeCalls = [];
  const wire: FakeCalls = [];
  return {
    calls,
    wire,
    query: async (ref: FunctionReference<"query">, args: Args) => {
      const name = getFunctionName(ref);
      wire.push({ name, args });
      const one = (n: string, a: Args) => {
        calls.push({ name: n, args: a });
        return answer(n, a);
      };
      // O lote vira as leituras de cada recorte: os testes contam recortes.
      return (name === SPLIT_BATCH ? answerSplitBatch(args, one) : one(name, args)) as never;
    },
  } as unknown as CardQueryClient & { calls: FakeCalls; wire: FakeCalls };
}

export const labelsOf = (a: FakeAccount): ResolvedLabels => resolveLabels({ industry: a.industry, locale: "pt-BR" });

export const factsOf = (a: FakeAccount): AccountFacts => ({
  modules: a.modules,
  ai: a.ai,
  members: a.people.length,
  sources: a.sources.length,
  numbers: 0,
  selectField: a.field !== null,
});

/** Os campos da conta, como `getFieldDefinitions` os devolve. */
export const fieldsOf = (a: FakeAccount): FieldDef[] =>
  a.field ? [{ key: "campo", name: a.field.name, type: "select", entityType: "lead", order: 0, options: a.field.options.map(([label]) => label) }] : [];

/** As páginas como `dashboardLayouts.get` devolve para quem nunca personalizou. */
export function pagesOf(a: FakeAccount, role: "gestor" | "atendente" = "gestor") {
  const template = LAYOUT_TEMPLATES[a.segment][role].relatorios;
  return REPORT_PAGE_KEYS.filter((k) => k !== "team" || role === "gestor").map((key) => {
    const items = template[key].map((i) => ({ key: i.widgetId, widgetId: i.widgetId, size: i.size }));
    return { ...(key === "overview" ? {} : { pageKey: key }), kind: "builtin" as const, source: "template" as const, items, templateItems: items };
  });
}

export const listsOf = (a: FakeAccount): Record<"boards" | "sources" | "members" | "units", Named[]> => ({
  boards: [{ _id: "b1", name: "Vendas" }, { _id: "b2", name: "Locação" }],
  sources: a.sources.map(([name], i) => ({ _id: `s${i}`, name })),
  members: a.people.map(([name], i) => ({ _id: `m${i}`, name })),
  units: a.units.map(([name], i) => ({ _id: `u${i}`, name })),
});

