/**
 * Marcação rápida (PURO): o formulário curto aberto por um horário vazio da grade ou pelo "+". Um nome basta; contato, pessoas, sinal e observação são
 * opcionais. Vira os argumentos de `bookAppointment`; regra, vaga e aviso continuam com o servidor.
 */
import { t } from "@lingui/core/macro";
import type { Id } from "../../convex/_generated/dataModel";
import { computeDayAvailability, mergeIntervals, subtractIntervals, usableIntervals, type ExceptionLite, type Interval, type ResourceLite } from "../../convex/lib/schedAvailability";
import { nextHalfHour } from "./agendaGrid";
import { parseMoneyCents } from "./agendaPaid";
import type { AgendaView } from "./agendaViewParams";
import { isValidLocalDate, parseMinutes, weekDateKeys, zonedAtMinutes, zonedMinutes, zonedToday, type LocalDate } from "./agendaZone";
import { classifyViolations, parseSchedRulesError, pinsForService, readAlternatives, type BookArgs, type OfferedSlot, type ServiceLike, type ViolationView } from "./bookingFlow";

export const QUICK_PEOPLE = [1, 2, 3, 4] as const;

export interface QuickForm {
  name: string;
  /** Contato escolhido na sugestão; digitar outro nome solta. */
  contactId: string | null;
  people: number;
  /** Nomes de quem vem junto (opcionais). */
  others: string[];
  deposit: string;
  notes: string;
  serviceId: string;
  variantKey: string;
  date: LocalDate;
  time: string;
  /** Sala ou profissional pedido; vazio = o servidor escolhe. */
  resourceId: string;
}

export interface QuickErrors {
  name?: string;
  service?: string;
  date?: string;
  time?: string;
  deposit?: string;
}

export function quickErrors(f: QuickForm): QuickErrors {
  const out: QuickErrors = {};
  if (f.name.trim() === "") out.name = t`Informe o nome.`;
  if (f.serviceId === "") out.service = t`Escolha o serviço.`;
  if (!isValidLocalDate(f.date)) out.date = t`Informe o dia.`;
  if (parseMinutes(f.time) === null) out.time = t`Informe a hora.`;
  if (parseMoneyCents(f.deposit) === null) out.deposit = t`Valor inválido. Exemplo: 60,00.`;
  return out;
}

export type QuickBookArgs = Omit<BookArgs, "companions"> & {
  companions?: Array<{ guestName: string }>;
  guestName?: string;
  depositPaidCents?: number;
  linkByName?: boolean;
};

type QuickPlace = { _id: string; kind: string };

/** A sala (ou profissional) pedida vale para esta marcação? Grupo não prende sala; serviço que não a aceita também não. */
export function quickPin(people: number, resource: QuickPlace | undefined, service: ServiceLike | undefined): string[] {
  return people === 1 && resource ? Object.values(pinsForService({ [resource.kind]: resource._id }, service)) : [];
}

/** Onde o serviço pode ser marcado: as opções do campo de lugar da folha. */
export function quickPlaces<T extends QuickPlace>(resources: readonly T[], service: ServiceLike | undefined): T[] {
  return resources.filter((r) => quickPin(1, r, service).length > 0);
}

/** Mudou algo que o aviso levou em conta (quem, quantos, quando, o quê)? Então o aceite dado antes não vale mais. */
export function clearsAcceptance(patch: Partial<QuickForm>): boolean {
  return (["name", "contactId", "date", "time", "resourceId", "serviceId", "variantKey", "people"] as const).some((k) => patch[k] !== undefined);
}

/** Mudou quando, onde, o quê ou quantos? Então o lugar da alternativa escolhida não serve mais. Trocar o nome não o solta. */
export function dropsPicked(patch: Partial<QuickForm>): boolean {
  return (["date", "time", "serviceId", "variantKey", "people", "resourceId"] as const).some((k) => patch[k] !== undefined);
}

/** Alternativa do servidor aceita na folha: o lugar que ele ofereceu (em grupo, o que comporta todos). */
export type QuickPicked = Pick<OfferedSlot, "resourceIds" | "partyPlacement">;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Nome de quem vem junto sem nome: "Acompanhante 2" (a pessoa 2 do grupo). */
function companionNames(f: QuickForm): string[] {
  return Array.from({ length: f.people - 1 }, (_, i) => {
    const n = i + 2;
    return clean(f.others[i] ?? "") || t`Acompanhante ${n}`;
  });
}

/**
 * `null` = formulário incompleto. Uma pessoa fica na sala pedida (o servidor não troca em silêncio); grupo não prende sala: quem acha
 * o lugar de todos é o servidor. Alternativa aceita (`picked`) vai com o lugar oferecido, também em grupo: sem ele o servidor poderia recusar a
 * própria sugestão.
 */
export function quickBookArgs(
  f: QuickForm,
  ctx: { organizationId: string; tz: string; service: ServiceLike | undefined; resource?: QuickPlace; picked?: QuickPicked | null; idempotencyKey: string; force?: readonly string[] }
): QuickBookArgs | null {
  if (Object.keys(quickErrors(f)).length > 0 || !ctx.service) return null;
  const cents = parseMoneyCents(f.deposit);
  const notes = f.notes.trim().slice(0, 500);
  const offered = ctx.picked?.resourceIds ?? [];
  const pinned = offered.length > 0 ? offered : quickPin(f.people, ctx.resource, ctx.service);
  return {
    organizationId: ctx.organizationId as Id<"organizations">,
    serviceId: f.serviceId as Id<"schedServices">,
    ...(f.variantKey ? { variantKey: f.variantKey } : {}),
    startTime: zonedAtMinutes(f.date, parseMinutes(f.time)!, ctx.tz),
    ...(f.contactId ? { contactId: f.contactId as Id<"contacts"> } : { guestName: clean(f.name), linkByName: true }),
    ...(pinned.length > 0 ? { resourceIds: pinned as Id<"schedResources">[], allowResourceFallback: false as const } : {}),
    ...(f.people > 1 ? { companions: companionNames(f).map((guestName) => ({ guestName })) } : {}),
    ...(f.people > 1 && ctx.picked?.partyPlacement === "together" ? { requireTogether: true as const } : {}),
    ...(typeof cents === "number" ? { depositPaidCents: cents } : {}),
    ...(notes ? { notes } : {}),
    ...(ctx.force && ctx.force.length > 0 ? { force: [...ctx.force] } : {}),
    idempotencyKey: ctx.idempotencyKey,
  };
}

export interface QuickFailure {
  violations: ViolationView[];
  alternatives: OfferedSlot[];
  /** Só avisos: o próximo toque marca mesmo assim, aceitando exatamente estes (`force`). Vazio = há bloqueio. */
  accept: string[];
}

/** Recusa por regra traduzida para a folha; `null` = outro erro. */
export function quickFailure(error: unknown, ctx: { tz: string; now: number; durationMin?: number; accepted: readonly string[] }): QuickFailure | null {
  const rules = parseSchedRulesError(error);
  if (!rules) return null;
  const outcome = classifyViolations(rules.violations);
  return {
    violations: rules.violations,
    alternatives: readAlternatives(rules.alternatives, { ...ctx, limit: 3 }),
    accept: outcome.canForce ? [...new Set([...ctx.accepted, ...outcome.forceTokens])] : [],
  };
}

// ---------------------------------------------------------------------------
// Dia e hora iniciais de quem abre pelo "+" (sem horário tocado)
// ---------------------------------------------------------------------------

/** 08:00: sem expediente nenhum para se guiar (ou lugar aberto desde a meia-noite). */
const FALLBACK_OPENING_MIN = 480;

export interface QuickStartInput {
  view: AgendaView;
  /** Dia da tela (`?data=`). */
  date: LocalDate;
  now: number;
  tz: string;
  service: ServiceLike | undefined;
  /** Sala ou profissional já pedido (filtro da tela ou coluna). */
  resourceId?: string;
  resources: readonly ResourceLite[];
  /** Fechamentos e horários especiais (`getConfig.closures`: de hoje em diante). */
  closures: readonly ExceptionLite[];
}

/** Trechos em que dá para atender no dia: cada tipo que o serviço exige (sala, profissional) tem alguém aberto. */
function openSpans(input: QuickStartInput, date: LocalDate, closures: readonly ExceptionLite[]): Interval[] {
  const { tz, service, resources, resourceId } = input;
  const days = computeDayAvailability({ date, tz, resources: [...resources], exceptions: closures.filter((c) => c.localDate === date), allocations: [], internalEvents: [] });
  const requirements = service?.requirements ?? [];
  const groups =
    requirements.length > 0
      ? requirements.map((q) => resources.filter((r) => r.kind === q.kind && (!q.resourceIds?.length || q.resourceIds.includes(r._id))))
      : [resources.filter((r) => r.kind !== "equipment")];
  const perGroup = groups.map((group) => {
    const pinned = group.filter((r) => r._id === resourceId);
    return mergeIntervals((pinned.length > 0 ? pinned : group).flatMap((r) => {
      const day = days.get(r._id);
      return day ? usableIntervals(day) : [];
    }));
  });
  // a ∩ b = a − (a − b)
  return perGroup.reduce((a, b) => subtractIntervals(a, subtractIntervals(a, b)));
}

function openingMinute(spans: readonly Interval[], date: LocalDate, tz: string): number | null {
  if (spans.length === 0) return null;
  const eight = zonedAtMinutes(date, FALLBACK_OPENING_MIN, tz);
  const first = zonedMinutes(spans[0].start, tz);
  return first === 0 && spans[0].end > eight ? FALLBACK_OPENING_MIN : first;
}

/**
 * Dia: o da tela. Na Semana nenhum dia aparece escolhido, então é hoje (se a semana o contém) ou o primeiro dia em que se atende.
 * Hora: hoje, a próxima meia hora cheia dentro do expediente (antes de abrir ou no intervalo, a próxima abertura; depois de fechar, a próxima
 * meia hora mesmo, e o servidor avisa). Outro dia, a abertura; dia fechado, a abertura de costume.
 */
export function quickStart(input: QuickStartInput): { date: LocalDate; minute: number } {
  const { now, tz, closures } = input;
  const today = zonedToday(now, tz);
  let date = input.date;
  if (input.view === "semana") {
    const week = weekDateKeys(date);
    date = week.includes(today) ? today : (week.find((d) => openSpans(input, d, closures).length > 0) ?? date);
  }
  const spans = openSpans(input, date, closures);
  if (date === today) {
    const { hour, minute } = nextHalfHour(now, tz);
    const next = hour * 60 + minute;
    const at = zonedAtMinutes(date, next, tz);
    const span = spans.find((s) => s.end > at);
    return { date, minute: span && span.start > at ? zonedMinutes(span.start, tz) : next };
  }
  return { date, minute: openingMinute(spans, date, tz) ?? openingMinute(openSpans(input, date, []), date, tz) ?? FALLBACK_OPENING_MIN };
}

/**
 * O que "Mais opções" leva ao fluxo completo: o que está na folha agora. Ele só marca de hoje em diante (dia passado vira hoje, sem hora), e a
 * hora só sugerida, que ninguém escolheu, não vai: lá a busca mostra os horários livres do dia.
 */
export function quickMore(f: Pick<QuickForm, "date" | "time">, ctx: { today: LocalDate; suggestedTime?: string }): { date: LocalDate; minute?: number } {
  if (!isValidLocalDate(f.date) || f.date < ctx.today) return { date: ctx.today };
  const minute = f.time === ctx.suggestedTime ? null : parseMinutes(f.time);
  return minute === null ? { date: f.date } : { date: f.date, minute };
}
