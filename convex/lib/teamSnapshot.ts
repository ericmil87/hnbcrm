/**
 * Foto da equipe: classificação e contas PURAS (sem `ctx`) da linha da equipe, da ficha e das listas.
 *
 * Regra que segura tudo: `classifyTeam` decide UMA vez de quem é cada lead/conversa/tarefa e em que baldes
 * entra; `buildTeamSnapshot`/`buildMemberRow` contam essas entradas e `bucketEntries` as lista. Por isso o número
 * do cartão é o tamanho da lista. Não recalcule nenhum balde fora daqui. Ver docs/architecture/dashboard.md.
 *
 * Definições ("aberto" = não arquivado, sem `closedAt`, fora de etapa final, de funil arquivado ou em
 * exclusão e contato comercial, `isBusinessLead`: hóspede, fornecedor e agência não):
 *  - parado: na MESMA ETAPA há mais de `STALLED_LEAD_DAYS` (`METRIC_GLOSSARY.stalled`);
 *  - sem contato: a regra do funil (`lib/noContactLeads.ts`) com o prazo da etapa (`attentionAfterDays`, 7 de
 *    padrão). Contato é de pessoa ou IA; lead sem mensagem nenhuma não entra;
 *  - esperando: conversa 1 a 1 não arquivada com `awaitingReplySince` nas últimas 48 h, creditada à pessoa do
 *    LEAD (mesmo já fechado ou de funil arquivado, ou de hóspede, porque a conversa segue na tela; lead arquivado não). Mais antigas que 48 h ficam em `olderThanWindow`, à parte;
 *  - tarefa atrasada: `pending`/`in_progress` com prazo vencido, pelo responsável principal (`assignedTo`).
 */
import type { Doc, Id } from "../_generated/dataModel";
import { isMembershipRevoked } from "./auth";
import { isBusinessLead, isOffBusiness } from "./contactRelation";
import { countByField, leadFieldGroup, type FieldGroupCount, type SelectField } from "./fieldSplit";
import { currencyKey } from "./memberMetrics";
import { STALLED_LEAD_DAYS, WAITING_REPLY_WINDOW_HOURS } from "./metricsCatalog";
import { DAY_MS, HOUR_MS, NOW_MAX, NOW_MIN, classifyNoContact, stageAttentionDays } from "./noContactLeads";
import { creditedMember, type ChannelOwners } from "./teamCredit";

const MINUTE_MS = 60_000;
const WAITING_WINDOW_MS = WAITING_REPLY_WINDOW_HOURS * HOUR_MS;
/** "Esperando há mais de 2 h": início da última faixa da régua. */
export const WAITING_LATE_MS = 2 * HOUR_MS;
/** Abaixo disto a mediana permitiria deduzir o número de um colega. */
export const MIN_PEOPLE_FOR_MEDIAN = 3;
/**
 * Para quem é `self`: a mediana de um número ímpar de pessoas É o valor de uma delas, e com 3 é fácil adivinhar de quem.
 * Decisão reversível do dono: para mudar a regra, basta mudar este número.
 */
export const MIN_PEOPLE_FOR_SELF_MEDIAN = 5;

/** `now` das consultas: vem do cliente, inteiro, minuto cheio, em faixa plausível (a query não lê o relógio). */
export const SNAPSHOT_NOW_INVALID = "Horário de referência inválido: envie o horário atual arredondado para o minuto.";
export function isValidSnapshotNow(now: number): boolean {
  return Number.isInteger(now) && now % MINUTE_MS === 0 && now > NOW_MIN && now < NOW_MAX;
}
export function waitingWindowStart(now: number): number {
  return now - WAITING_WINDOW_MS;
}

/**
 * Recebido sem a primeira mensagem da pessoa. ÚNICO lugar da decisão: `leads.pendingAssignmentId` existe só
 * enquanto falta a 1ª resposta (`lib/leadAssign.ts`, env `LEAD_ASSIGNMENT_LEDGER`). Vale para leads ABERTOS
 * (quem chama é `classifyOpenLead`); inclui quem assumiu ou iniciou e ainda não escreveu.
 */
export function hasPendingFirstReply(lead: Pick<Doc<"leads">, "pendingAssignmentId">): boolean {
  return lead.pendingAssignmentId !== undefined;
}

// ── Entrada e chaves ────────────────────────────────────────────────────────

/** Id da pessoa ou: "shared" (número compartilhado), "none" (sem responsável), "ai" (com a IA, sem pessoa). */
export type SnapshotKey = Id<"teamMembers"> | "shared" | "none" | "ai";
export const SPECIAL_KEYS = ["none", "shared", "ai"] as const;
type SpecialKey = (typeof SPECIAL_KEYS)[number];
const isSpecialKey = (key: string): key is SpecialKey => (SPECIAL_KEYS as readonly string[]).includes(key);

export type SnapshotMember = Pick<Doc<"teamMembers">, "_id" | "name" | "role" | "type" | "status" | "removedAt">;
export type SnapshotStage = Pick<
  Doc<"stages">,
  "_id" | "boardId" | "name" | "color" | "order" | "isClosedWon" | "isClosedLost" | "attentionAfterDays"
>;
type WaitingConversation = Pick<
  Doc<"conversations">,
  "_id" | "leadId" | "kind" | "archivedAt" | "contactRelation" | "awaitingReplySince"
>;
export type SnapshotBoard = Pick<Doc<"boards">, "name" | "order" | "archivedAt" | "deletionStartedAt">;

export type SnapshotInput = {
  now: number;
  /** Candidatos a "aberto"; o que não for aberto é descartado aqui. */
  leads: readonly Doc<"leads">[];
  conversations: readonly WaitingConversation[];
  /** Leads das conversas esperando (inclusive fechados). Conversa sem lead aqui não entra. */
  waitingLeads: ReadonlyMap<string, Doc<"leads">>;
  tasks: readonly Doc<"tasks">[];
  /** Responsáveis cuja leitura de tarefas bateu no teto ("none" = tarefas sem responsável). */
  cappedTaskOwners: ReadonlySet<Id<"teamMembers"> | "none">;
  members: readonly SnapshotMember[];
  channelOwners: ChannelOwners;
  stages: ReadonlyMap<string, SnapshotStage>;
  boards: ReadonlyMap<string, SnapshotBoard>;
  offBusinessContactIds: ReadonlySet<string>;
};

/** A chave de crédito da foto: `creditedMember`, separando de "none" o lead que está com a IA. */
export function snapshotKey(
  lead: Pick<Doc<"leads">, "assignedTo" | "channelConfigId">,
  input: Pick<SnapshotInput, "members" | "channelOwners">,
): SnapshotKey {
  const key = creditedMember(lead, input.channelOwners, input.members);
  return key === "none" && isAi(lead.assignedTo, input.members) ? "ai" : key;
}
function isAi(id: Id<"teamMembers"> | undefined, members: readonly SnapshotMember[]): boolean {
  return id !== undefined && members.find((m) => m._id === id)?.type === "ai";
}

// ── Classificação ───────────────────────────────────────────────────────────

type OpenEntry = {
  key: SnapshotKey;
  lead: Doc<"leads">;
  withAi: boolean;
  viaNumber: boolean;
  /** Desde quando está parado / sem contato; `null` = não está. */
  stalledSince: number | null;
  noContactSince: number | null;
  noFirstReply: boolean;
};
type WaitEntry = {
  key: SnapshotKey;
  lead: Doc<"leads">;
  conversationId: Id<"conversations">;
  since: number;
  /** Fora da janela de 48 h: nunca entra em "esperando". */
  old: boolean;
};
/** `since` = o prazo vencido. */
export type OverdueEntry = { key: SnapshotKey; id: Id<"tasks">; since: number; task: Doc<"tasks"> };
export type ClassifiedTeam = {
  now: number;
  open: OpenEntry[];
  waits: WaitEntry[];
  overdue: OverdueEntry[];
  cappedTaskKeys: Set<SnapshotKey>;
};

function classifyOpenLead(lead: Doc<"leads">, input: SnapshotInput): OpenEntry | null {
  if (lead.archivedAt !== undefined || lead.closedAt !== undefined) return null;
  const stage = input.stages.get(lead.stageId);
  // Legado: etapa final sem o carimbo `closedAt`.
  if (stage && (stage.isClosedWon || stage.isClosedLost)) return null;
  const board = input.boards.get(lead.boardId);
  if (board && (board.archivedAt !== undefined || board.deletionStartedAt !== undefined)) return null;
  if (!isBusinessLead(lead, input.offBusinessContactIds)) return null;

  const stalledCutoff = input.now - STALLED_LEAD_DAYS * DAY_MS;
  const contactDays = (stage && stageAttentionDays(stage)) ?? STALLED_LEAD_DAYS;
  const contactCutoff = input.now - contactDays * DAY_MS;
  // Sem `stageEnteredAt` (legado): toda mudança de etapa mexe em `lastActivityAt`, então a entrada não é depois dela.
  const inStageSince = lead.stageEnteredAt ?? lead.lastActivityAt;
  const lastContact = lead.lastTeamContactAt ?? lead.lastCustomerMessageAt;
  const noContact = lastContact !== undefined && lastContact < contactCutoff ? classifyNoContact(lead) : null;
  const key = snapshotKey(lead, input);
  return {
    key,
    lead,
    withAi: isAi(lead.assignedTo, input.members),
    viaNumber: !isSpecialKey(key) && lead.assignedTo !== key,
    stalledSince: inStageSince < stalledCutoff ? inStageSince : null,
    noContactSince: noContact ? noContact.sinceAt : null,
    noFirstReply: hasPendingFirstReply(lead),
  };
}

export function classifyTeam(input: SnapshotInput): ClassifiedTeam {
  const open = input.leads.flatMap((lead) => classifyOpenLead(lead, input) ?? []);

  const waits: WaitEntry[] = [];
  for (const c of input.conversations) {
    if (c.awaitingReplySince === undefined || c.archivedAt !== undefined || c.kind === "group") continue;
    if (isOffBusiness(c.contactRelation)) continue;
    const lead = c.leadId && input.waitingLeads.get(c.leadId);
    if (!lead || lead.archivedAt !== undefined) continue;
    waits.push({
      key: snapshotKey(lead, input),
      lead,
      conversationId: c._id,
      since: c.awaitingReplySince,
      old: c.awaitingReplySince < waitingWindowStart(input.now),
    });
  }

  const types = new Map(input.members.map((m) => [m._id, m.type]));
  const taskKey = (owner: Id<"teamMembers"> | undefined): SnapshotKey => {
    const type = owner && types.get(owner);
    return !owner || !type ? "none" : type === "ai" ? "ai" : owner;
  };
  const overdue: OverdueEntry[] = [];
  for (const task of input.tasks) {
    if (task.status !== "pending" && task.status !== "in_progress") continue;
    if (task.dueDate === undefined || task.dueDate >= input.now) continue;
    overdue.push({ key: taskKey(task.assignedTo), id: task._id, since: task.dueDate, task });
  }
  const cappedTaskKeys = new Set([...input.cappedTaskOwners].map((o) => taskKey(o === "none" ? undefined : o)));
  return { now: input.now, open, waits, overdue, cappedTaskKeys };
}

// ── Contas ──────────────────────────────────────────────────────────────────

export type MoneyByCurrency = { currency: string; total: number }[];
/** Lead sem valor (ou com valor inválido) não entra: lista vazia = nada anotado, não "vale 0". */
function moneyByCurrency(leads: readonly Doc<"leads">[]): MoneyByCurrency {
  const value = new Map<string, number>();
  for (const lead of leads) {
    if (!Number.isFinite(lead.value) || lead.value === 0) continue;
    const currency = currencyKey(lead.currency);
    value.set(currency, (value.get(currency) ?? 0) + lead.value);
  }
  return [...value]
    .map(([currency, total]) => ({ currency, total: Math.round(total * 100) / 100 }))
    .sort((a, b) => b.total - a.total || (a.currency < b.currency ? -1 : 1));
}

export type SnapshotCounts = {
  /** Em atendimento (leads abertos). */
  open: number;
  /** Dos abertos: com a IA como responsável / creditados pelo dono do número, não por atribuição. */
  withAi: number;
  viaNumber: number;
  /** Uma entrada por moeda; nunca some as entradas. */
  openValue: MoneyByCurrency;
  /** `openValue` da etapa só sai em `stages` (`team.ts`), não em cada linha da equipe. */
  byStage: { stageId: Id<"stages">; count: number; openValue: MoneyByCurrency }[];
  stalled: number;
  noContact: number;
  noFirstReply: number;
  waiting: {
    /** Só as das últimas 48 h; é a soma das quatro faixas e o tamanho de `since`. */
    count: number;
    under5min: number;
    under30min: number;
    under2h: number;
    over2h: number;
    /** Início de cada espera, da mais longa para a mais curta (pontos da régua). */
    since: number[];
    longestSince: number | null;
    /** Esperas com mais de 48 h, fora de `count`. */
    olderThanWindow: number;
  };
  overdueTasks: number;
  /** A leitura de tarefas bateu no teto: mostre "N+". */
  overdueTasksTruncated: boolean;
};

function countEntries(team: ClassifiedTeam, mine: (key: SnapshotKey) => boolean): SnapshotCounts {
  const open = team.open.filter((e) => mine(e.key));
  const stages = new Map<Id<"stages">, Doc<"leads">[]>();
  for (const { lead } of open) {
    const inStage = stages.get(lead.stageId);
    if (inStage) inStage.push(lead);
    else stages.set(lead.stageId, [lead]);
  }
  const waits = team.waits.filter((e) => mine(e.key));
  const since = waits.filter((e) => !e.old).map((e) => e.since).sort((a, b) => a - b);
  const waitedBetween = (min: number, max: number) =>
    since.filter((s) => team.now - s >= min && team.now - s < max).length;
  return {
    open: open.length,
    withAi: open.filter((e) => e.withAi).length,
    viaNumber: open.filter((e) => e.viaNumber).length,
    openValue: moneyByCurrency(open.map((e) => e.lead)),
    byStage: [...stages]
      .map(([stageId, leads]) => ({ stageId, count: leads.length, openValue: moneyByCurrency(leads) }))
      .sort((a, b) => b.count - a.count || (a.stageId < b.stageId ? -1 : 1)),
    stalled: open.filter((e) => e.stalledSince !== null).length,
    noContact: open.filter((e) => e.noContactSince !== null).length,
    noFirstReply: open.filter((e) => e.noFirstReply).length,
    waiting: {
      count: since.length,
      // `now` é arredondado para baixo: uma espera de segundos atrás pode estar "no futuro".
      under5min: waitedBetween(-Infinity, 5 * MINUTE_MS),
      under30min: waitedBetween(5 * MINUTE_MS, 30 * MINUTE_MS),
      under2h: waitedBetween(30 * MINUTE_MS, WAITING_LATE_MS),
      over2h: waitedBetween(WAITING_LATE_MS, Infinity),
      since,
      longestSince: since[0] ?? null,
      olderThanWindow: waits.length - since.length,
    },
    overdueTasks: team.overdue.filter((e) => mine(e.key)).length,
    overdueTasksTruncated: [...team.cappedTaskKeys].some(mine),
  };
}

export type SnapshotRow = SnapshotCounts & {
  key: SnapshotKey;
  /** "removed" = saiu da equipe: os leads precisam de novo responsável. */
  kind: "person" | "removed" | SpecialKey;
  memberId: Id<"teamMembers"> | null;
  name: string | null;
  role: SnapshotMember["role"] | null;
};

/** A linha de uma chave: a mesma conta na equipe e na ficha. */
export function buildMemberRow(team: ClassifiedTeam, key: SnapshotKey, members: readonly SnapshotMember[]): SnapshotRow {
  const counts = countEntries(team, (k) => k === key);
  if (isSpecialKey(key)) return { key, kind: key, memberId: null, name: null, role: null, ...counts };
  const member = members.find((m) => m._id === key);
  return {
    key,
    kind: member && !isMembershipRevoked(member) ? "person" : "removed",
    memberId: key,
    name: member?.name ?? null,
    role: member?.role ?? null,
    ...counts,
  };
}

export type SnapshotMedian = {
  people: number;
  open: number;
  stalled: number;
  noContact: number;
  noFirstReply: number;
  waiting: number;
  overdueTasks: number;
};
export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** A mediana como a própria pessoa a recebe (como `coarseMedian` no período): contagens inteiras e sem quantas pessoas são. */
export function coarseSnapshotMedian(m: SnapshotMedian): Omit<SnapshotMedian, "people"> {
  return {
    open: Math.round(m.open),
    stalled: Math.round(m.stalled),
    noContact: Math.round(m.noContact),
    noFirstReply: Math.round(m.noFirstReply),
    waiting: Math.round(m.waiting),
    overdueTasks: Math.round(m.overdueTasks),
  };
}

export type TeamSnapshot = {
  rows: SnapshotRow[];
  /** Soma das linhas = estes números. */
  totals: SnapshotCounts;
  /** "Precisa de você": só as filas que dependem destes dados. */
  needsYou: { unassigned: number; waitingOver2h: number; noFirstReply: number; stalled: number; overdueTasks: number };
  /** Entre as linhas "person"; `null` com menos de `MIN_PEOPLE_FOR_MEDIAN`. */
  median: SnapshotMedian | null;
  /** Pessoas ativas na conta: a seção "Equipe" só faz sentido com 2 ou mais. */
  activePeople: number;
};

const KIND_ORDER: Record<SnapshotRow["kind"], number> = { person: 0, removed: 1, none: 2, shared: 3, ai: 4 };
const hasAnything = (r: SnapshotCounts) =>
  r.open + r.waiting.count + r.waiting.olderThanWindow + r.overdueTasks > 0 || r.overdueTasksTruncated;

export function buildTeamSnapshot(input: SnapshotInput): TeamSnapshot {
  const team = classifyTeam(input);
  const ownsNumber = new Set([...input.channelOwners.values()].flat());
  const activePeople = input.members.filter((m) => m.type === "human" && !isMembershipRevoked(m));
  // Atendente aparece sempre; gestor, só se atende (tem número) ou tem algo em seu nome.
  const always = new Set<string>(
    activePeople.filter((m) => (m.role !== "admin" && m.role !== "manager") || ownsNumber.has(m._id)).map((m) => m._id),
  );
  const keys: SnapshotKey[] = [...input.members.filter((m) => m.type === "human").map((m) => m._id), ...SPECIAL_KEYS];
  const rows = keys
    .map((key) => buildMemberRow(team, key, input.members))
    .filter((r) => always.has(r.key) || hasAnything(r))
    .sort(
      (a, b) =>
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        (a.waiting.longestSince ?? Infinity) - (b.waiting.longestSince ?? Infinity) ||
        b.open - a.open ||
        (a.name ?? "").localeCompare(b.name ?? ""),
    );
  const totals = countEntries(team, () => true);
  const people = rows.filter((r) => r.kind === "person");
  const mid = (pick: (r: SnapshotRow) => number) => median(people.map(pick));
  return {
    rows,
    totals,
    needsYou: {
      unassigned: rows.find((r) => r.kind === "none")?.open ?? 0,
      waitingOver2h: totals.waiting.over2h,
      noFirstReply: totals.noFirstReply,
      stalled: totals.stalled,
      overdueTasks: totals.overdueTasks,
    },
    median:
      people.length < MIN_PEOPLE_FOR_MEDIAN
        ? null
        : {
            people: people.length,
            open: mid((r) => r.open),
            stalled: mid((r) => r.stalled),
            noContact: mid((r) => r.noContact),
            noFirstReply: mid((r) => r.noFirstReply),
            waiting: mid((r) => r.waiting.count),
            overdueTasks: mid((r) => r.overdueTasks),
          },
    activePeople: activePeople.length,
  };
}

// ── Listas ──────────────────────────────────────────────────────────────────

export const SNAPSHOT_BUCKETS = [
  "open",
  "stage",
  "stalled",
  "no_contact",
  "no_first_reply",
  "waiting",
  "waiting_over_2h",
  "waiting_old",
  "field",
] as const;
export type SnapshotBucket = (typeof SNAPSHOT_BUCKETS)[number];

export type BucketEntry = {
  /** O da conversa nos baldes de espera; nos demais, o do lead. */
  id: Id<"conversations"> | Id<"leads">;
  lead: Doc<"leads">;
  /** Só nos baldes de espera, que listam CONVERSAS (um lead pode ter duas). */
  conversationId: Id<"conversations"> | null;
  /** Esperando / parado / sem contato desde; nos demais, última atividade do lead. */
  since: number;
};

/** As entradas de um balde, da mais antiga para a mais nova. `key: "all"` = a conta inteira. */
export function bucketEntries(
  team: ClassifiedTeam,
  opts: { key: SnapshotKey | "all"; bucket: SnapshotBucket; stageId?: Id<"stages">; field?: SelectField; fieldGroup?: string },
): BucketEntry[] {
  const mine = (e: { key: SnapshotKey }) => opts.key === "all" || e.key === opts.key;
  const entries: BucketEntry[] = [];
  if (opts.bucket === "waiting" || opts.bucket === "waiting_over_2h" || opts.bucket === "waiting_old") {
    for (const e of team.waits) {
      if (!mine(e) || e.old !== (opts.bucket === "waiting_old")) continue;
      if (opts.bucket === "waiting_over_2h" && team.now - e.since < WAITING_LATE_MS) continue;
      entries.push({ id: e.conversationId, lead: e.lead, conversationId: e.conversationId, since: e.since });
    }
  } else {
    for (const e of team.open) {
      if (!mine(e)) continue;
      let since: number | null = e.lead.lastActivityAt;
      if (opts.bucket === "stalled") since = e.stalledSince;
      else if (opts.bucket === "no_contact") since = e.noContactSince;
      else if (opts.bucket === "no_first_reply" && !e.noFirstReply) since = null;
      else if (opts.bucket === "stage" && e.lead.stageId !== opts.stageId) since = null;
      else if (opts.bucket === "field" && (!opts.field || leadFieldGroup(e.lead, opts.field).key !== opts.fieldGroup)) since = null;
      if (since !== null) entries.push({ id: e.lead._id, lead: e.lead, conversationId: null, since });
    }
  }
  return entries.sort(compareEntries);
}

/** Os abertos de uma chave divididos por campo: cada grupo é o tamanho do balde "field" com a chave dele. */
export function openByField(team: ClassifiedTeam, key: SnapshotKey, fields: readonly SelectField[]): { total: number; groups: FieldGroupCount[][] } {
  const leads = team.open.filter((e) => e.key === key).map((e) => e.lead);
  return { total: leads.length, groups: fields.map((field) => countByField(leads, field)) };
}

/** As tarefas por trás de `overdueTasks`, da mais atrasada para a mais recente. */
export function overdueEntries(team: ClassifiedTeam, key: SnapshotKey | "all"): OverdueEntry[] {
  return team.overdue.filter((e) => key === "all" || e.key === key).sort(compareEntries);
}

type Positioned = { since: number; id: string };
export function compareEntries(a: Positioned, b: Positioned): number {
  return a.since - b.since || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Página por posição (instante + id), não por contagem: item que saiu do balde não desloca os seguintes. `null` = cursor inválido. */
export function pageOfEntries<E extends Positioned>(
  entries: readonly E[],
  cursor: string | null,
  size: number,
): { items: E[]; nextCursor: string | null } | null {
  let rest = entries;
  if (cursor !== null) {
    const m = /^([^|]+)\|(.+)$/.exec(cursor);
    const at = m ? Number(m[1]) : NaN;
    if (!m || !Number.isFinite(at)) return null;
    const position = { since: at, id: m[2] };
    rest = entries.filter((e) => compareEntries(e, position) > 0);
  }
  const items = rest.slice(0, size);
  const last = items[items.length - 1];
  return { items, nextCursor: rest.length > size && last ? `${last.since}|${last.id}` : null };
}
