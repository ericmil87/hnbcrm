/**
 * PORTA ÚNICA de "mover lead de etapa" (T03).
 *
 * TODA mudança de `leads.stageId` passa por `moveLeadToStageCore` — Kanban,
 * lote, painel do lead, desfecho da Central, REST/MCP, tool `moveThisLead` do
 * atendente, avanço pós-BANT, copiloto e o `demoSim`. O teste de build
 * `leadStageMovePort.test.ts` quebra se um `ctx.db.patch(…, { stageId })`
 * aparecer fora deste arquivo.
 *
 * O núcleo concentra:
 *  - validação (etapa existe, é da org do lead e do funil de destino);
 *  - a regra de fechamento (etapa `isClosedWon`/`isClosedLost` carimba
 *    `closedAt`/`closedType`/`closedReason`/`value`; etapa aberta LIMPA os
 *    campos de fechamento = reabrir);
 *  - `stageEnteredAt` (instante em que o lead entrou na etapa atual);
 *  - audit + activity com o `actorType` real (humano, IA, API, automação);
 *  - na perda, o encerramento dos retornos do Atendente IA ainda agendados;
 *  - webhooks: `lead.stage_changed` (agora com `closedType`) e, UMA vez por
 *    fechamento, `lead.won` / `lead.lost`.
 *
 * "Uma vez por fechamento": mover entre duas etapas do MESMO tipo fechado
 * (ex.: "Ganho" → "Ganho — pago") não é um fechamento novo — o `closedAt`
 * original fica e nenhum `lead.won` é reemitido. Ganho → Perdido é um
 * fechamento novo (emite `lead.lost`). Mover para a MESMA etapa é no-op.
 */
import { ConvexError } from "convex/values";
import { MutationCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { buildAuditDescription } from "./auditDescription";
import { sanitizeFollowUpNote } from "./followUpNote";
import { endFollowUpsOfLostLead } from "./followUpOps";
import { foldForSearch } from "./searchFold";
import { LOST_REASON_TEXT } from "./lostReasonText";
import { isLostReasonKey, LOST_REASON_KEYS, type LostReasonKey } from "./lostReasons";
import { scheduleWebhookEvent } from "./webhookDispatch";
import { bumpStageMove, type MemberClosure } from "./metricsHooks";
import { leadClosurePatch, type ReplyScan } from "./leadAssign";

export type StageMoveActorType = "human" | "ai" | "api" | "automation";

/** Quem moveu. `memberId` ausente só para automação sem membro. */
export type StageMoveActor = {
  type: StageMoveActorType;
  memberId?: Id<"teamMembers">;
};

export type ClosedType = "won" | "lost";

type StageFlags = { isClosedWon?: boolean; isClosedLost?: boolean };

export function closedTypeOfStage(stage: StageFlags | null | undefined): ClosedType | null {
  if (stage?.isClosedWon) return "won";
  if (stage?.isClosedLost) return "lost";
  return null;
}

/** actorType gravado em `activities`/`auditLogs` (automação = "system"). */
export function recordActorType(type: StageMoveActorType): "human" | "ai" | "api" | "system" {
  return type === "automation" ? "system" : type;
}

/** Ator a partir de um membro autenticado no app (IA logada vira "ai"). */
export function actorFromMember(member: Pick<Doc<"teamMembers">, "_id" | "type">): StageMoveActor {
  return { type: member.type === "ai" ? "ai" : "human", memberId: member._id };
}

/** Motivo de fechamento vindo de modelo/API: saneado (sem URL/telefone/doc) e curto. */
export const CLOSE_REASON_MAX = 200;
export function sanitizeCloseReason(raw: unknown): string {
  return sanitizeFollowUpNote(raw).slice(0, CLOSE_REASON_MAX).trim();
}

/**
 * Patch de fechamento para a etapa de destino (puro). Mantido por
 * compatibilidade; a lógica completa (sem re-carimbar fechamento do mesmo
 * tipo) está em `planStageMove`.
 */
export function stageClosePatch(
  stage: StageFlags | null,
  now: number,
  opts: { closedReason?: string; finalValue?: number } = {}
): Record<string, unknown> {
  return planStageMove(null, stage, now, opts).closePatch;
}

/**
 * Perda: um motivo novo substitui o par (texto, chave), para nada do anterior sobrar. Texto novo sem
 * chave apaga a chave; chave diferente da gravada, sem texto, apaga o texto.
 */
function supersededLossReason(
  lead: Partial<Pick<Doc<"leads">, "closedReason" | "lossReasonKey">> | null,
  opts: { closedReason?: string; lossReasonKey?: string }
): { closedReason?: undefined; lossReasonKey?: undefined } {
  if (opts.lossReasonKey === undefined) {
    return opts.closedReason && opts.closedReason !== lead?.closedReason ? { lossReasonKey: undefined } : {};
  }
  const replaced = lead?.lossReasonKey !== opts.lossReasonKey;
  return replaced && !opts.closedReason ? { closedReason: undefined } : {};
}

/**
 * Plano puro de uma mudança de etapa: o patch de fechamento e se ela é um
 * fechamento NOVO (que emite `lead.won`/`lead.lost`).
 */
export function planStageMove(
  lead: (Pick<Doc<"leads">, "closedAt" | "closedType"> & Partial<Pick<Doc<"leads">, "closedReason" | "lossReasonKey">>) | null,
  stage: StageFlags | null,
  now: number,
  opts: {
    closedReason?: string;
    finalValue?: number;
    lossReasonKey?: string;
    lostFromStageId?: Id<"stages">;
  } = {}
): {
  closePatch: Record<string, unknown>;
  closedType: ClosedType | null;
  closureEvent: ClosedType | null;
  reopened: boolean;
  closedAt: number | null;
} {
  const closedType = closedTypeOfStage(stage);
  const wasClosed = !!lead?.closedType;
  const patch: Record<string, unknown> = {};
  if (closedType) {
    const sameClosure = lead?.closedType === closedType && lead?.closedAt !== undefined;
    const closedAt = sameClosure ? lead!.closedAt! : now;
    patch.closedAt = closedAt;
    patch.closedType = closedType;
    if (opts.closedReason) patch.closedReason = opts.closedReason;
    else if (!sameClosure) patch.closedReason = undefined; // motivo de um fechamento anterior não vale
    if (opts.finalValue !== undefined) patch.value = opts.finalValue;
    if (closedType === "lost") {
      if (opts.lossReasonKey !== undefined) patch.lossReasonKey = opts.lossReasonKey;
      if (opts.lostFromStageId !== undefined) patch.lostFromStageId = opts.lostFromStageId;
      Object.assign(patch, supersededLossReason(lead, opts));
    } else {
      patch.lossReasonKey = undefined;
      patch.lostFromStageId = undefined;
    }
    return {
      closePatch: patch,
      closedType,
      closureEvent: sameClosure ? null : closedType,
      reopened: false,
      closedAt,
    };
  }
  // Etapa aberta: reabrir limpa TODOS os campos de fechamento.
  patch.closedAt = undefined;
  patch.closedReason = undefined;
  patch.closedType = undefined;
  patch.lossReasonKey = undefined;
  patch.lostFromStageId = undefined;
  return { closePatch: patch, closedType: null, closureEvent: null, reopened: wasClosed, closedAt: null };
}

/**
 * Campos de etapa na CRIAÇÃO de um lead (puro): `stageEnteredAt` e, se a
 * etapa inicial já é fechada (import, API, formulário), o carimbo de
 * fechamento — sem `lead.stage_changed` nem `lead.won`/`lead.lost` (criação
 * emite só `lead.created`).
 */
export function leadCreationStagePatch(
  stage: StageFlags | null | undefined,
  now: number
): { stageEnteredAt: number; closedAt?: number; closedType?: ClosedType } {
  const closedType = closedTypeOfStage(stage);
  return closedType
    ? { stageEnteredAt: now, closedAt: now, closedType }
    : { stageEnteredAt: now };
}

export type MoveLeadToStageArgs = {
  lead: Doc<"leads">;
  newStageId: Id<"stages">;
  /** Etapa já carregada (opcional — o núcleo carrega e valida de todo jeito). */
  newStage?: Doc<"stages"> | null;
  actor: StageMoveActor;
  closedReason?: string;
  finalValue?: number;
  /** Gravados se vierem, só em perda. A chave é do catálogo `lib/lostReasons` (fora dele = recusa). */
  lossReasonKey?: string;
  lostFromStageId?: Id<"stages">;
  /**
   * Funil de destino quando a mudança também troca o lead de funil (hoje só o
   * `demoSim`). Ausente = a etapa tem de ser do funil ATUAL do lead.
   */
  targetBoardId?: Id<"boards">;
  /** Campos extras gravados no MESMO patch (ex.: customFields do desfecho). Nunca stageId/boardId. */
  extraPatch?: Record<string, unknown>;
  /** Mescla em audit.metadata e activity.metadata (ex.: { via: "attendant" }). */
  metadata?: Record<string, unknown>;
  /** Textos sob medida (atendente/copiloto); default = textos genéricos. */
  auditDescription?: string;
  activityContent?: string;
  now?: number;
  /** Lote: acumula o crédito do fechamento; quem chama agenda uma vez com `scheduleMemberClosures`. */
  memberClosures?: MemberClosure[];
  /** Lote: verba única para achar a resposta da pessoa; quem chama passa os que sobraram a `scheduleLateCredits`. */
  replyScan?: ReplyScan;
};

export type MoveLeadToStageResult = {
  moved: boolean;
  closedType: ClosedType | null;
  closureEvent: ClosedType | null;
  reopened: boolean;
};

export async function moveLeadToStageCore(
  ctx: MutationCtx,
  args: MoveLeadToStageArgs
): Promise<MoveLeadToStageResult> {
  const { lead, actor } = args;
  const now = args.now ?? Date.now();

  // ── Validação (ponto único) ──
  const newStage = args.newStage ?? (await ctx.db.get(args.newStageId));
  if (!newStage || newStage._id !== args.newStageId) throw new Error("Estágio não encontrado");
  if (newStage.organizationId !== lead.organizationId) {
    throw new Error("Estágio não pertence à organização do lead");
  }
  const targetBoardId = args.targetBoardId ?? lead.boardId;
  if (newStage.boardId !== targetBoardId) {
    throw new Error("Estágio não pertence ao funil do lead");
  }
  if (args.extraPatch && ("stageId" in args.extraPatch || "boardId" in args.extraPatch)) {
    throw new Error("extraPatch não pode trocar etapa/funil — use newStageId/targetBoardId");
  }
  if (args.lossReasonKey !== undefined && !isLostReasonKey(args.lossReasonKey)) {
    throw new ConvexError("Motivo de perda desconhecido");
  }

  const boardChanged = targetBoardId !== lead.boardId;
  if (boardChanged) {
    // Troca de funil: o destino tem de estar ativo (arquivado/em exclusão não recebe lead).
    const board = await ctx.db.get(targetBoardId);
    if (!board || board.organizationId !== lead.organizationId) throw new Error("Funil não encontrado");
    if (board.archivedAt !== undefined || board.deletionStartedAt !== undefined) {
      throw new Error("Funil arquivado — restaure-o antes de mover leads para ele");
    }
  }
  if (newStage._id === lead.stageId && !boardChanged) {
    // Mesma etapa: não é mudança (nenhum evento, stageEnteredAt intacto). Se
    // vieram motivo/valor/campos extras (ex.: Central marcando "Convertido" de
    // novo para corrigir o valor), grava só eles, no lugar.
    const inPlace: Record<string, unknown> = { ...(args.extraPatch ?? {}) };
    if (closedTypeOfStage(newStage)) {
      if (args.closedReason) inPlace.closedReason = args.closedReason;
      if (args.finalValue !== undefined) inPlace.value = args.finalValue;
    }
    if (closedTypeOfStage(newStage) === "lost") {
      if (args.lossReasonKey) inPlace.lossReasonKey = args.lossReasonKey;
      Object.assign(inPlace, supersededLossReason(lead, args));
    }
    if (Object.keys(inPlace).length > 0) {
      await ctx.db.patch(lead._id, { ...inPlace, updatedAt: now });
    }
    return { moved: false, closedType: closedTypeOfStage(newStage), closureEvent: null, reopened: false };
  }

  const oldStageId = lead.stageId;
  const oldStage = await ctx.db.get(oldStageId);
  const plan = planStageMove(lead, newStage, now, {
    closedReason: args.closedReason,
    finalValue: args.finalValue,
    lossReasonKey: args.lossReasonKey,
    lostFromStageId: args.lostFromStageId,
  });

  // "api" não prova que foi a pessoa: a chave dela pode ser de uma integração.
  const closedBy = actor.type === "human" ? actor.memberId : undefined;
  const ledger = await leadClosurePatch(ctx, { lead, closedType: plan.closedType, closureEvent: plan.closureEvent, closedBy, now, replyScan: args.replyScan });
  await ctx.db.patch(lead._id, {
    stageId: newStage._id,
    ...(boardChanged ? { boardId: targetBoardId } : {}),
    stageEnteredAt: now,
    lastActivityAt: now,
    updatedAt: now,
    ...plan.closePatch,
    ...ledger.fields,
    ...(args.extraPatch ?? {}),
  });
  // Crédito adiado (acabou a verba do lote): o fechamento vai junto do adiado, e só é somado à pessoa quando se souber quem é.
  const late = ledger.late;
  const lateClosure: MemberClosure[] = [];
  await bumpStageMove(ctx, {
    lead, newStageId: newStage._id, closureEvent: plan.closureEvent, value: args.finalValue ?? lead.value, at: now,
    memberClosures: late ? lateClosure : args.memberClosures,
    creditOverride: late ? undefined : ledger.fields.closedOwnerId,
  });
  if (late) late.closure = lateClosure[0];

  // Quando quem perde é a IA, nada é encerrado aqui: o retorno pode ter sido
  // prometido (ou estar rodando) neste mesmo turno. O disparo decide depois.
  if (plan.closureEvent === "lost" && actor.type !== "ai") {
    await endFollowUpsOfLostLead(ctx, lead._id);
  }

  const actorType = recordActorType(actor.type);
  const baseMetadata = {
    title: lead.title,
    fromStageName: oldStage?.name,
    toStageName: newStage.name,
    ...(plan.closedType ? { closedType: plan.closedType } : {}),
    ...(plan.reopened ? { reopened: true } : {}),
    ...(actor.type !== recordActorType(actor.type) ? { actorKind: actor.type } : {}),
    ...(args.metadata ?? {}),
  };
  const changes = {
    before: { stageId: oldStageId, ...(boardChanged ? { boardId: lead.boardId } : {}) },
    after: { stageId: newStage._id, ...(boardChanged ? { boardId: targetBoardId } : {}) },
  };

  await ctx.db.insert("auditLogs", {
    organizationId: lead.organizationId,
    entityType: "lead",
    entityId: lead._id,
    action: "move",
    ...(actor.memberId ? { actorId: actor.memberId } : {}),
    actorType,
    changes,
    metadata: baseMetadata,
    description:
      args.auditDescription ??
      buildAuditDescription({ action: "move", entityType: "lead", metadata: baseMetadata, changes }),
    severity: "medium",
    createdAt: now,
  });

  await ctx.db.insert("activities", {
    organizationId: lead.organizationId,
    leadId: lead._id,
    type: "stage_change",
    ...(actor.memberId ? { actorId: actor.memberId } : {}),
    actorType,
    content:
      args.activityContent ??
      `Moved from "${oldStage?.name || "Unknown"}" to "${newStage.name || "Unknown"}"`,
    metadata: {
      oldStageId,
      newStageId: newStage._id,
      ...(plan.closedType ? { closedType: plan.closedType } : {}),
      ...(args.closedReason ? { closedReason: args.closedReason } : {}),
      ...(plan.closedType === "lost" && args.lossReasonKey ? { lossReasonKey: args.lossReasonKey } : {}),
      ...(args.metadata ?? {}),
    },
    createdAt: now,
  });

  await scheduleWebhookEvent(ctx, {
    organizationId: lead.organizationId,
    event: "lead.stage_changed",
    payload: {
      leadId: lead._id,
      boardId: targetBoardId,
      oldStageId,
      newStageId: newStage._id,
      oldStageName: oldStage?.name,
      newStageName: newStage.name,
      closedType: plan.closedType,
      reopened: plan.reopened,
      actorType: actor.type,
    },
  });

  if (plan.closureEvent) {
    await scheduleWebhookEvent(ctx, {
      organizationId: lead.organizationId,
      event: plan.closureEvent === "won" ? "lead.won" : "lead.lost",
      payload: {
        leadId: lead._id,
        value: args.finalValue ?? lead.value,
        currency: lead.currency,
        reason: args.closedReason ?? null,
        ...(plan.closureEvent === "lost" && args.lossReasonKey ? { lossReasonKey: args.lossReasonKey } : {}),
        stageId: newStage._id,
        stageName: newStage.name,
        boardId: targetBoardId,
        actorType: actor.type,
        ...(actor.memberId ? { actorId: actor.memberId } : {}),
        closedAt: plan.closedAt,
      },
    });
  }

  return {
    moved: true,
    closedType: plan.closedType,
    closureEvent: plan.closureEvent,
    reopened: plan.reopened,
  };
}

/**
 * Backfill (puro) de um lead legado — `leads:internalBackfillClosedAt`:
 *  - em etapa `isClosedWon/Lost` SEM `closedAt` → `closedAt = updatedAt ??
 *    _creationTime` e `closedType` pela flag da etapa (as portas antigas —
 *    REST, tool da IA, avanço pós-BANT — moviam sem carimbar);
 *  - `stageEnteredAt` ausente → `updatedAt ?? _creationTime` (melhor
 *    aproximação disponível: o último toque no lead).
 * Não mexe em lead já carimbado nem "reabre" lead com campos de fechamento em
 * etapa aberta (só conta — `openWithCloseFields`).
 */
export function backfillPatchForLead(
  lead: Pick<Doc<"leads">, "closedAt" | "closedType" | "stageEnteredAt" | "updatedAt" | "_creationTime">,
  stage: StageFlags | null
): { patch: Record<string, unknown>; fixedClosed: boolean; fixedStageEntered: boolean; openWithCloseFields: boolean } {
  const patch: Record<string, unknown> = {};
  const base = lead.updatedAt ?? Math.floor(lead._creationTime);
  const closedType = closedTypeOfStage(stage);
  let fixedClosed = false;
  if (closedType && lead.closedAt === undefined) {
    patch.closedAt = base;
    patch.closedType = closedType;
    fixedClosed = true;
  }
  let fixedStageEntered = false;
  if (lead.stageEnteredAt === undefined) {
    patch.stageEnteredAt = base;
    fixedStageEntered = true;
  }
  return {
    patch,
    fixedClosed,
    fixedStageEntered,
    openWithCloseFields: !closedType && (lead.closedAt !== undefined || lead.closedType !== undefined),
  };
}

/** Rótulo (nos três idiomas) ou chave, sem acento nem caixa → chave do catálogo. */
const LOSS_KEY_BY_TEXT = new Map(
  LOST_REASON_KEYS.flatMap((key) => [key, ...Object.values(LOST_REASON_TEXT).map((texts) => texts[key])].map((text) => [foldForSearch(text), key] as const))
);
/** O que um modelo escreve quando não tem valor para o campo (pt, es, en; já sem acento nem caixa). */
const NO_VALUE_RE =
  /^(null|undefined|none|nenhum[ao]?|ningun[ao]?|n\/?[ad]|unknown|desconhecid[ao]|desconocid[ao]|(sem|sin) motivo|no reason|unspecified|not (informed|provided|specified|given|known)|(nao|no) (informad|especificad)[ao]|[-.?]*)$/;

/**
 * Motivo de perda que veio de um MODELO (atendente, Copiloto e a proposta do modo sugestão). O campo `lossReasonKey` nunca
 * faz uma perda falhar: rótulo vira a chave, vazio ou desconhecido é ignorado, e o texto que só veio nele serve de motivo
 * escrito. REST e tela não passam aqui: lá, chave inválida é recusada.
 */
export function readModelLossReason(args: Record<string, unknown>): { reason: string; key?: LostReasonKey } {
  const reason = sanitizeCloseReason(args.reason);
  const raw = typeof args.lossReasonKey === "string" ? args.lossReasonKey.trim() : "";
  const folded = foldForSearch(raw);
  const key = LOSS_KEY_BY_TEXT.get(folded);
  if (key) return { reason, key };
  return { reason: reason || (NO_VALUE_RE.test(folded) ? "" : sanitizeCloseReason(raw)) };
}

/** Erro instrutivo AO MODELO quando ele tenta perder um lead sem motivo. */
export function missingLossReasonError(stageName: string): string {
  return `Para mover para "${stageName}" (etapa de perda) informe "reason": um motivo curto da perda (ex.: "achou caro", "comprou com outro", "sem resposta"). Chame moveThisLead de novo com stageName e reason.`;
}

/**
 * Checagem PURA do `moveThisLead` antes de virar proposta no modo sugestão:
 * destino de perda sem motivo não pode chegar ao card (o humano aprovaria e
 * receberia um erro escrito para o modelo, sem onde informar o motivo).
 */
export function moveThisLeadProposalError(
  argsJson: string,
  stages: ReadonlyArray<{ name: string; isClosedLost?: boolean }>
): string | null {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(argsJson || "{}");
  } catch {
    return null; // o executor devolve "Argumentos inválidos" na aprovação
  }
  const stageName = typeof parsed.stageName === "string" ? parsed.stageName.toLowerCase().trim() : "";
  const target = stages.find((s) => s.name.toLowerCase() === stageName);
  if (!target?.isClosedLost) return null;
  const loss = readModelLossReason(parsed);
  return loss.key || loss.reason ? null : missingLossReasonError(target.name);
}
