/**
 * Marcação rápida (PURO): o formulário curto aberto por um horário vazio da grade. Um nome basta; contato, pessoas, sinal e observação são
 * opcionais. Vira os argumentos de `bookAppointment`; regra, vaga e aviso continuam com o servidor.
 */
import { t } from "@lingui/core/macro";
import type { Id } from "../../convex/_generated/dataModel";
import { parseMoneyCents } from "./agendaPaid";
import { parseMinutes, zonedAtMinutes, type LocalDate } from "./agendaZone";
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
  time: string;
}

export interface QuickErrors {
  name?: string;
  service?: string;
  time?: string;
  deposit?: string;
}

export function quickErrors(f: QuickForm): QuickErrors {
  const out: QuickErrors = {};
  if (f.name.trim() === "") out.name = t`Informe o nome.`;
  if (f.serviceId === "") out.service = t`Escolha o serviço.`;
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

/** A sala (ou profissional) da coluna tocada vale para esta marcação? Grupo não prende sala; serviço que não a aceita também não. */
export function quickPin(people: number, resource: QuickPlace | undefined, service: ServiceLike | undefined): string[] {
  return people === 1 && resource ? Object.values(pinsForService({ [resource.kind]: resource._id }, service)) : [];
}

/** Mudou algo que o aviso levou em conta (quem, quantos, quando, o quê)? Então o aceite dado antes não vale mais. */
export function clearsAcceptance(patch: Partial<QuickForm>): boolean {
  return (["name", "contactId", "time", "serviceId", "variantKey", "people"] as const).some((k) => patch[k] !== undefined);
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Nome de quem vem junto sem nome: "Acompanhante 2" (a pessoa 2 do grupo). */
function companionNames(f: QuickForm): string[] {
  return Array.from({ length: f.people - 1 }, (_, i) => {
    const n = i + 2;
    return clean(f.others[i] ?? "") || t`Acompanhante ${n}`;
  });
}

/**
 * `null` = formulário incompleto. Uma pessoa fica na sala da coluna clicada (o servidor não troca em silêncio); grupo não prende sala: quem acha
 * o lugar de todos é o servidor.
 */
export function quickBookArgs(
  f: QuickForm,
  ctx: { organizationId: string; date: LocalDate; tz: string; service: ServiceLike | undefined; resource?: QuickPlace; idempotencyKey: string; force?: readonly string[] }
): QuickBookArgs | null {
  if (Object.keys(quickErrors(f)).length > 0 || !ctx.service) return null;
  const cents = parseMoneyCents(f.deposit);
  const notes = f.notes.trim().slice(0, 500);
  const pinned = quickPin(f.people, ctx.resource, ctx.service);
  return {
    organizationId: ctx.organizationId as Id<"organizations">,
    serviceId: f.serviceId as Id<"schedServices">,
    ...(f.variantKey ? { variantKey: f.variantKey } : {}),
    startTime: zonedAtMinutes(ctx.date, parseMinutes(f.time)!, ctx.tz),
    ...(f.contactId ? { contactId: f.contactId as Id<"contacts"> } : { guestName: clean(f.name), linkByName: true }),
    ...(pinned.length > 0 ? { resourceIds: pinned as Id<"schedResources">[], allowResourceFallback: false as const } : {}),
    ...(f.people > 1 ? { companions: companionNames(f).map((guestName) => ({ guestName })) } : {}),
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
