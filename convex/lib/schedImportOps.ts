/**
 * Agenda: importação ÚNICA de um dia vindo de outra agenda (`opsSchedImport.ts`). Tudo passa pela porta (`bookAppointmentCore`/`bookPartyCore`,
 * `setResourceDayExceptionCore`), com origem `import` e ator de sistema: nenhum aviso ao cliente nem à equipe. Avisos de regra são aceitos
 * (fora do horário, sala bloqueada); capacidade nunca: o que não cabe sai no relatório. Rodar de novo com a lista corrigida só cria o que falta.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { sha256Hex } from "./auditText";
import { type BookArgs, bookAppointmentCore, bookPartyCore, type BookFailure, type BookResult, depositPaidOf, isExpiredProposalRow, type SchedActor } from "./schedBookingOps";
import { personNameKey, unambiguousContactByName } from "./schedContactLink";
import { setResourceDayExceptionCore } from "./schedExceptionOps";
import { MAX_PARTY_SIZE } from "./schedParty";
import { readExceptionsRange } from "./schedRead";
import { RULE_CODES, RULE_MATRIX } from "./schedRules";
import { isActiveStatus } from "./schedStatus";
import { assertValidTimezone, atLocalMinutes, dayBounds, isValidLocalDate } from "./schedTime";

/** Linhas por dia: uma transação por dia, com folga nos limites de leitura do Convex. */
export const MAX_IMPORT_LINES_PER_DAY = 40;
const DAY_ROWS = 300;
const MINUTE_MS = 60_000;
const DAY_MIN = 24 * 60;
const KEY_PREFIX = "import:";
const ACTOR: SchedActor = { type: "system", via: "job" };
/** Só o que a matriz trata como aviso para a equipe. */
const WARN_CODES = RULE_CODES.filter((c) => RULE_MATRIX[c].staff === "warn");

export type ImportLine = { hora: string; nomes: string[]; sinalPago?: number; observacao?: string; bloqueio?: boolean; ate?: string };
export type ImportRef = { data: string; hora: string; nomes: string[]; motivo?: string };
export type ImportDayReport = {
  /** Pessoas (um horário por pessoa) criadas agora. */
  criados: number;
  bloqueiosCriados: number;
  /** Linhas que uma rodada anterior já tinha criado (mesmo que a equipe tenha mexido no horário depois). */
  jaImportados: number;
  /** Já importadas, ainda ativas, mas com sinal ou observação diferentes da lista: a importação não sobrescreve. */
  divergentes: ImportRef[];
  /** Já há na agenda, no mesmo horário, alguém com esse nome marcado por outro caminho: não duplica. */
  jaNaAgenda: ImportRef[];
  /** Horário que já acabou: fica de fora. */
  passados: ImportRef[];
  /** Não coube ou é inválido: nada foi criado para a linha. */
  conflitos: ImportRef[];
  /** Criados com avisos aceitos (fora do horário, sala bloqueada...) ou grupo que ficou em salas diferentes. */
  avisos: ImportRef[];
  /** Horários cuja pessoa principal ficou sem contato: ligar à mão em Pendências. */
  semContato: ImportRef[];
  /** Importados antes e ainda ativos neste dia que não estão mais na lista: a importação nunca cancela sozinha. */
  foraDaLista: ImportRef[];
};

export const emptyImportReport = (): ImportDayReport => ({
  criados: 0, bloqueiosCriados: 0, jaImportados: 0, divergentes: [], jaNaAgenda: [], passados: [], conflitos: [], avisos: [], semContato: [], foraDaLista: [],
});

/** "9:00"/"09:00" em minutos do dia; `null` = inválida. */
export function parseImportTime(hora: string): number | null {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(hora.trim());
  if (!m || Number(m[1]) > 23) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** Hora do fim de um bloqueio: como `parseImportTime`, mas aceita "24:00". */
const parseEnd = (ate: string) => (ate.trim() === "24:00" ? DAY_MIN : parseImportTime(ate));
// split em vez de replace: o guarda da porta única (schedulingPort.test) lê `.replace(` como escrita.
const flat = (s: string | undefined) => (s ?? "").split(/\s+/).filter(Boolean).join(" ");

/** Bloqueio criado por uma rodada: fica na auditoria do dia (`importDayEntityId`), a memória que a exceção apagada não tem. */
export type ImportedBlock = { startMin: number; endMin: number; exceptionId: string };
export const IMPORT_DAY_ENTITY = "schedImportDay";
export const importDayEntityId = (organizationId: Id<"organizations">, data: string) => `${organizationId}:${data}`;

async function readImportedBlocks(ctx: MutationCtx, organizationId: Id<"organizations">, data: string): Promise<ImportedBlock[]> {
  const logs = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", IMPORT_DAY_ENTITY).eq("entityId", importDayEntityId(organizationId, data)))
    .take(100);
  return logs.filter((l) => l.organizationId === organizationId).flatMap((l) => (l.metadata as { blocks?: ImportedBlock[] } | undefined)?.blocks ?? []);
}

/** Chave da linha: resumo dos nomes (o texto não fica gravado: a chave sobrevive ao apagar o contato). `nth` separa linhas idênticas. */
async function lineKey(serviceId: string, data: string, min: number, nomes: string[], nth: number): Promise<string> {
  const names = nomes.map(personNameKey).sort().join("|");
  return `${KEY_PREFIX}${data}:${min}:${(await sha256Hex(`${serviceId}|${names}`)).slice(0, 24)}:${nth}`;
}

const baseKey = (key: string) => key.split("#")[0];

type BlockLine = { min: number; end: number; ref: ImportRef; src: ImportLine };
type Line = { min: number; startTime: number; nomes: string[]; ref: ImportRef; key: string; src: ImportLine };

/** Sala fixa da vez: fora do expediente a porta não procura outra sala sozinha, então quem importa tenta uma a uma. */
async function roomsFor(ctx: MutationCtx, service: Doc<"schedServices">): Promise<Doc<"schedResources">[]> {
  const req = service.requirements.find((r) => r.kind === "room");
  if (!req) return [];
  const rows = await ctx.db
    .query("schedResources")
    .withIndex("by_organization", (q) => q.eq("organizationId", service.organizationId))
    .take(100);
  return rows
    .filter((r) => r.active && r.kind === "room" && (!req.resourceIds || req.resourceIds.length === 0 || req.resourceIds.includes(r._id)))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

const reasonOf = (f: BookFailure) => f.violations.map((x) => x.message).join(" ") || "Não coube nesse horário.";

export async function importAgendaDayCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; serviceId: Id<"schedServices">; data: string; itens: ImportLine[]; now: number }
): Promise<{ report: ImportDayReport; blocks: ImportedBlock[] }> {
  const { organizationId, data, now } = args;
  if (!isValidLocalDate(data)) throw new ConvexError(`Data inválida: ${data}. Use o formato AAAA-MM-DD.`);
  if (args.itens.length > MAX_IMPORT_LINES_PER_DAY) throw new ConvexError(`No máximo ${MAX_IMPORT_LINES_PER_DAY} linhas por dia (${data}).`);
  const org = await ctx.db.get(organizationId);
  if (!org) throw new ConvexError("Organização não encontrada");
  const service = await ctx.db.get(args.serviceId);
  if (!service || service.organizationId !== organizationId || !service.active) throw new ConvexError("Serviço não encontrado ou arquivado.");
  const tz = assertValidTimezone(org.settings.timezone);
  const durationMs = service.durationMin * MINUTE_MS;
  const out = emptyImportReport();

  const day = dayBounds(data, tz);
  const existing = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_start", (q) => q.eq("organizationId", organizationId).gte("startTime", day.start).lt("startTime", day.end))
    .take(DAY_ROWS + 1);
  if (existing.length > DAY_ROWS) throw new ConvexError(`Há horários demais em ${data} para importar com segurança.`);
  const importedKeys = new Set(existing.flatMap((a) => (a.idempotencyKey?.startsWith(KEY_PREFIX) ? [baseKey(a.idempotencyKey)] : [])));

  const seen = new Map<string, number>();
  const lines: Line[] = [];
  const invalid = new Set<string>();
  const blocks: BlockLine[] = [];
  for (const src of args.itens) {
    const min = parseImportTime(src.hora);
    const nomes = src.nomes.map((n) => n.trim());
    const ref: ImportRef = { data, hora: min === null ? src.hora : hhmm(min), nomes };
    const bad = (motivo: string) => out.conflitos.push({ ...ref, motivo });
    if (min === null) {
      bad("Hora inválida: use HH:MM.");
      continue;
    }
    if (src.bloqueio === true) {
      const end = src.ate === undefined ? Math.min(DAY_MIN, min + service.durationMin) : parseEnd(src.ate);
      if (end === null || end <= min) bad("Fim do bloqueio inválido: use HH:MM, depois do início.");
      else blocks.push({ min, end, ref, src });
      continue;
    }
    if (nomes.length < 1 || nomes.length > MAX_PARTY_SIZE || nomes.some((n) => personNameKey(n) === "")) {
      bad(`Informe de 1 a ${MAX_PARTY_SIZE} nomes.`);
      continue;
    }
    // Conta linhas iguais ANTES de qualquer descarte: a chave da segunda não pode depender do que já aconteceu com a primeira.
    const same = await lineKey(service._id, data, min, nomes, 0);
    const nth = seen.get(same) ?? 0;
    seen.set(same, nth + 1);
    const key = nth === 0 ? same : await lineKey(service._id, data, min, nomes, nth);
    if (src.sinalPago !== undefined && !(src.sinalPago >= 0.01 && src.sinalPago <= 100_000)) {
      bad("Valor do sinal inválido.");
      invalid.add(key);
      continue;
    }
    lines.push({ min, startTime: atLocalMinutes(data, min, tz), nomes, ref, src, key });
  }

  const newBlocks = await importBlocks(ctx, { organizationId, data, tz, service, now }, blocks, out);

  const listed = new Set([...lines.map((l) => l.key), ...invalid]);
  for (const a of existing) {
    const key = a.idempotencyKey;
    if (!key?.startsWith(KEY_PREFIX) || a.serviceId !== service._id || listed.has(baseKey(key)) || !isActiveStatus(a.status) || a.endTime <= now) continue;
    out.foraDaLista.push({ data, hora: hhmm(Math.round((a.startTime - day.start) / MINUTE_MS)), nomes: [a.guestName ?? a.contactName ?? "Sem nome"] });
  }

  const rooms = await roomsFor(ctx, service);
  // Grupos maiores primeiro: quem vem só cabe em qualquer sala, o grupo não.
  const ordered = [...lines].sort((a, b) => a.min - b.min || b.nomes.length - a.nomes.length);
  for (const line of ordered) {
    if (importedKeys.has(line.key)) {
      out.jaImportados++;
      const was = existing.find((a) => (a.idempotencyKey === line.key || a.idempotencyKey === `${line.key}#0`) && isActiveStatus(a.status));
      const cents = line.src.sinalPago === undefined ? undefined : Math.round(line.src.sinalPago * 100);
      const diff = was ? [cents !== undefined && was.depositPaid?.cents !== cents ? "sinal" : "", line.src.observacao !== undefined && flat(was.notes) !== flat(line.src.observacao).slice(0, 500) ? "observação" : ""].filter(Boolean) : [];
      if (diff.length > 0) out.divergentes.push({ ...line.ref, motivo: `${diff.join(" e ")} diferente do que está na agenda: corrija no horário.` });
      continue;
    }
    if (line.startTime + durationMs <= now) {
      out.passados.push(line.ref);
      continue;
    }
    const names = new Set(line.nomes.map(personNameKey));
    const twin = existing.find(
      (a) => a.startTime === line.startTime && isActiveStatus(a.status) && !isExpiredProposalRow(a) && !a.idempotencyKey?.startsWith(KEY_PREFIX) && [a.guestName, a.contactName].some((n) => n !== undefined && names.has(personNameKey(n)))
    );
    if (twin) {
      out.jaNaAgenda.push(line.ref);
      continue;
    }
    await importLine(ctx, { organizationId, service, rooms, now }, line, out);
  }
  return { report: out, blocks: newBlocks };
}

type Base = Omit<BookArgs, "partyKey" | "conflictToQueue" | "rescheduleOfId">;
const FORCE = { force: WARN_CODES as string[] };

/** Uma pessoa: sem aviso nenhum se der; senão a sala com menos avisos (a porta, forçada, ficaria com a primeira, mesmo fechada). */
async function bookSolo(ctx: MutationCtx, rooms: Doc<"schedResources">[], base: Base): Promise<BookResult> {
  const clean = await bookAppointmentCore(ctx, base);
  if (clean.ok) return clean;
  if (rooms.length === 0) return await bookAppointmentCore(ctx, { ...base, ...FORCE });
  // Sala fechada ou bloqueada pesa mais que fora do horário (a fechada não acusa os dois).
  const weigh = (codes: string[]) => codes.reduce((n, c) => n + (c === "RESOURCE_CLOSED" || c === "RESOURCE_BLOCKED" ? 10 : 1), 0);
  let best: { args: BookArgs; weight: number } | null = null;
  let refused: BookFailure = clean;
  for (const room of rooms) {
    const args: BookArgs = { ...base, ...FORCE, resourceIds: [room._id], allowResourceFallback: false };
    const p = await bookAppointmentCore(ctx, { ...args, mode: "preview" });
    if (!p.ok) refused = p;
    else {
      const weight = weigh(p.warnings.map((w) => w.code));
      if (!best || weight < best.weight) best = { args, weight };
    }
  }
  return best ? await bookAppointmentCore(ctx, best.args) : refused;
}

/** Grupo: `splitParty` = a porta planeja o grupo inteiro. Sem ele, ela separaria sem dizer: tenta antes cada sala em que todos cabem. */
async function bookGroup(ctx: MutationCtx, env: { service: Doc<"schedServices">; rooms: Doc<"schedResources">[] }, base: Base, others: string[]) {
  if (env.service.splitParty !== true) {
    const fits = env.rooms.filter((r) => r.capacity > others.length);
    for (const force of [{}, FORCE]) {
      for (const room of fits) {
        const pin = { resourceIds: [room._id] };
        const r = await bookPartyCore(ctx, { ...base, ...force, ...pin, allowResourceFallback: false, companions: others.map((guestName) => ({ guestName, ...pin })) });
        if (r.ok) return r;
      }
    }
  }
  return await bookPartyCore(ctx, { ...base, ...FORCE, companions: others.map((guestName) => ({ guestName })) });
}

async function importLine(
  ctx: MutationCtx,
  env: { organizationId: Id<"organizations">; service: Doc<"schedServices">; rooms: Doc<"schedResources">[]; now: number },
  line: Line,
  out: ImportDayReport
): Promise<void> {
  const { organizationId, now } = env;
  // Em grupo só a pessoa principal se liga a um contato (regra da porta, `partyPrincipal`).
  const main = await unambiguousContactByName(ctx, organizationId, line.nomes[0], null);
  const depositPaid = line.src.sinalPago === undefined ? undefined : depositPaidOf(Math.round(line.src.sinalPago * 100), undefined, now);
  const base = {
    organizationId,
    actor: ACTOR,
    origin: "import" as const,
    serviceId: env.service._id,
    startTime: line.startTime,
    guestName: line.nomes[0],
    ...(main ? { contactId: main._id } : {}),
    ...(depositPaid ? { depositPaid } : {}),
    ...(line.src.observacao ? { notes: line.src.observacao } : {}),
    initialStatus: "scheduled" as const,
    idempotencyKey: line.key,
    now,
  };

  let ids: Id<"schedAppointments">[];
  if (line.nomes.length > 1) {
    const r = await bookGroup(ctx, env, base, line.nomes.slice(1));
    if (!r.ok) {
      out.conflitos.push({ ...line.ref, motivo: reasonOf(r) });
      return;
    }
    if (r.duplicate) {
      out.jaNaAgenda.push(line.ref);
      return;
    }
    ids = r.appointmentIds;
  } else {
    const r = await bookSolo(ctx, env.rooms, base);
    if (!r.ok) {
      out.conflitos.push({ ...line.ref, motivo: reasonOf(r) });
      return;
    }
    if ("preview" in r) throw new ConvexError("Resposta inesperada da agenda.");
    if (!r.created) {
      out.jaNaAgenda.push(line.ref);
      return;
    }
    ids = [r.appointmentId];
  }

  out.criados += ids.length;
  const forced = new Set<string>();
  const places = new Set<string>();
  const roomIds = new Set<string>(env.rooms.map((r) => r._id));
  for (const id of ids) {
    const a = await ctx.db.get(id);
    for (const code of a?.forcedRules ?? []) forced.add(code);
    places.add((a?.resources ?? []).flatMap((r) => (roomIds.has(r.resourceId) ? [r.resourceId] : [])).sort().join("|"));
  }
  if (places.size > 1) forced.add("grupo em salas diferentes");
  if (!main) out.semContato.push(line.ref);
  if (forced.size > 0) out.avisos.push({ ...line.ref, motivo: [...forced].join(", ") });
}

/** "Fechado": bloqueia as salas (ou o recurso que o serviço exige) naquele trecho. Com gente marcada em cima, não mexe: vai ao relatório. */
async function importBlocks(
  ctx: MutationCtx,
  env: { organizationId: Id<"organizations">; data: string; tz: string; service: Doc<"schedServices">; now: number },
  blocks: BlockLine[],
  out: ImportDayReport
): Promise<ImportedBlock[]> {
  const created: ImportedBlock[] = [];
  const before = await readImportedBlocks(ctx, env.organizationId, env.data);
  const sameSpan = (a: { startMin: number; endMin: number }, b: { startMin: number; endMin: number }) => a.startMin === b.startMin && a.endMin === b.endMin;
  if (blocks.length === 0 && before.length === 0) return created;
  const resourceKind = env.service.requirements.some((r) => r.kind === "room") ? ("room" as const) : env.service.requirements[0]?.kind;
  if (!resourceKind) throw new ConvexError("O serviço não usa nenhum recurso para bloquear.");
  const current = await readExceptionsRange(ctx, env.organizationId, env.data, env.data);
  const taken = current.rows
    .filter((e) => e.resourceId === undefined && (e.resourceKind === undefined || e.resourceKind === resourceKind))
    .flatMap((e) => (e.mode === "closed" ? [{ startMin: 0, endMin: DAY_MIN }] : e.mode === "block" ? (e.intervals ?? []) : []));
  const alive = new Set<string>(current.rows.map((e) => e._id));
  for (const old of before) {
    if (!alive.has(old.exceptionId) || blocks.some((b) => sameSpan({ startMin: b.min, endMin: b.end }, old))) continue;
    out.foraDaLista.push({ data: env.data, hora: hhmm(old.startMin), nomes: [], motivo: `Bloqueio até ${hhmm(old.endMin)}` });
  }
  for (const b of blocks) {
    const interval = { startMin: b.min, endMin: b.end };
    // Já importado (mesmo que a equipe tenha reaberto depois) ou já coberto por outro fechamento.
    if (before.some((x) => sameSpan(x, interval)) || taken.some((i) => i.startMin <= interval.startMin && i.endMin >= interval.endMin)) {
      out.jaImportados++;
      continue;
    }
    if (dayBounds(env.data, env.tz).start + b.end * MINUTE_MS <= env.now) {
      out.passados.push(b.ref);
      continue;
    }
    const change = {
      organizationId: env.organizationId, actor: ACTOR, resourceKind, fromLocalDate: env.data, kind: "block" as const, intervals: [interval],
      reasonCode: "other" as const, ...(b.src.observacao ? { reason: b.src.observacao } : {}), now: env.now,
    };
    const preview = await setResourceDayExceptionCore(ctx, { ...change, mode: "preview" });
    if (preview.affected > 0) {
      out.conflitos.push({ ...b.ref, motivo: `Bloqueio não aplicado: há ${preview.affected} horário(s) marcado(s) nesse trecho.` });
      continue;
    }
    const done = await setResourceDayExceptionCore(ctx, { ...change, mode: "commit", expectedAffected: 0 });
    created.push({ ...interval, exceptionId: done.exceptionIds[0] });
    taken.push(interval);
    out.bloqueiosCriados++;
  }
  return created;
}
