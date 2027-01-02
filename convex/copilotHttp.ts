/**
 * Streaming do copiloto — httpAction SSE AUTENTICADO (v2 §3.4).
 *
 * O copiloto age como o usuário: o request traz o JWT do Convex auth no header
 * Authorization; internalResolveSession valida sessão + membership + gate de
 * ativação da IA ANTES de qualquer tool. Estado durável em copilotThreads/
 * copilotMessages (persistência incremental em fronteiras de sentença — reload
 * e multi-viewer leem do DB; o SSE é só o caminho rápido).
 *
 * Desde a v0.76 (F3 do Copiloto no Telegram) este arquivo é só o ADAPTADOR:
 * o loop vive em `lib/copilotTurn.ts` (`runCopilotTurn`) e recebe callbacks
 * que viram eventos SSE. O Telegram chama o mesmo loop de uma internalAction.
 *
 * Anexo (`attachment:{storageId, kind:"image"}`, `message` opcional = legenda):
 * a imagem é reivindicada (`copilotAttachments.ts`), descrita, apagada, e a
 * descrição entra no turno como dado não confiável.
 *
 * Eventos SSE (linhas `data: {...}`):
 *   {type:"attachment", stage:"reading_image"} — antes da leitura (e de "thread")
 *   {type:"thread", threadId}         — thread resolvida (criada se preciso)
 *   {type:"delta", text}              — fragmento de texto do assistant
 *   {type:"tool", name}               — tool chamada (só o nome; sem args)
 *   {type:"tool_done", name, ok}      — o resultado dela saiu (`ok: false` = erro)
 *   {type:"done"}                     — turno completo
 *   {type:"error", message, code?}    — erro sanitizado (`code` nas falhas de anexo)
 */
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import type { UploadClaim } from "./copilotAttachments";
import {
  ATTACHMENT_ERROR_MESSAGES,
  AttachmentErrorCode,
  composeImageTurnText,
} from "./lib/copilotAttachments";
import { ResolvedRoute } from "./lib/llm";
import { buildSetupContextBlock } from "./lib/onboardingSetupContext";
// Custo por modelo + teto de gastos em R$ (v0.69, T04).
import { SPEND_CAP_BLOCKED_MESSAGE, READ_ONLY_AI_MESSAGE, monthKeyUtc } from "./lib/aiSpend";
import {
  CopilotSession,
  resolveCopilotRoutes,
  runCopilotTurn,
} from "./lib/copilotTurn";

// Re-export para quem importava daqui (testes do prompt) — a fonte é lib/copilotTurn.ts.
export { buildSystemPrompt } from "./lib/copilotTurn";

function sseEncode(payload: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
}

class AttachmentError extends Error {
  constructor(readonly code: AttachmentErrorCode) {
    super(ATTACHMENT_ERROR_MESSAGES[code]);
  }
}

const CLAIM_ERRORS: Record<Exclude<UploadClaim["status"], "ok">, AttachmentErrorCode> = {
  not_found: "attachment_not_found",
  bad_type: "attachment_bad_type",
};

/** A request refused before the stream still must not leave the member's upload behind. */
async function discardAttachment(ctx: ActionCtx, organizationId: Id<"organizations">, storageId: string) {
  try {
    const gate = await ctx.runQuery(internal.copilotAttachments.internalGate, { organizationId });
    const claim: UploadClaim = await ctx.runMutation(internal.copilotAttachments.internalClaimUpload, {
      organizationId,
      memberId: gate.memberId,
      storageId,
      kind: "image",
    });
    if (claim.status === "ok") {
      await ctx.runMutation(internal.copilotAttachments.internalDiscardUpload, { storageId: claim.storageId });
    }
  } catch {
    // Sem sessão válida não há como provar de quem é o arquivo: fica.
  }
}

/** Claims the upload, reads it with vision and deletes the blob (also on failure). */
async function readImage(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; memberId: Id<"teamMembers">; storageId: string },
  onReading: () => void
): Promise<string> {
  const claim: UploadClaim = await ctx.runMutation(internal.copilotAttachments.internalClaimUpload, {
    ...args,
    kind: "image",
  });
  if (claim.status !== "ok") throw new AttachmentError(CLAIM_ERRORS[claim.status]);
  try {
    const vision: { visionOn: boolean } = await ctx.runQuery(internal.vision.internalVisionGateForOrg, {
      organizationId: args.organizationId,
    });
    if (!vision.visionOn) throw new AttachmentError("vision_disabled");
    onReading();
    const res: { status: "done" | "failed"; text?: string } = await ctx.runAction(
      internal.vision.internalDescribeImageForCopilot,
      {
        organizationId: args.organizationId,
        memberId: args.memberId,
        storageId: claim.storageId,
        mimeType: claim.mimeType,
        size: claim.size,
      }
    );
    if (res.status !== "done" || !res.text) throw new AttachmentError("attachment_failed");
    return res.text;
  } catch (e) {
    throw e instanceof AttachmentError ? e : new AttachmentError("attachment_failed");
  } finally {
    // Uma falha aqui não troca a descrição pronta por erro: o descarte agendado recolhe.
    try {
      await ctx.runMutation(internal.copilotAttachments.internalDiscardUpload, { storageId: claim.storageId });
    } catch {
      console.warn("[copilot] anexo do painel: falha no descarte");
    }
  }
}

export const copilotStream = httpAction(async (ctx, request) => {
  const corsHeaders = {
    "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };

  let body: {
    organizationId?: string;
    threadId?: string;
    message?: string;
    purpose?: unknown;
    attachment?: { storageId?: unknown; kind?: unknown };
  };
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "JSON inválido" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }
  const organizationId = body.organizationId as Id<"organizations"> | undefined;
  const userText = (body.message ?? "").trim();
  const rawAttachment = body.attachment;
  const attachmentId =
    rawAttachment?.kind === "image" && typeof rawAttachment.storageId === "string"
      ? rawAttachment.storageId
      : undefined;
  if (rawAttachment !== undefined && rawAttachment !== null && !attachmentId) {
    return new Response(JSON.stringify({ error: "Anexo inválido", code: "attachment_bad_type" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }
  if (!organizationId || (!userText && !attachmentId)) {
    return new Response(JSON.stringify({ error: "organizationId e message são obrigatórios" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }

  // `purpose`: só "setup" é reconhecido; qualquer outro valor = sem purpose.
  const isSetup = body.purpose === "setup";

  /** An unexpected failure before the stream must not leave the upload behind. */
  const discardOnThrow = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (e) {
      if (attachmentId && organizationId) await discardAttachment(ctx, organizationId, attachmentId);
      throw e;
    }
  };

  // Autenticação + gate de ativação — a auth do request propaga pro runQuery.
  let session: CopilotSession;
  try {
    session = await ctx.runQuery(internal.copilot.internalResolveSession, { organizationId });
  } catch (e) {
    if (attachmentId) await discardAttachment(ctx, organizationId, attachmentId);
    const message = e instanceof Error ? e.message : "Não autenticado";
    // "IA não está ativada" e "Copiloto está desativado" são gates da org
    // (403); o resto é sessão inválida (401).
    const gate = /não está ativada|desativad/i.test(message);
    const status = gate ? 403 : 401;
    // Mesmos códigos do 403 de `/api/copilot/attachment`.
    const code = !gate ? undefined : /não está ativada/i.test(message) ? "ai_disabled" : "copilot_disabled";
    const hint =
      isSetup && /não está ativada/i.test(message)
        ? " Marque 'Quero que a IA me ajude' no passo 1."
        : "";
    return new Response(JSON.stringify({ error: message + hint, ...(code ? { code } : {}) }), {
      status,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }

  // Thread guardada no navegador por outra conta (ou apagada): 409 com código
  // para o cliente descartar a thread e reenviar numa nova.
  if (body.threadId) {
    // Sem catch: falha real vira 5xx (o dono não pode perder a thread por erro transitório).
    const owned = await discardOnThrow(ctx.runQuery(internal.copilot.internalThreadOwnedBy, {
      threadId: String(body.threadId),
      organizationId,
      memberId: session.member._id,
    }));
    if (!owned) {
      // O anexo NÃO é descartado aqui, de propósito: o cliente reenvia o mesmo `storageId` numa
      // conversa nova. Se não reenviar, o descarte agendado no upload apaga.
      return new Response(
        JSON.stringify({
          error: "Essa conversa não pertence a esta conta.",
          code: "thread_not_owned",
        }),
        { status: 409, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }
  }

  // Teto de gastos em R$ em `block` (v0.69): copiloto suspenso até virar o mês,
  // com o motivo na tela (403 legível — nunca silêncio).
  const spendGate = await discardOnThrow(ctx.runQuery(internal.aiSpend.internalSpendGate, {
    organizationId,
    month: monthKeyUtc(Date.now()), now: Date.now(),
  }));
  if (spendGate.blocked) {
    if (attachmentId) await discardAttachment(ctx, organizationId, attachmentId);
    const refusal = spendGate.readOnly
      ? { error: READ_ONLY_AI_MESSAGE }
      : { error: SPEND_CAP_BLOCKED_MESSAGE, code: "spend_cap" };
    return new Response(JSON.stringify(refusal), {
      status: 403,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }

  // Rotas da org: platform chain OU BYO; strictZdr filtra rotas não-ZDR.
  let routes: ResolvedRoute[];
  let canonicalModel: string;
  try {
    ({ routes, canonicalModel } = await resolveCopilotRoutes(
      ctx,
      organizationId,
      session.providerConfig,
      "copilot"
    ));
  } catch (e) {
    if (attachmentId) await discardAttachment(ctx, organizationId, attachmentId);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Falha ao resolver o provider" }),
      { status: 503, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  }

  // Contexto do modo setup: montado AQUI, de dados da org da sessão. O cliente
  // só manda `purpose`; nunca texto de contexto.
  let contextBlock: string | undefined;
  if (isSetup) {
    const setup = await discardOnThrow(ctx.runQuery(internal.onboarding.internalGetSetupContext, {
      organizationId,
    }));
    if (setup) contextBlock = buildSetupContextBlock(setup);
  }

  const stream = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      const send = (payload: Record<string, unknown>) =>
        controller.enqueue(sseEncode(payload));
      try {
        let turnText = userText;
        if (attachmentId) {
          const description = await readImage(
            ctx,
            { organizationId, memberId: session.member._id, storageId: attachmentId },
            () => send({ type: "attachment", stage: "reading_image" })
          );
          turnText = composeImageTurnText(userText, description);
        }
        const result = await runCopilotTurn(ctx, {
          organizationId,
          session,
          routes,
          canonicalModel,
          threadId: body.threadId as Id<"copilotThreads"> | undefined,
          text: turnText,
          kind: "copilot",
          ...(attachmentId
            ? { attachment: { kind: "image" as const }, threadTitle: userText.slice(0, 60) || "Imagem" }
            : {}),
          ...(isSetup ? { contextBlock, threadTitle: "Configuração guiada" } : {}),
          onThread: (threadId) => send({ type: "thread", threadId }),
          onDelta: (text) => send({ type: "delta", text }),
          onTool: (name) => send({ type: "tool", name }),
          onToolDone: (name, ok) => send({ type: "tool_done", name, ok }),
        });
        if (result.status === "done") send({ type: "done" });
        else send({ type: "error", message: result.error ?? "Erro inesperado" });
      } catch (e) {
        // runCopilotTurn já trata os erros do turno; isto cobre só falha antes
        // de abrir o run (ex.: thread de outro usuário).
        send({
          type: "error",
          message: e instanceof Error ? e.message : "Erro inesperado",
          ...(e instanceof AttachmentError ? { code: e.code } : {}),
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      ...corsHeaders,
    },
  });
});
