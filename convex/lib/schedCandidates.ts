/**
 * Agenda v2 — geração de horários candidatos de um dia (puro).
 *
 * Para cada início da grade (minutos de hora LOCAL ancorados na meia-noite
 * local — abertura às 08:10 com passo 30 começa em 08:30), tenta montar um
 * plano de recursos que atenda todos os requisitos do serviço: papel mais
 * escasso primeiro, retrocesso curto, até `maxPerStart` planos por início.
 *
 * Decisões desta implementação (o plano não fixa):
 *  - o NÚCLEO do serviço precisa caber num intervalo aberto (menos bloqueios e
 *    compromissos internos); folgas podem passar do expediente;
 *  - `basis: "block"` (padrão) exige que o BLOCO não ultrapasse a capacidade
 *    (folga conta; é o que IA e link público veem); `basis: "core"` exige só o
 *    núcleo (visão da equipe, que pode furar folga mas nunca capacidade);
 *  - um recurso atende no máximo um papel por plano.
 */

import {
  type AllocationLite,
  assertUnits,
  type Interval,
  MAX_BLOCK_MIN,
  peakUnits,
  type ResourceDay,
  type ResourceLite,
  type SchedId,
  usableIntervals,
} from "./schedAvailability";
import { canStaffParty, distributeParty, isSharedRequirement, partyDemand, staffParty } from "./schedParty";
import { atLocalMinutes, dayBounds, type LocalDate, minutesOfDay } from "./schedTime";

export type ServiceRequirementLite = {
  role: string;
  kind: "person" | "room" | "equipment";
  resourceIds?: SchedId[]; // ausente/vazio = qualquer ativo do kind (e da tag)
  tag?: string;
  units?: number; // ausente = 1
  exclusive?: boolean; // true = ocupa a capacidade inteira do recurso
};
export type ServiceLite = {
  _id: SchedId;
  name: string;
  durationMin: number;
  variants?: Array<{ key: string; name: string; durationMin: number }>;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  requirements: ServiceRequirementLite[];
  slotIntervalMin?: number;
  /** Grupo que não cabe junto pode ir para salas diferentes (`schedParty.distributeParty`). */
  splitParty?: boolean;
};
export type Candidate = {
  startTime: number;
  endTime: number;
  blockStart: number;
  blockEnd: number;
  plan: Array<{ role: string; resourceId: SchedId; units: number }>;
  /** Só quando o grupo NÃO cabe junto (serviço com `splitParty`): recursos de cada pessoa, na ordem dos requisitos. `plan` é o da 1ª. */
  splitMembers?: SchedId[][];
  /** O grupo fica em SALAS diferentes (com `splitMembers`; só o equipamento diferente não conta). */
  separateRooms?: boolean;
};

const MINUTE_MS = 60_000;
const DEFAULT_MAX_PER_START = 3;

/** Duração efetiva em minutos (variante, se houver). Lança se `variantKey` não existe. */
export function durationFor(service: Pick<ServiceLite, "durationMin" | "variants">, variantKey?: string): number {
  if (variantKey === undefined) return service.durationMin;
  const v = service.variants?.find((x) => x.key === variantKey);
  if (!v) throw new Error(`Variação de serviço desconhecida: "${variantKey}".`);
  return v.durationMin;
}

export function requirementMatches(resource: ResourceLite, req: ServiceRequirementLite): boolean {
  if (!resource.active || resource.kind !== req.kind) return false;
  if (req.resourceIds && req.resourceIds.length > 0 && !req.resourceIds.includes(resource._id)) return false;
  if (req.tag !== undefined && !(resource.tags ?? []).includes(req.tag)) return false;
  return true;
}

/** Unidades que o requisito consome no recurso (`exclusive` = capacidade inteira). */
export function unitsFor(req: ServiceRequirementLite, resource: Pick<ResourceLite, "capacity">): number {
  const units = req.exclusive ? resource.capacity : (req.units ?? 1);
  assertUnits(units); // lança para 0, negativo ou fracionário (inclui exclusive em recurso de capacidade < 1)
  return units;
}

function coveredBy(intervals: Interval[], start: number, end: number): boolean {
  return intervals.some((iv) => iv.start <= start && iv.end >= end);
}

type CandidateTiming = Pick<Candidate, "startTime" | "endTime" | "blockStart" | "blockEnd">;

/** Unidades livres do recurso no horário (0 = fechado, bloqueado, fora do expediente ou cheio). */
function freeUnits(day: ResourceDay, usable: Interval[], c: CandidateTiming, basis: "core" | "block"): number {
  if (day.closed || !coveredBy(usable, c.startTime, c.endTime)) return 0;
  const rows: AllocationLite[] = day.allocations;
  const peak = basis === "core" ? peakUnits(rows, c.startTime, c.endTime, "core") : peakUnits(rows, c.blockStart, c.blockEnd, "block");
  return Math.max(0, day.resource.capacity - peak);
}

function resourceFits(
  day: ResourceDay,
  usable: Interval[],
  req: ServiceRequirementLite,
  c: CandidateTiming,
  basis: "core" | "block",
  partySize = 1
): boolean {
  if (day.closed) return false;
  unitsFor(req, day.resource); // valida (lança para unidades inválidas)
  // Grupo: sala/equipamento pede unidades × pessoas do MESMO recurso; profissional, as do requisito (um por pessoa).
  const units = partyDemand(req, day.resource.capacity, partySize).unitsOnResource;
  return units <= freeUnits(day, usable, c, basis);
}

function byPreference(preferred: Set<SchedId>) {
  return (a: ResourceLite, b: ResourceLite): number => {
    const pa = preferred.has(a._id) ? 0 : 1;
    const pb = preferred.has(b._id) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a._id < b._id ? -1 : a._id > b._id ? 1 : 0;
  };
}

/** Passo em minutos de hora local; para cada início tenta montar o plano (papel mais escasso primeiro, retrocesso curto). */
export function generateCandidates(input: {
  date: LocalDate;
  tz: string;
  gridMinutes: number;
  service: ServiceLite;
  variantKey?: string;
  day: Map<SchedId, ResourceDay>;
  earliest: number;
  latest: number; // antecedência mínima e janela máxima já resolvidas pela origem
  preferredResourceIds?: SchedId[];
  maxPerStart?: number; // planos alternativos por início; default 3
  basis?: "core" | "block"; // default "block"
  /** Pessoas no mesmo horário (1–4; default 1): ver `schedParty.ts` (um profissional por pessoa, mesma sala para todas). */
  partySize?: number;
  /** Só este início (UTC ms), dentro ou fora da grade: a porta confere o horário pedido, não procura outros. */
  onlyStart?: number;
}): Candidate[] {
  const { date, tz, service, day, earliest, latest } = input;
  const step = service.slotIntervalMin ?? input.gridMinutes;
  if (!Number.isInteger(step) || step < 1 || step > 1440) throw new Error("Passo da grade inválido.");
  const maxPerStart = Math.max(1, input.maxPerStart ?? DEFAULT_MAX_PER_START);
  const basis = input.basis ?? "block";
  const partySize = input.partySize ?? 1;
  const durationMin = durationFor(service, input.variantKey);
  const blockMin = durationMin + service.bufferBeforeMin + service.bufferAfterMin;
  if (durationMin <= 0 || blockMin > MAX_BLOCK_MIN) return [];
  if (service.requirements.length === 0) return [];
  const preferred = new Set(input.preferredResourceIds ?? []);
  const resources = [...day.values()].map((d) => d.resource).sort(byPreference(preferred));

  const usableByResource = new Map<SchedId, Interval[]>();
  for (const [id, rd] of day) usableByResource.set(id, usableIntervals(rd));

  // Dia de exatamente 24 h: minuto local m = início do dia + m min (sem Intl por candidato).
  // Dias de 23/25 h (horário de verão) convertem pelo conversor oficial.
  const bounds = dayBounds(date, tz);
  const plainDay = bounds.end - bounds.start === 1440 * MINUTE_MS;

  /** Minuto local da grade em UTC ms; `null` = hora inexistente (salto do horário de verão). */
  const startAt = (m: number): number | null => {
    if (plainDay) return bounds.start + m * MINUTE_MS;
    const at = atLocalMinutes(date, m, tz);
    // Hora inexistente (salto) cai em outro minuto local: a regra OFF_GRID a recusaria, então não oferece.
    return minutesOfDay(at, tz) === m ? at : null;
  };

  /** Planos em que cada recurso compartilhado comporta o grupo INTEIRO (ou a pessoa única). */
  const togetherPlans = (c: CandidateTiming): Candidate["plan"][] => {
    // Elegíveis por requisito neste início.
    const eligible: ResourceLite[][] = service.requirements.map((req) =>
      resources.filter((r) => {
        if (!requirementMatches(r, req)) return false;
        return resourceFits(day.get(r._id)!, usableByResource.get(r._id)!, req, c, basis, partySize);
      })
    );
    if (eligible.some((list) => list.length === 0)) return [];
    // Grupo: profissionais suficientes para TODAS as pessoas ao mesmo tempo (um por pessoa, sem repetir).
    if (partySize > 1) {
      const staff = eligible.filter((_, i) => service.requirements[i].kind === "person").map((list) => list.map((r) => r._id));
      if (!canStaffParty(staff, partySize)) return [];
    }

    // Papel mais escasso primeiro (empate: ordem declarada); DFS com retrocesso.
    const order = service.requirements
      .map((_, i) => i)
      .sort((a, b) => eligible[a].length - eligible[b].length || a - b);
    const chosen: Array<ResourceLite | undefined> = service.requirements.map(() => undefined);
    const used = new Set<SchedId>();
    const plans: Candidate["plan"][] = [];
    const dfs = (depth: number): void => {
      if (plans.length >= maxPerStart) return;
      if (depth === order.length) {
        plans.push(
          service.requirements.map((req, i) => ({
            role: req.role,
            resourceId: chosen[i]!._id,
            units: unitsFor(req, chosen[i]!),
          }))
        );
        return;
      }
      const idx = order[depth];
      for (const r of eligible[idx]) {
        if (used.has(r._id)) continue;
        used.add(r._id);
        chosen[idx] = r;
        dfs(depth + 1);
        chosen[idx] = undefined;
        used.delete(r._id);
        if (plans.length >= maxPerStart) return;
      }
    };
    dfs(0);
    return plans;
  };

  const splitPlan = (c: CandidateTiming): Pick<Candidate, "plan" | "splitMembers" | "separateRooms"> | null => {
    const byReq: SchedId[][] = service.requirements.map(() => []);
    const taken = new Set<SchedId>();
    const staffReqs: Array<{ index: number; pool: SchedId[] }> = [];
    for (const [index, req] of service.requirements.entries()) {
      const pool = resources.filter((r) => requirementMatches(r, req) && !taken.has(r._id));
      if (!isSharedRequirement(req)) {
        staffReqs.push({ index, pool: pool.filter((r) => resourceFits(day.get(r._id)!, usableByResource.get(r._id)!, req, c, basis)).map((r) => r._id) });
        continue;
      }
      const seats = pool.map((r) => ({ id: r._id, seats: Math.floor(freeUnits(day.get(r._id)!, usableByResource.get(r._id)!, c, basis) / unitsFor(req, r)) }));
      const placed = distributeParty(seats, partySize);
      if (!placed) return null;
      byReq[index] = placed;
      for (const id of placed) taken.add(id);
    }
    const staff = staffParty(staffReqs.map((x) => x.pool), partySize);
    if (!staff) return null;
    for (const [i, x] of staffReqs.entries()) byReq[x.index] = staff[i];
    const splitMembers = Array.from({ length: partySize }, (_, person) => byReq.map((ids) => ids[person]));
    return {
      plan: service.requirements.map((req, i) => ({ role: req.role, resourceId: splitMembers[0][i], units: unitsFor(req, day.get(splitMembers[0][i])!.resource) })),
      splitMembers,
      // Só a SALA conta como "separados": duas macas na mesma sala = juntos.
      ...(service.requirements.some((req, i) => req.kind === "room" && new Set(byReq[i]).size > 1) ? { separateRooms: true } : {}),
    };
  };

  const out: Candidate[] = [];
  const seenStarts = new Set<number>();
  for (let m = 0; m < (input.onlyStart !== undefined ? step : 1440); m += step) {
    const startTime = input.onlyStart ?? startAt(m);
    if (startTime === null) continue;
    if (seenStarts.has(startTime)) continue;
    seenStarts.add(startTime);
    if (startTime < earliest || startTime > latest) continue;
    const c = {
      startTime,
      endTime: startTime + durationMin * MINUTE_MS,
      blockStart: startTime - service.bufferBeforeMin * MINUTE_MS,
      blockEnd: startTime + (durationMin + service.bufferAfterMin) * MINUTE_MS,
    };

    const plans = togetherPlans(c);
    for (const plan of plans) out.push({ ...c, plan });
    // Juntos vence sempre: só divide o grupo quando não há recurso para todos.
    if (plans.length === 0 && partySize > 1 && service.splitParty === true) {
      const split = splitPlan(c);
      if (split) out.push({ ...c, ...split });
    }
  }
  return out;
}
