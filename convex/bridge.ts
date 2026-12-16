/**
 * WhatsApp "bridge" (unofficial, wuzapi/whatsmeow) webhook ingress (multi-tenant).
 *
 * Mirrors the Meta ingress (convex/whatsapp.ts) but routes by wuzapi instance id
 * and verifies a deployment-wide HMAC secret. One endpoint serves every tenant.
 * Inbound messages are scheduled (media is downloaded + decrypted via wuzapi and
 * stored as a file attachment — Wave U4); receipts run inline as plain mutations.
 * The Meta path is untouched.
 *
 * Wave U2 scope: inbound text/media routing + delivery receipts. Wave U4 adds the
 * inbound media pipeline (download → validate size → store → files → attachment),
 * mirroring the Meta pipeline in convex/whatsapp.ts.
 */
import { v } from "convex/values";
import { ActionCtx, action, httpAction, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { configProvider } from "./channelConfigs";
import { decryptSecret, encryptSecret } from "./lib/secretCrypto";
import {
  extractBridgeInstanceId,
  parseBridgeEvent,
  verifyBridgeSignature,
} from "./lib/bridgeParse";
import { parseGroupInfoStruct } from "./lib/bridgeGroups";
import {
  sanitizeBridgeMediaMeta,
  stripMediaKeyMaterial,
} from "./lib/bridgeMedia";
import { MAX_BRIDGE_MEDIA_BYTES, fetchAndStoreBridgeMedia } from "./lib/bridgeMediaDownload";
import {
  GROUP_MEDIA_DEFERRED_TTL_MS,
  shouldAutoDownloadGroupMedia,
} from "./lib/groupMediaPolicy";
import {
  BRIDGE_HISTORY_MAX_CHATS,
  buildGetHistoryRequest,
  buildRequestHistorySyncRequest,
  buildSetHistoryRequest,
  normalizeHistoryDays,
  normalizeHistoryLimit,
  parseBridgeHistoryResponse,
  phoneToChatJid,
  selectHistoryRows,
} from "./lib/bridgeHistory";
import { getLeadRef } from "./lib/leadRef";
import { logIngestRetry, runWithRetry } from "./lib/mutationRetry";
import { IMPORTED_FROM_HISTORY_KEY } from "./lib/mediaEnrichment";
import {
  BridgeConfigSnapshot,
  bridgeConfigSnapshotValidator,
  buildBridgeConfigSnapshot,
  toInboundRouteChannel,
} from "./lib/bridgeSnapshot";
import { maskPhoneLast4 } from "./lib/ignoredChats";
import { ignoredGateArg } from "./lib/ignoredChatsGate";

const parsedBridgeMessageValidator = v.object({
  externalId: v.string(),
  from: v.string(),
  fromMe: v.boolean(),
  profileName: v.optional(v.string()),
  timestamp: v.number(),
  contentType: v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio")),
  content: v.string(),
  media: v.optional(
    v.object({
      kind: v.string(),
      mimeType: v.optional(v.string()),
      filename: v.optional(v.string()),
      descriptor: v.optional(v.record(v.string(), v.any())),
    })
  ),
  metadata: v.optional(v.record(v.string(), v.any())),
});


/**
 * Baixa + decifra a mídia de uma mensagem inbound pelo wuzapi e guarda como
 * anexo. Núcleo ÚNICO dos dois ingests (1:1 e grupo): as defesas da v0.53
 * (allowlist de mimetype, quota da org, teto de 25 MB, descriptor sem
 * `MediaKey` no banco) valem igual para os dois.
 *
 * Nunca lança: qualquer falha anota o motivo em `metadata` e devolve
 * `undefined`. Derrubar a mensagem por causa da mídia perderia o texto/legenda
 * que o contato escreveu — a mensagem entra sem o anexo, com a nota.
 */
async function downloadInboundMedia(
  ctx: ActionCtx,
  args: {
    config: BridgeConfigSnapshot;
    media:
      | {
          kind: string;
          mimeType?: string;
          filename?: string;
          descriptor?: Record<string, any>;
        }
      | undefined;
    externalId: string;
    metadata: Record<string, unknown>;
  }
): Promise<Id<"files">[] | undefined> {
  const { config, media, metadata } = args;
  if (!media) return undefined;

  // Só a parte diagnosticável fica na mensagem. O descriptor cru — com o
  // `MediaKey` do whatsmeow — vive apenas nesta action, o tempo do download.
  metadata.bridgeMedia = sanitizeBridgeMediaMeta(media);
  const result = await fetchAndStoreBridgeMedia(ctx, {
    config,
    media,
    externalId: args.externalId,
  });
  if (result.ok) return [result.fileId];
  // Grande demais, mimetype fora da allowlist ou quota da org estourada: a
  // mensagem do contato segue inteira, só sem o anexo e com o motivo à vista.
  if (result.failure === "error") metadata.mediaError = result.reason;
  else metadata.mediaSkipped = result.reason;
  metadata.mediaPending = true;
  return undefined;
}

/**
 * Config das actions de ingest. O caminho quente (webhook) traz o snapshot e
 * NÃO lê o banco; só job agendado antes deste deploy (args sem `config`) e a
 * importação do histórico, que chama a action direto, caem na releitura.
 * Snapshot de OUTRO canal que o `configId` (não deveria acontecer) é recusado.
 */
async function resolveIngestConfig(
  ctx: ActionCtx,
  configId: Id<"channelConfigs">,
  snapshot: BridgeConfigSnapshot | undefined
): Promise<BridgeConfigSnapshot | null> {
  if (snapshot) return snapshot._id === configId ? snapshot : null;
  const doc = await ctx.runQuery(internal.channelConfigs.internalGetConfig, { configId });
  return doc ? buildBridgeConfigSnapshot(doc) : null;
}

// POST /webhooks/bridge — wuzapi message + receipt deliveries
export const webhookReceive = httpAction(async (ctx, request) => {
  const rawBody = await request.text();

  // Parse WITHOUT trusting the payload — only to extract the routing key
  let payload: Record<string, any>;
          try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  const instanceId = extractBridgeInstanceId(payload);
  if (!instanceId) {
    console.warn("Bridge webhook without instance id — dropped");
    return new Response("OK", { status: 200 });
  }

  const config = await ctx.runQuery(internal.channelConfigs.internalGetConfigByBridgeInstanceId, {
    bridgeInstanceId: instanceId,
  });
  // Unknown instance, wrong provider, or inactive → 200 + drop: don't make the
  // gateway retry, don't leak tenant existence.
  if (!config || config.channel !== "whatsapp" || configProvider(config) !== "bridge" || config.status !== "active") {
    console.warn(`Bridge webhook for unknown/inactive instance ${instanceId} — dropped`);
    return new Response("OK", { status: 200 });
  }

  // HMAC verification with the deployment-wide bridge secret. If the env var is
  // absent, drop (200) rather than accept unverified — never trust silently.
  const secret = process.env.WA_BRIDGE_HMAC_SECRET;
  if (!secret) {
    console.warn("WA_BRIDGE_HMAC_SECRET not configured — bridge webhook dropped");
    return new Response("OK", { status: 200 });
  }
  // VALIDAR: exact header name wuzapi uses (research points to `x-hmac-signature`).
  const signatureValid = await verifyBridgeSignature(
    rawBody,
    request.headers.get("X-Hmac-Signature"),
    secret
  );
  if (!signatureValid) {
    console.warn(`Bridge webhook signature invalid for instance ${instanceId} — rejected`);
    return new Response("Invalid signature", { status: 401 });
  }

  const parsed = parseBridgeEvent(payload);
  if (parsed.kind === "message") {
    // Schedule per message — routing + persistence (and media download in U4).
    // Perf I/O (onda 2): a config já lida aqui vai junto como snapshot; o
    // ingest e o roteamento não a releem (lib/bridgeSnapshot.ts).
    await ctx.scheduler.runAfter(0, internal.bridge.internalIngestBridgeMessage, {
      configId: config._id,
      config: buildBridgeConfigSnapshot(config),
      message: parsed.message,
    });
  } else if (parsed.kind === "group_message") {
    // Mesma forma do 1:1: a mídia precisa de uma action (download + storage).
    await ctx.scheduler.runAfter(0, internal.bridge.internalIngestGroupMessage, {
      configId: config._id,
      config: buildBridgeConfigSnapshot(config),
      message: parsed.message,
    });
  } else if (parsed.kind === "receipt") {
    if (parsed.receipt.chatJid) {
      // Recibo de GRUPO: chega um por membro. `readBy` acumula quem leu e o
      // status só sobe no primeiro de cada tipo (nunca rebaixa).
      await ctx.runMutation(internal.conversations.internalApplyGroupReceipt, {
        organizationId: config.organizationId,
        externalIds: parsed.receipt.externalIds,
        status: parsed.receipt.status,
        readerJid: parsed.receipt.readerJid,
        at: Date.now(),
      });
    } else {
      // Receipts are cheap — update inline, scoped to this config's org
      // Um item que ainda falha depois do retry não derruba o resto do lote:
      // segue com os demais e relança o PRIMEIRO erro no fim (HTTP como antes).
      let firstReceiptError: unknown;
      let receiptFailed = false;
      for (const externalId of parsed.receipt.externalIds) {
        const applyReceipt = () =>
          ctx.runMutation(internal.conversations.internalUpdateDeliveryStatus, {
            organizationId: config.organizationId,
            externalId,
            status: parsed.receipt.status,
          });
        try {
          // Depois que um item esgotou o retry, os demais rodam uma vez só: num
          // incidente, um lote grande não pode segurar a resposta do webhook.
          if (receiptFailed) await applyReceipt();
          else await runWithRetry(applyReceipt, { onRetry: logIngestRetry("updateDeliveryStatus") });
        } catch (e) {
          if (!receiptFailed) {
            receiptFailed = true;
            firstReceiptError = e;
          }
        }
      }
      if (receiptFailed) throw firstReceiptError;
    }
  } else if (parsed.kind === "group_reaction") {
    // Mesma mutation do 1:1 — o "autor" da reação é a chave do MEMBRO (LID
    // quando existe). Alvo desconhecido (grupo não monitorado) é no-op.
    await ctx.runMutation(internal.conversations.internalApplyReaction, {
      organizationId: config.organizationId,
      targetExternalId: parsed.reaction.targetExternalId,
      emoji: parsed.reaction.emoji,
      sender: parsed.reaction.senderLid ?? parsed.reaction.senderPhone ?? "contact",
      senderName: parsed.reaction.senderName,
      at: parsed.reaction.timestamp,
    });
  } else if (parsed.kind === "group_info") {
    await ctx.runMutation(internal.groupChats.internalApplyGroupInfoEvent, {
      channelConfigId: config._id,
      jid: parsed.info.jid,
      actorJid: parsed.info.actorJid,
      at: parsed.info.timestamp,
      name: parsed.info.name,
      topic: parsed.info.topic,
      isLocked: parsed.info.isLocked,
      isAnnounce: parsed.info.isAnnounce,
      join: parsed.info.join,
      leave: parsed.info.leave,
      promote: parsed.info.promote,
      demote: parsed.info.demote,
    });
  } else if (parsed.kind === "joined_group") {
    // Entramos num grupo: CADASTRA com `monitored:false` (D4) e notifica quem
    // administra o canal. Quem decide acompanhar é uma pessoa.
    const group = parseGroupInfoStruct(parsed.joined.groupInfoRaw);
    if (group) {
      await ctx.runMutation(internal.groupChats.internalApplyJoinedGroup, {
        channelConfigId: config._id,
        group,
        reason: parsed.joined.reason,
        at: Date.now(),
      });
    }
  } else if (parsed.kind === "group_presence") {
    await ctx.runMutation(internal.conversations.internalSetGroupPresence, {
      channelConfigId: config._id,
      jid: parsed.presence.chatJid,
      state: parsed.presence.state,
    });
  } else if (parsed.kind === "session_event") {
    // T02 — logout/ban/cliente desatualizado: grava o estado, pausa o que roda
    // no canal e avisa quem administra (dedupe dentro da mutation).
    await ctx.runMutation(internal.channelHealth.internalRecordSessionEvent, {
      configId: config._id,
      event: parsed.session.event,
      code: parsed.session.code,
      expiresInMs: parsed.session.expiresInMs,
    });
  } else if (parsed.kind === "reaction") {
    // Contact reacted to a message — patch the target's metadata.reactions inline.
    // Unknown target is a no-op (returns null); never a message of its own.
    await ctx.runMutation(internal.conversations.internalApplyReaction, {
      organizationId: config.organizationId,
      targetExternalId: parsed.reaction.targetExternalId,
      emoji: parsed.reaction.emoji,
      sender: "contact",
      senderName: parsed.reaction.senderName,
      at: parsed.reaction.timestamp,
    });
  } else if (parsed.kind === "message_revoke" || parsed.kind === "message_edit") {
    // Apagar para todos / edição: patch inline na mensagem alvo, depois de
    // conferir autoria (lib/bridgeMessageMutations). Não é mensagem nova.
    const ev = parsed.kind === "message_revoke" ? parsed.revoke : parsed.edit;
    const common = {
      organizationId: config.organizationId,
      channelConfigId: config._id,
      targetExternalId: ev.targetExternalId,
      isGroup: ev.isGroup,
      fromMe: ev.fromMe,
      ...(ev.chatPhone ? { chatPhone: ev.chatPhone } : {}),
      ...(ev.groupJid ? { groupJid: ev.groupJid } : {}),
      ...(ev.senderLid ? { senderLid: ev.senderLid } : {}),
      ...(ev.senderPhone ? { senderPhone: ev.senderPhone } : {}),
      at: ev.timestamp,
    };
    if (parsed.kind === "message_revoke") {
      await ctx.runMutation(internal.conversations.internalApplyMessageRevoke, common);
    } else {
      await ctx.runMutation(internal.conversations.internalApplyMessageEdit, {
        ...common,
        newContent: parsed.edit.newContent,
      });
    }
  } else if (parsed.kind === "picture") {
    // Foto de perfil trocada/removida (1 a 1): só marca vencida ou remove a
    // guardada; NUNCA busca no evento. Contato desconhecido = ignora sem escrever.
    await ctx.runMutation(internal.contactAvatar.internalApplyPictureEvent, {
      channelConfigId: config._id,
      phone: parsed.picture.phone,
      remove: parsed.picture.remove,
    });
  } else if (parsed.kind === "group_picture") {
    // Foto de GRUPO trocada/removida: só marca vencida ou remove; nunca busca no evento.
    await ctx.runMutation(internal.groupAvatar.internalApplyGroupPictureEvent, {
      channelConfigId: config._id,
      groupJid: parsed.picture.groupJid,
      remove: parsed.picture.remove,
    });
  } else if (parsed.kind === "chat_presence") {
    // Contato digitando/parou — patch barato na conversa, some via TTL no cliente.
    // Fora do CRM neste número: nada (a conversa dele em OUTRO número não acende). Sem
    // `ignoredCount` nada é chamado.
    if (
      config.ignoredCount &&
      (await ctx.runQuery(internal.ignoredChatsGate.internalIsChatIgnored, {
        channelConfigId: config._id,
        phone: parsed.presence.phone,
      }))
    ) {
      return new Response("OK", { status: 200 });
    }
    await ctx.runMutation(internal.conversations.internalSetContactPresence, {
      organizationId: config.organizationId,
      phone: parsed.presence.phone,
      state: parsed.presence.state,
    });
  }
  // parsed.kind === "ignored" (reação nossa, presence do self, unrecognized) → no-op

  return new Response("OK", { status: 200 });
});

// Internal: ingest one inbound bridge message (media pipeline + routing + persistence).
// Media is downloaded + decrypted through wuzapi and stored as a file attachment;
// a media failure never drops the text/placeholder message.
export const internalIngestBridgeMessage = internalAction({
  args: {
    configId: v.id("channelConfigs"),
    /** Snapshot montado pelo webhook. Ausente = job antigo ou chamada direta. */
    config: v.optional(bridgeConfigSnapshotValidator),
    message: parsedBridgeMessageValidator,
    /**
     * Veio de `internalImportBridgeHistory`, não do webhook. Vira
     * `metadata.importedFromHistory: true` e suprime a transcrição automática:
     * dias de áudio velho num lote só lotariam o Whisper sem servir a ninguém.
     */
    fromHistory: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const config = await resolveIngestConfig(ctx, args.configId, args.config);
    if (!config || config.status !== "active") return null;

    // Early idempotency: gateways may redeliver on retry
    const existing = await ctx.runQuery(internal.conversations.internalGetMessageByExternalId, {
      organizationId: config.organizationId,
      externalId: args.message.externalId,
    });
    if (existing) return null;

    // Contatos fora do CRM: ANTES de contato/lead e do download de mídia (recebida, `fromMe` e
    // histórico). Sem `ignoredCount` no snapshot nada é chamado (lib/ignoredChatsGate.ts).
    if (
      config.ignoredCount &&
      (await ctx.runQuery(internal.ignoredChatsGate.internalIsChatIgnored, {
        channelConfigId: config._id,
        phone: args.message.from,
      }))
    ) {
      console.log(`[fora-do-crm] ingest descartado (${maskPhoneLast4(args.message.from)})`);
      return null;
    }

    // Reuse the shared contact/lead routing (find-or-create by phone + AI auto-assign).
    // Vale para os dois sentidos: uma conversa iniciada pelo aparelho com um
    // número novo também precisa de contato e lead para aparecer no inbox.
    const { leadId } = await runWithRetry(
      () =>
        ctx.runMutation(internal.whatsapp.internalRouteInbound, {
          channel: toInboundRouteChannel(config),
          waId: args.message.from,
          profileName: args.message.profileName,
        }),
      { onRetry: logIngestRetry("routeInbound") }
    );

    const metadata: Record<string, unknown> = { ...(args.message.metadata ?? {}) };
    if (args.fromHistory === true) metadata[IMPORTED_FROM_HISTORY_KEY] = true;
    let attachments: Id<"files">[] | undefined;

    // Resolve an inbound reply's quoted message (by whatsmeow id) to our local
    // message id, so the UI can link the reply to the original. If the quoted
    // message predates the integration (not stored), we keep the raw quote only.
    const quoted = metadata.quoted as { externalId?: string } | undefined;
    if (quoted?.externalId) {
      const target = await ctx.runQuery(internal.conversations.internalGetMessageByExternalId, {
        organizationId: config.organizationId,
        externalId: quoted.externalId,
      });
      if (target?._id) metadata.quotedMessageId = target._id;
    }

    attachments = await downloadInboundMedia(ctx, {
      config,
      media: args.message.media,
      externalId: args.message.externalId,
      metadata,
    });

    // Última barreira antes do banco: nenhum campo de chave passa, nem pelo
    // `metadata.raw` que o parser guarda para tipo de mensagem desconhecido.
    const safeMetadata = stripMediaKeyMaterial(metadata) as Record<string, unknown>;

    if (args.message.fromMe) {
      // Saiu do nosso número sem passar pelo CRM (app do celular). O eco do que
      // o próprio CRM enviou também cai aqui e morre na idempotência.
      await runWithRetry(
        () =>
          ctx.runMutation(internal.conversations.internalReceiveDeviceMessage, {
            organizationId: config.organizationId,
            leadId,
            channelConfigId: args.configId,
            content: args.message.content,
            contentType: args.message.contentType,
            attachments,
            externalId: args.message.externalId,
            sentAt: args.message.timestamp,
            metadata: safeMetadata,
            ...ignoredGateArg(config, args.message.from),
          }),
        { onRetry: logIngestRetry("receiveDeviceMessage") }
      );
      return null;
    }

    await runWithRetry(
      () =>
        ctx.runMutation(internal.conversations.internalReceiveMessage, {
          organizationId: config.organizationId,
          leadId,
          channel: "whatsapp",
          channelConfigId: args.configId,
          content: args.message.content,
          contentType: args.message.contentType,
          attachments,
          externalId: args.message.externalId,
          metadata: safeMetadata,
          ...ignoredGateArg(config, args.message.from),
        }),
      { onRetry: logIngestRetry("receiveMessage") }
    );

    return null;
  },
});


// ─────────────────────────────────────────────────────────────────────────────
// Ingest de GRUPO (v0.57)
// ─────────────────────────────────────────────────────────────────────────────

const parsedGroupMessageValidator = v.object({
  chatJid: v.string(),
  externalId: v.string(),
  fromMe: v.boolean(),
  senderLid: v.optional(v.string()),
  senderPhone: v.optional(v.string()),
  senderName: v.optional(v.string()),
  timestamp: v.number(),
  contentType: v.union(v.literal("text"), v.literal("image"), v.literal("file"), v.literal("audio")),
  content: v.string(),
  media: v.optional(
    v.object({
      kind: v.string(),
      mimeType: v.optional(v.string()),
      filename: v.optional(v.string()),
      descriptor: v.optional(v.record(v.string(), v.any())),
    })
  ),
  mentions: v.optional(v.array(v.string())),
  quote: v.optional(v.object({ stanzaId: v.string(), participant: v.optional(v.string()) })),
  metadata: v.optional(v.record(v.string(), v.any())),
});

type DeferredMediaArg = {
  descriptorEncrypted: string;
  kind: string;
  mimeType?: string;
  filename?: string;
  fileLength?: number;
  expiresAt: number;
};

/**
 * Ingere UMA mensagem de grupo.
 *
 * Porta de entrada com opt-in duplo (D4): o grupo precisa estar CADASTRADO
 * neste canal e MARCADO como acompanhado. Grupo desconhecido é descartado sem
 * deixar rastro — o número do cliente está em grupo de família e de escola, e
 * ingerir tudo seria vazamento, não recurso. Grupo conhecido mas não
 * acompanhado só tem a atividade carimbada (nenhum conteúdo é gravado).
 */
export const internalIngestGroupMessage = internalAction({
  args: {
    configId: v.id("channelConfigs"),
    /** Snapshot montado pelo webhook. Ausente = job antigo ou chamada direta. */
    config: v.optional(bridgeConfigSnapshotValidator),
    message: parsedGroupMessageValidator,
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const config = await resolveIngestConfig(ctx, args.configId, args.config);
    if (!config || config.status !== "active") return null;
    // Interruptor do NÚMERO: com grupos desligados o CRM não ingere nada, nem
    // de grupo que já esteja cadastrado de uma configuração anterior.
    if (config.bridgeGroupsEnabled !== true) return null;

    // Numa sala o `Chat` é o grupo e o `Info.Sender`/`Info.SenderAlt` de uma
    // mensagem `fromMe` somos NÓS: esta é a única fonte de identidade própria
    // num gateway self-hosted, onde `/session/status` devolve `jid: ""` (medido
    // em 3 instâncias) e `/admin/users` exige o admin token do gateway
    // GERENCIADO. Sem ela três regras nascem mortas ao mesmo tempo: a menção à
    // IA nunca casa, o `GroupInfo` nunca detecta que NÓS fomos removidos, e o
    // público de membros de campanha manda DM para o próprio número (review de
    // correção nº 22). Roda antes do filtro de "acompanhado" de propósito — a
    // identidade do número não depende de qual sala alguém marcou — e só quando
    // o campo está vazio, então não custa nada no caso comum.
    if (
      args.message.fromMe &&
      ((config.bridgeLid === undefined && args.message.senderLid) ||
        (config.bridgePhone === undefined && args.message.senderPhone))
    ) {
      await runWithRetry(
        () =>
          ctx.runMutation(internal.channelConfigs.internalLearnBridgeIdentity, {
            configId: args.configId,
            ...(args.message.senderLid ? { lid: args.message.senderLid } : {}),
            ...(args.message.senderPhone ? { phone: args.message.senderPhone } : {}),
          }),
        { onRetry: logIngestRetry("learnBridgeIdentity") }
      );
    }

    const target = await ctx.runQuery(internal.conversations.internalGetGroupIngestTarget, {
      channelConfigId: args.configId,
      jid: args.message.chatJid,
    });
    if (!target) return null; // grupo desconhecido — D4

    if (!target.monitored) {
      // Não acompanhado: só atividade + nome do membro, nunca o conteúdo.
      await ctx.runMutation(internal.conversations.internalTouchGroupActivity, {
        groupChatId: target.groupChatId,
        at: args.message.timestamp,
        senderLid: args.message.senderLid,
        senderPhone: args.message.senderPhone,
        senderName: args.message.senderName,
      });
      return null;
    }

    // Idempotência antecipada: o gateway reentrega no retry.
    const existing = await ctx.runQuery(internal.conversations.internalGetMessageByExternalId, {
      organizationId: config.organizationId,
      externalId: args.message.externalId,
    });
    if (existing) return null;

    const metadata: Record<string, unknown> = { ...(args.message.metadata ?? {}) };

    // Quote: resolve o id local da mensagem citada (quando ela já está no CRM).
    if (args.message.quote?.stanzaId) {
      metadata.quoted = {
        externalId: args.message.quote.stanzaId,
        ...(args.message.quote.participant
          ? { participant: args.message.quote.participant }
          : {}),
      };
      const quotedTarget = await ctx.runQuery(
        internal.conversations.internalGetMessageByExternalId,
        { organizationId: config.organizationId, externalId: args.message.quote.stanzaId }
      );
      if (quotedTarget?._id) metadata.quotedMessageId = quotedTarget._id;
    }

    // Política de mídia do grupo (v0.62): decidida ANTES do download — o ponto
    // é não gastar storage nem banda com a foto de bicicleta usada que alguém
    // postou no grupo de compra e venda. O que não é baixado fica guardado
    // (descriptor CIFRADO, tabela isolada) para download sob demanda.
    let attachments: Id<"files">[] | undefined;
    let deferredMedia: DeferredMediaArg | undefined;
    const media = args.message.media;
    if (media) {
      const decision = shouldAutoDownloadGroupMedia({
        mediaKind: media.kind,
        contentType: args.message.contentType,
        numberDefault: config.bridgeGroupMedia,
        groupOverride: target.mediaPolicy,
        fromMe: args.message.fromMe,
        content: args.message.content,
        mentions: args.message.mentions,
        quotedParticipantJid: args.message.quote?.participant,
        ourLid: config.bridgeLid,
        ourPhone: config.bridgePhone,
        aiMode: target.aiMode,
        aiKeywords: target.aiKeywords,
      });
      if (decision.download) {
        attachments = await downloadInboundMedia(ctx, {
          config,
          media,
          externalId: args.message.externalId,
          metadata,
        });
      } else {
        const safe = sanitizeBridgeMediaMeta(media);
        metadata.bridgeMedia = safe;
        const expiresAt = Date.now() + GROUP_MEDIA_DEFERRED_TTL_MS;
        // NÃO é falha: sem `mediaPending`/`mediaSkipped`/`mediaError` — o
        // inbox mostra "baixar", não "problema de mídia".
        const deferredMeta: Record<string, unknown> = {
          kind: decision.kind,
          ...(safe.mimeType ? { mimeType: safe.mimeType } : {}),
          ...(safe.filename ? { filename: safe.filename } : {}),
          ...(safe.fileLength !== undefined ? { fileLength: safe.fileLength } : {}),
          expiresAt,
          reason: "policy",
        };
        if (safe.fileLength !== undefined && safe.fileLength > MAX_BRIDGE_MEDIA_BYTES) {
          // Passa do teto de 25 MB: nunca seria baixada, nem sob demanda. Nada
          // de descriptor guardado e nada de botão — o front diz o porquê.
          deferredMeta.tooBig = true;
        } else {
          try {
            deferredMedia = {
              descriptorEncrypted: await encryptSecret(JSON.stringify(media.descriptor ?? {})),
              kind: decision.kind,
              ...(safe.mimeType ? { mimeType: safe.mimeType } : {}),
              ...(safe.filename ? { filename: safe.filename } : {}),
              ...(safe.fileLength !== undefined ? { fileLength: safe.fileLength } : {}),
              expiresAt,
            };
          } catch (e) {
            // Sem chave de cifra não há como guardar o descriptor com segurança:
            // a mídia nasce indisponível em vez de ir em texto claro.
            console.warn(
              `Mídia de grupo sem cifra disponível — não será possível baixar depois: ${
                e instanceof Error ? e.message : String(e)
              }`
            );
            deferredMeta.expired = true;
          }
        }
        metadata.mediaDeferred = deferredMeta;
      }
    }

    const safeMetadata = stripMediaKeyMaterial(metadata) as Record<string, unknown>;
    const common = {
      organizationId: config.organizationId,
      groupChatId: target.groupChatId,
      channelConfigId: args.configId,
      externalId: args.message.externalId,
      content: args.message.content,
      contentType: args.message.contentType,
      attachments,
      mentions: args.message.mentions,
      quotedParticipantJid: args.message.quote?.participant,
      sentAt: args.message.timestamp,
      metadata: safeMetadata,
      ...(deferredMedia ? { deferredMedia } : {}),
    };

    if (args.message.fromMe) {
      // Saiu do nosso número: eco do CRM (morre na idempotência) ou alguém
      // digitando no app do celular dentro do grupo.
      await runWithRetry(() => ctx.runMutation(internal.conversations.internalReceiveGroupDeviceMessage, common), {
        onRetry: logIngestRetry("receiveGroupDeviceMessage"),
      });
      return null;
    }

    await runWithRetry(
      () =>
        ctx.runMutation(internal.conversations.internalReceiveGroupMessage, {
          ...common,
          senderLid: args.message.senderLid,
          senderPhone: args.message.senderPhone,
          senderName: args.message.senderName,
        }),
      { onRetry: logIngestRetry("receiveGroupMessage") }
    );
    return null;
  },
});

/**
 * Backfill idempotente: tira o material de chave (`MediaKey`, `FileEncSHA256` e
 * afins) das mensagens que já foram gravadas com o descriptor inteiro do
 * whatsmeow em `metadata.bridgeMedia` — ou com o evento cru em `metadata.raw`.
 * Molde: `internal.transcription.internalBackfillTranscriptText`.
 *
 * Roda com: `npx convex run bridge:internalBackfillBridgeMediaKeys '{}'`
 * (devolve quantas mensagens foram reescritas; rodar de novo devolve 0).
 */
export const internalBackfillBridgeMediaKeys = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const messages = await ctx.db.query("messages").collect();
    let patched = 0;
    for (const message of messages) {
      const metadata = message.metadata;
      if (!metadata) continue;

      const cleaned = stripMediaKeyMaterial(metadata) as Record<string, unknown>;
      const rawMedia = metadata.bridgeMedia;
      if (rawMedia && typeof rawMedia === "object" && !Array.isArray(rawMedia)) {
        cleaned.bridgeMedia = sanitizeBridgeMediaMeta(rawMedia as Record<string, any>);
      }

      if (JSON.stringify(cleaned) === JSON.stringify(metadata)) continue;
      await ctx.db.patch(message._id, { metadata: cleaned });
      patched++;
    }
    return patched;
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Histórico do aparelho — recuperação das mensagens que o webhook não trouxe
// ─────────────────────────────────────────────────────────────────────────────
//
// O webhook é a fonte primária e continua sendo. Isto aqui é a rede embaixo
// dele: o gateway wuzapi mantém um store próprio por instância, e cada linha
// traz o evento whatsmeow ORIGINAL — o mesmo que `parseBridgeEvent` já sabe ler.
// Então a importação reusa o parser e o ingest inteiros, em vez de abrir uma
// segunda rota de interpretação para as mesmas mensagens.
//
// São duas fases porque o pedido de sync ao WhatsApp é ASSÍNCRONO: a fase 1
// liga o store e pede; a fase 2 (agendada) lê e importa.

/** Janela entre pedir o HistorySync e ler o store. O sync chega pelo socket. */
const HISTORY_SYNC_SETTLE_MS = 25_000;

/** Contexto que as duas fases precisam, numa consulta só. */
export const internalGetHistorySyncContext = internalQuery({
  args: { configId: v.id("channelConfigs") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) return null;

    // Conversas mais recentes DESTA org, do mais novo para o mais antigo. O
    // filtro por canal é aplicado depois: conversa antiga pode ter
    // `channelConfigId` de uma config já removida (re-provisionamento), e
    // ignorá-la deixaria justamente as conversas antigas sem recuperação.
    const conversations = await ctx.db
      .query("conversations")
      .withIndex("by_organization_and_last_message", (q) =>
        q.eq("organizationId", config.organizationId)
      )
      .order("desc")
      .take(BRIDGE_HISTORY_MAX_CHATS * 3);

    const chats: { leadId: Id<"leads">; phone: string }[] = [];
    const seen = new Set<string>();
    for (const conversation of conversations) {
      if (conversation.channel !== "whatsapp") continue;
      if (conversation.archivedAt) continue;
      if (chats.length >= BRIDGE_HISTORY_MAX_CHATS) break;

      const lead = await getLeadRef(ctx.db, conversation.leadId);
      if (!lead || lead.organizationId !== config.organizationId) continue;
      const contact = lead.contactId ? await ctx.db.get(lead.contactId) : null;
      const phone = contact?.whatsappNumber ?? contact?.phone;
      if (!phone) continue;

      const digits = phone.replace(/\D/g, "");
      if (seen.has(digits)) continue;
      seen.add(digits);
      chats.push({ leadId: lead._id, phone: digits });
    }

    return {
      organizationId: config.organizationId,
      // configId vem de fora: canal não-WhatsApp vira null (quem lê exige "bridge").
      provider: config.channel === "whatsapp" ? configProvider(config) : null,
      status: config.status,
      baseUrl: config.bridgeBaseUrl ?? null,
      tokenEncrypted: config.bridgeTokenEncrypted ?? null,
      enabled: config.bridgeHistoryEnabled === true,
      limit: normalizeHistoryLimit(config.bridgeHistoryLimit),
      days: normalizeHistoryDays(config.bridgeHistoryDays),
      chats,
    };
  },
});

/** Carimba o resultado da última sincronização (a UI lê daqui). */
export const internalRecordHistorySync = internalMutation({
  args: {
    configId: v.id("channelConfigs"),
    result: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) return null;
    await ctx.db.patch(args.configId, {
      bridgeHistoryLastSyncAt: Date.now(),
      bridgeHistoryLastResult: args.result.slice(0, 300),
      updatedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Liga/desliga e ajusta o histórico do aparelho DESTE número.
 *
 * Caminho ÚNICO para esses três campos, de propósito: além de gravar no CRM,
 * precisa ecoar o teto no gateway (`POST /session/history`), senão o operador
 * liga o interruptor, nada passa a ser guardado, e só descobre na primeira
 * sincronização vazia. Desligar manda `history: 0` — para de guardar lá também,
 * em vez de deixar o store crescendo num gateway que ninguém mais lê.
 *
 * O eco no gateway é BEST-EFFORT: se ele estiver fora do ar a preferência fica
 * gravada mesmo assim (e a próxima sincronização reenvia o teto), porque perder
 * a escolha do usuário por causa de um gateway momentaneamente mudo é pior.
 */
/**
 * Grava SÓ os três campos do histórico. Mutation própria (em vez de
 * `internalPatchConfig`) porque aquela exige `settings:manage` do usuário
 * logado, e o caminho de ops — `npx convex run` — não tem usuário. A permissão
 * fica no wrapper público abaixo, que é o único que um cliente alcança.
 */
export const internalPatchBridgeHistory = internalMutation({
  args: {
    configId: v.id("channelConfigs"),
    enabled: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    days: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const config = await ctx.db.get(args.configId);
    if (!config) throw new Error("Canal não encontrado");
    if (config.channel !== "whatsapp" || configProvider(config) !== "bridge") {
      throw new Error("Histórico do aparelho só existe no canal bridge");
    }
    await ctx.db.patch(args.configId, {
      ...(args.enabled !== undefined ? { bridgeHistoryEnabled: args.enabled } : {}),
      ...(args.limit !== undefined ? { bridgeHistoryLimit: normalizeHistoryLimit(args.limit) } : {}),
      ...(args.days !== undefined ? { bridgeHistoryDays: normalizeHistoryDays(args.days) } : {}),
      updatedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Implementação ÚNICA de "ajustar o histórico deste número": grava no CRM e ecoa
 * o teto no gateway. Sem gate de permissão — quem chama é o wrapper público (que
 * confere antes) ou a operação, via
 * `npx convex run bridge:internalApplyBridgeHistoryConfig '{"configId":"…","enabled":true}'`.
 */
export const internalApplyBridgeHistoryConfig = internalAction({
  args: {
    configId: v.id("channelConfigs"),
    enabled: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    days: v.optional(v.number()),
  },
  returns: v.object({ gatewayApplied: v.boolean(), detail: v.string() }),
  handler: async (ctx, args): Promise<{ gatewayApplied: boolean; detail: string }> => {
    await ctx.runMutation(internal.bridge.internalPatchBridgeHistory, {
      configId: args.configId,
      enabled: args.enabled,
      limit: args.limit,
      days: args.days,
    });

    // Relê DEPOIS de gravar: assim o eco no gateway usa o valor que de fato
    // ficou salvo (já normalizado), e não o que veio no argumento.
    const config = await ctx.runQuery(internal.bridge.internalGetHistorySyncContext, {
      configId: args.configId,
    });
    if (!config) throw new Error("Canal não encontrado");

    if (!config.baseUrl || !config.tokenEncrypted) {
      return { gatewayApplied: false, detail: "Preferência salva (gateway não configurado)" };
    }

    const token = await decryptSecret(config.tokenEncrypted);
    const req = buildSetHistoryRequest({
      baseUrl: config.baseUrl,
      token,
      // Desligar manda 0: para de guardar lá também, em vez de deixar o store
      // crescendo num gateway que ninguém mais lê.
      history: config.enabled ? config.limit : 0,
    });
    const res = await fetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
    }).catch(() => null);

    if (!res || !res.ok) {
      return {
        gatewayApplied: false,
        detail: "Preferência salva, mas o gateway não confirmou — tente sincronizar depois",
      };
    }
    return {
      gatewayApplied: true,
      detail: config.enabled
        ? `Guardando até ${config.limit} mensagens por conversa (janela de ${config.days} dias)`
        : "Histórico desligado no gateway",
    };
  },
});

/**
 * Liga/desliga e ajusta o histórico do aparelho DESTE número (superfície do app).
 *
 * Caminho ÚNICO para esses três campos, de propósito: além de gravar no CRM,
 * precisa ecoar o teto no gateway, senão o operador liga o interruptor, nada
 * passa a ser guardado, e só descobre na primeira sincronização vazia.
 *
 * O eco no gateway é BEST-EFFORT: se ele estiver fora do ar a preferência fica
 * gravada mesmo assim (e a próxima sincronização reenvia o teto), porque perder
 * a escolha do usuário por causa de um gateway momentaneamente mudo é pior.
 */
export const setBridgeHistoryConfig = action({
  args: {
    configId: v.id("channelConfigs"),
    enabled: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    days: v.optional(v.number()),
  },
  returns: v.object({ gatewayApplied: v.boolean(), detail: v.string() }),
  handler: async (ctx, args): Promise<{ gatewayApplied: boolean; detail: string }> => {
    const config = await ctx.runQuery(internal.bridge.internalGetHistorySyncContext, {
      configId: args.configId,
    });
    if (!config) throw new Error("Canal não encontrado");
    // Permissão ANTES de qualquer escrita ou chamada ao gateway.
    await ctx.runQuery(internal.channelConfigs.internalRequireSettingsManage, {
      organizationId: config.organizationId,
    });
    if (config.provider !== "bridge") {
      throw new Error("Histórico do aparelho só existe no canal bridge");
    }

    return await ctx.runAction(internal.bridge.internalApplyBridgeHistoryConfig, {
      configId: args.configId,
      enabled: args.enabled,
      limit: args.limit,
      days: args.days,
    });
  },
});

/**
 * Fase 1 (disparada pelo botão em Configurações → Canais): liga o store do
 * gateway no teto configurado e pede um HistorySync por conversa. Agenda a
 * fase 2 para daqui a `HISTORY_SYNC_SETTLE_MS`.
 *
 * Gate: `settings:manage` — mesma permissão que edita o canal. E o toggle da
 * org precisa estar ligado: sem ele o CRM não toca nesses endpoints.
 */
export const syncBridgeHistory = action({
  args: { configId: v.id("channelConfigs") },
  returns: v.object({ requested: v.number(), detail: v.string() }),
  handler: async (ctx, args): Promise<{ requested: number; detail: string }> => {
    const config = await ctx.runQuery(internal.bridge.internalGetHistorySyncContext, {
      configId: args.configId,
    });
    if (!config) throw new Error("Canal não encontrado");
    await ctx.runQuery(internal.channelConfigs.internalRequireSettingsManage, {
      organizationId: config.organizationId,
    });
    if (config.provider !== "bridge") {
      throw new Error("Histórico do aparelho só existe no canal bridge");
    }
    if (!config.enabled) {
      throw new Error("Ative o histórico do aparelho neste número antes de sincronizar");
    }
    if (!config.baseUrl || !config.tokenEncrypted) {
      throw new Error("Configuração bridge incompleta — gateway ou token ausente");
    }

    const token = await decryptSecret(config.tokenEncrypted);

    // 1) Liga/ajusta o store. Sem isto o `GET /chat/history` responde 501.
    const setRes = await fetch(
      buildSetHistoryRequest({ baseUrl: config.baseUrl, token, history: config.limit }).url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", token },
        body: JSON.stringify({ history: config.limit }),
      }
    ).catch(() => null);
    if (!setRes || !setRes.ok) {
      const detail = `Gateway recusou ligar o histórico (HTTP ${setRes?.status ?? "sem resposta"})`;
      await ctx.runMutation(internal.bridge.internalRecordHistorySync, {
        configId: args.configId,
        result: detail,
      });
      throw new Error(detail);
    }

    // 2) Pede um HistorySync por conversa. Falha individual não derruba a rodada:
    //    o store pode já ter a conversa de sincronizações anteriores.
    let requested = 0;
    for (const chat of config.chats) {
      const chatJid = phoneToChatJid(chat.phone);
      if (!chatJid) continue;
      const req = buildRequestHistorySyncRequest({
        baseUrl: config.baseUrl,
        token,
        chatJid,
        count: config.limit,
      });
      const res = await fetch(req.url, { method: "GET", headers: req.headers }).catch(() => null);
      if (res?.ok) requested++;
    }

    await ctx.runMutation(internal.bridge.internalRecordHistorySync, {
      configId: args.configId,
      result: `Sincronização pedida para ${requested} conversa(s) — importando…`,
    });

    // 3) O HistorySync chega pelo socket alguns segundos depois; a leitura vai
    //    para uma execução separada em vez de dormir dentro desta action.
    await ctx.scheduler.runAfter(HISTORY_SYNC_SETTLE_MS, internal.bridge.internalImportBridgeHistory, {
      configId: args.configId,
    });

    return {
      requested,
      detail: `Pedido enviado para ${requested} conversa(s). A importação roda em ~${Math.round(HISTORY_SYNC_SETTLE_MS / 1000)}s.`,
    };
  },
});

/**
 * Fase 2: lê o store do gateway conversa a conversa e reinjeta no ingest o que
 * ainda não existe no CRM.
 *
 * Cada linha volta a passar por `parseBridgeEvent` e pelo mesmo ingest do
 * webhook — incluindo a idempotência por `externalId`, que é o que torna
 * re-sincronizar seguro: rodar duas vezes não duplica nada.
 *
 * ESCOPO DELIBERADO: só importa mensagem NOSSA (`fromMe`). Ver o filtro abaixo.
 */
export const internalImportBridgeHistory = internalAction({
  args: { configId: v.id("channelConfigs") },
  returns: v.object({ imported: v.number(), scanned: v.number(), detail: v.string() }),
  handler: async (ctx, args): Promise<{ imported: number; scanned: number; detail: string }> => {
    const config = await ctx.runQuery(internal.bridge.internalGetHistorySyncContext, {
      configId: args.configId,
    });
    if (!config || config.provider !== "bridge" || !config.enabled) {
      return { imported: 0, scanned: 0, detail: "Histórico desligado — nada a importar" };
    }
    if (config.status !== "active" || !config.baseUrl || !config.tokenEncrypted) {
      return { imported: 0, scanned: 0, detail: "Canal inativo ou incompleto" };
    }

    const token = await decryptSecret(config.tokenEncrypted);
    const now = Date.now();
    let imported = 0;
    let scanned = 0;
    let lastError: string | null = null;

    for (const chat of config.chats) {
      const chatJid = phoneToChatJid(chat.phone);
      if (!chatJid) continue;

      const req = buildGetHistoryRequest({
        baseUrl: config.baseUrl,
        token,
        chatJid,
        limit: config.limit,
      });
      const res = await fetch(req.url, { method: "GET", headers: req.headers }).catch(() => null);
      if (!res) {
        lastError = "Gateway inacessível";
        continue;
      }
      const body = await res.json().catch(() => ({}));
      const parsed = parseBridgeHistoryResponse(res.ok, res.status, body);
      if (!parsed.ok) {
        // `disabled` aqui significa que o store caiu para 0 no gateway (restart,
        // reprovisionamento). Vale registrar e parar: as demais conversas vão
        // responder o mesmo 501, e martelar o gateway não conserta.
        lastError = parsed.error;
        if (parsed.disabled) break;
        continue;
      }

      const rows = selectHistoryRows(parsed.rows, {
        now,
        days: config.days,
        limit: config.limit,
      });
      scanned += rows.length;

      for (const row of rows) {
        // Mais barato perguntar antes do que montar o ingest inteiro: a grande
        // maioria das linhas já veio pelo webhook.
        const existing = await ctx.runQuery(internal.conversations.internalGetMessageByExternalId, {
          organizationId: config.organizationId,
          externalId: row.messageId,
        });
        if (existing) continue;

        // MESMO parser do webhook — o `data_json` é o evento whatsmeow original.
        const event = parseBridgeEvent({ type: "Message", event: row.event });
        if (event.kind !== "message") continue;

        // SÓ mensagens que saíram do nosso número.
        //
        // É a lacuna real: a recebida chega pelo webhook e sempre chegou, a
        // enviada pelo app do celular é que sumia. E importar uma RECEBIDA
        // antiga é perigoso de um jeito que não dá para desfazer — ela entra
        // por `internalReceiveMessage`, que enfileira o atendente IA; numa org
        // em autopilot o resultado é a IA respondendo no WhatsApp a uma
        // pergunta de cinco dias atrás, para um cliente de verdade. Esse caminho
        // precisa de carimbo próprio e supressão de gatilhos antes de existir.
        if (!event.message.fromMe) continue;
        // O store do gateway é por instância, mas o JID do chat é a verdade sobre
        // com quem é a conversa. Se o parser resolveu outro telefone, algo está
        // fora do lugar (grupo, LID) e é melhor pular do que criar lead errado.
        if (event.message.from !== chat.phone) continue;

        await ctx.runAction(internal.bridge.internalIngestBridgeMessage, {
          configId: args.configId,
          message: event.message,
          fromHistory: true,
        });
        imported++;
      }
    }

    const detail =
      lastError && imported === 0
        ? `Falhou: ${lastError}`
        : `${imported} mensagem(ns) recuperada(s) de ${scanned} analisada(s)${lastError ? ` (último aviso: ${lastError})` : ""}`;
    await ctx.runMutation(internal.bridge.internalRecordHistorySync, {
      configId: args.configId,
      result: detail,
    });

    return { imported, scanned, detail };
  },
});
