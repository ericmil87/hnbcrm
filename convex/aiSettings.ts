/**
 * Configuração de IA da organização — leitura de status + ativação.
 * A seção "IA" de Configurações (F4) consome/estende isto.
 *
 * Invariante A: tudo opt-in. Ativar exige settings/manage E o aceite LGPD
 * explícito ("minha política divulga uso de IA + transferência internacional").
 * O runtime (orgAiActive) só roda com enabled && lgpdAck.
 */
import { v } from "convex/values";
import {
  action,
  query,
  mutation,
  internalAction,
  internalQuery,
  internalMutation,
  MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { encryptSecret, secretLast4 } from "./lib/secretCrypto";
import {
  DEFAULT_AGENDA_HEADER,
  agendaUrlProblem,
  isValidHeaderName,
} from "./lib/externalAgenda";
import { requireAuth, requirePermission, requireAccountWithEmail } from "./lib/auth";
import { buildAuditDescription } from "./lib/auditDescription";
import {
  DEFAULT_MODELS,
  DEFAULT_STORED_MODELS,
  OPENCODE_GO_MODELS,
  OPENROUTER_ONLY_MODELS,
  isRetiredModel,
  routeInfo,
  supportsVision,
  visionModelOptions,
} from "./lib/llm/registry";
import { AiProduct, effectivePlatformOrder } from "./lib/agentRoutes";
import { seedAttendantCore } from "./lib/attendantSeed";
import {
  readAgentTexts,
  stripAgentTexts,
} from "./lib/agentProfileTexts";
import { resolveBotGuardSettings } from "./lib/botGuard";
import {
  agentProfilePatchValidator,
  computeAcceptanceMetrics,
  mergeBotGuard,
  setFeatureTogglesCore,
  setHumanHoldCore,
  updateAgentProfileCore,
} from "./lib/attendantConfigOps";
// Custo de IA + teto em R$ (v0.69, T04).
import { getMonthlyUsageDoc } from "./aiSpend";
import { getOrgUsageMonthly, totalAttendances } from "./lib/attendanceLedger";
import {
  evaluateSpend,
  isValidMonthKey,
  monthKeyUtc,
  mergeSpendCap,
  resolveSpendCap,
  validateSpendCapInput,
} from "./lib/aiSpend";
import { assertOutboundUrl } from "./lib/outboundUrl";

// Normaliza o override de um produto para a UI: ausência vira o sentinela que o
// select renderiza ("inherit" = herda a org; "" = modelo automático).
function productRoutingOf(routing: { order?: string; model?: string } | undefined) {
  return { order: routing?.order ?? "inherit", model: routing?.model ?? "" };
}

export const getAiStatus = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    enabled: v.boolean(),
    lgpdAckDone: v.boolean(),
    active: v.boolean(), // enabled && lgpdAck — o que o runtime de fato usa
    // Toggles por produto (P3): undefined no config = ligado.
    copilotEnabled: v.boolean(),
    attendantEnabled: v.boolean(),
    // Leitura de imagens (visão): custa por imagem, então default FALSE —
    // ao contrário dos dois acima, onde undefined significa ligado.
    visionEnabled: v.boolean(),
    // "A IA espera quando a equipe responde" (`lib/humanHold.ts`); null = não espera.
    humanHold: v.union(
      v.object({
        replyHoldMinutes: v.optional(v.union(v.number(), v.literal("until_returned"))),
        assumeIdleMinutes: v.optional(v.number()),
      }),
      v.null()
    ),
    // IA DENTRO de grupos de WhatsApp (F4). Como a visão, `undefined` = OFF:
    // responder num grupo alcança gente que nunca falou com a empresa.
    groupAgentEnabled: v.boolean(),
    // Aceite próprio do autopilot em GRUPO (review de segurança nº 5). A UI da
    // política da sala usa isto para avisar antes de oferecer "autopilot".
    groupAutopilotAckDone: v.boolean(),
    // Aceite de risco do canal bridge (P1): habilita atendente em canais não-oficiais.
    bridgeAiAckDone: v.boolean(),
    // v4.2: estado p/ o wizard de ativação em 1 fluxo.
    hasAttendant: v.boolean(),
    hasBridgeChannel: v.boolean(),
    // Número por QR code de fato conectado (sessão `connected`): com a IA ativa
    // e sem `bridgeAiAck`, a IA fica muda nele e a UI mostra o aviso que resolve.
    hasConnectedBridgeChannel: v.boolean(),
    models: v.object({
      copilot: v.string(),
      attendant: v.string(),
      classify: v.string(),
      complex: v.optional(v.string()),
    }),
    strictZdr: v.boolean(),
    monthlyConversationBudget: v.union(v.number(), v.null()),
    // Roteamento de provider (UI de Configurações → IA).
    providerMode: v.union(v.literal("platform"), v.literal("byo")),
    platformOrder: v.string(), // "auto" | "openrouter-first" | "opencode-only" | "openrouter-only"
    // Override por produto. `order: "inherit"` = segue o platformOrder da org;
    // `model: ""` (só visão) = Automático, a cadeia inteira com fallover.
    products: v.object({
      copilot: v.object({ order: v.string(), model: v.string() }),
      attendant: v.object({ order: v.string(), model: v.string() }),
      vision: v.object({ order: v.string(), model: v.string() }),
      groupPosts: v.object({ order: v.string(), model: v.string() }),
      groupAgent: v.object({ order: v.string(), model: v.string() }),
      // Telegram F3 (D16): `model: ""` = padrão (deepseek-flash-latest no OpenRouter).
      telegramCopilot: v.object({ order: v.string(), model: v.string() }),
      // Tradução automática (F1): `model: ""` = padrão (deepseek-flash-latest no OpenRouter).
      translation: v.object({ order: v.string(), model: v.string() }),
    }),
    byo: v.union(
      v.object({
        provider: v.string(),
        baseUrl: v.union(v.string(), v.null()),
        keyLast4: v.union(v.string(), v.null()),
      }),
      v.null()
    ),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    const aiConfig = org?.settings.aiConfig;
    const enabled = aiConfig?.enabled === true;
    const lgpdAckDone = aiConfig?.lgpdAck !== undefined;
    const aiMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) =>
        q.eq("organizationId", args.organizationId).eq("type", "ai")
      )
      .collect();
    const channelConfigs = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();
    return {
      enabled,
      lgpdAckDone,
      active: enabled && lgpdAckDone,
      copilotEnabled: aiConfig?.copilotEnabled !== false,
      attendantEnabled: aiConfig?.attendantEnabled !== false,
      visionEnabled: aiConfig?.visionEnabled === true,
      // `assumeIdleSince` é interno (corte do passivo): a tela não recebe.
      humanHold: aiConfig?.humanHold
        ? {
            replyHoldMinutes: aiConfig.humanHold.replyHoldMinutes,
            assumeIdleMinutes: aiConfig.humanHold.assumeIdleMinutes,
          }
        : null,
      groupAgentEnabled: aiConfig?.groupAgentEnabled === true,
      groupAutopilotAckDone: aiConfig?.groupAutopilotAck !== undefined,
      bridgeAiAckDone: aiConfig?.bridgeAiAck !== undefined,
      hasAttendant: aiMembers.some(
        (m) => m.status === "active" && m.agentProfile?.kind === "attendant"
      ),
      hasBridgeChannel: channelConfigs.some(
        (c) => c.channel === "whatsapp" && c.provider === "bridge" && c.status === "active"
      ),
      hasConnectedBridgeChannel: channelConfigs.some(
        (c) =>
          c.channel === "whatsapp" &&
          c.provider === "bridge" &&
          c.status === "active" &&
          c.bridgeSessionState === "connected"
      ),
      models: {
        copilot: aiConfig?.providerConfig?.models.copilot ?? DEFAULT_MODELS.copilot,
        attendant: aiConfig?.providerConfig?.models.attendant ?? DEFAULT_MODELS.attendant,
        classify: aiConfig?.providerConfig?.models.classify ?? DEFAULT_MODELS.classify,
        complex: aiConfig?.providerConfig?.models.complex ?? DEFAULT_MODELS.complex,
      },
      strictZdr: aiConfig?.providerConfig?.strictZdr === true,
      monthlyConversationBudget: aiConfig?.monthlyConversationBudget ?? null,
      products: {
        copilot: productRoutingOf(aiConfig?.providerConfig?.products?.copilot),
        attendant: productRoutingOf(aiConfig?.providerConfig?.products?.attendant),
        vision: productRoutingOf(aiConfig?.providerConfig?.products?.vision),
        groupPosts: productRoutingOf(aiConfig?.providerConfig?.products?.groupPosts),
        groupAgent: productRoutingOf(aiConfig?.providerConfig?.products?.groupAgent),
        telegramCopilot: productRoutingOf(aiConfig?.providerConfig?.products?.telegramCopilot),
        translation: productRoutingOf(aiConfig?.providerConfig?.products?.translation),
      },
      providerMode: aiConfig?.providerConfig?.mode ?? "platform",
      platformOrder: aiConfig?.providerConfig?.platformOrder ?? "auto",
      byo: await (async () => {
        const pc = aiConfig?.providerConfig;
        if (pc?.mode !== "byo" || !pc.byo) return null;
        const secret = await ctx.db.get(pc.byo.apiKeyRef.id);
        return {
          provider: pc.byo.provider,
          baseUrl: pc.byo.baseUrl ?? null,
          keyLast4: secret?.last4 ?? null,
        };
      })(),
    };
  },
});

// ── P3: toggles separados Copiloto × Atendente (org-level, sob o mestre) ──
export const setFeatureToggles = mutation({
  args: {
    organizationId: v.id("organizations"),
    copilotEnabled: v.optional(v.boolean()),
    attendantEnabled: v.optional(v.boolean()),
    visionEnabled: v.optional(v.boolean()),
    groupAgentEnabled: v.optional(v.boolean()),
    // P4.1 — resposta em áudio (`lib/tts.ts`): ligar/desligar, voz de catálogo
    // (`voiceReply.getVoiceReplySettings().voices`) e aviso de voz sintética
    // opcional (`""` remove). Ausente = não mexe.
    voiceReplyEnabled: v.optional(v.boolean()),
    voiceReplyVoice: v.optional(v.string()),
    voiceReplyNotice: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx); // sessão anônima legada não liga IA
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Ative a IA primeiro");
    const { organizationId: _org, ...toggles } = args;
    return await setFeatureTogglesCore(ctx, { org, member, toggles, via: "settings" });
  },
});

// ── A IA espera quando a equipe responde (`lib/humanHold.ts`) ──
export const setHumanHold = mutation({
  args: {
    organizationId: v.id("organizations"),
    // 15 | 30 | 60 | 120 | "until_returned"; null = não esperar; ausente = não muda.
    replyHoldMinutes: v.optional(v.union(v.number(), v.literal("until_returned"), v.null())),
    // "Volta depois de assumir" (`lib/assumeIdle.ts`): 60 | 240 | 720 | 1440; null = nunca; ausente = não muda.
    assumeIdleMinutes: v.optional(v.union(v.number(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    return await setHumanHoldCore(ctx, {
      org,
      member,
      replyHoldMinutes: args.replyHoldMinutes,
      assumeIdleMinutes: args.assumeIdleMinutes,
      via: "settings",
    });
  },
});

// ── P1: aceite org-level de risco do canal bridge (API não-oficial) ──
// Aceitar exige o checkbox explícito; revogar remove o objeto do config (o
// histórico de quem aceitou/revogou fica no auditLog — severidade high).
// A revogação vale IMEDIATAMENTE até para runs em voo: "bridge_sem_aceite" é
// condição de elegibilidade re-checada no commit transacional do atendente.
export const setBridgeAiAck = mutation({
  args: {
    organizationId: v.id("organizations"),
    accept: v.boolean(),
    riskAck: v.optional(v.boolean()), // obrigatório true ao aceitar
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx); // sessão anônima legada não liga IA
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Ative a IA primeiro");
    const current = org.settings.aiConfig;

    const now = Date.now();
    if (args.accept) {
      if (args.riskAck !== true) {
        throw new Error(
          "Para ativar a IA em canais não-oficiais, confirme que aceita o risco de banimento permanente do número"
        );
      }
      if (current.bridgeAiAck !== undefined) return null; // já aceito — idempotente
      await ctx.db.patch(args.organizationId, {
        settings: {
          ...org.settings,
          aiConfig: { ...current, bridgeAiAck: { acceptedAt: now, acceptedBy: member._id } },
        },
        updatedAt: now,
      });
    } else {
      if (current.bridgeAiAck === undefined) return null;
      const { bridgeAiAck: _removed, ...rest } = current;
      await ctx.db.patch(args.organizationId, {
        settings: { ...org.settings, aiConfig: rest },
        updatedAt: now,
      });
    }

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { bridgeAiAck: current.bridgeAiAck !== undefined },
        after: { bridgeAiAck: args.accept },
      },
      metadata: { aiConfig: true, bridgeRisk: true },
      description: args.accept
        ? "Aceitou o risco de banimento e liberou o atendente IA em canais bridge (não-oficiais)"
        : "Revogou o aceite de risco — atendente IA bloqueado em canais bridge",
      severity: "high",
      createdAt: now,
    });
    return null;
  },
});

/**
 * Aceite PRÓPRIO do autopilot em GRUPO (review de segurança nº 5).
 *
 * O `autopilotEarlyAck` do atendente 1 a 1 foi assinado para outro risco: a IA
 * responder sozinha a UMA pessoa que escreveu para a empresa. Publicar sozinha
 * numa sala com dezenas de terceiros — gente que nunca falou com a empresa —
 * é risco maior, e passava apoiado num aceite dado para o menor.
 *
 * Com o atendente já em `autopilot` este aceite é dispensável: a política do
 * grupo herda o que a org já pratica. Ele existe para o caso do atendente em
 * `suggest` e a sala em `autopilot`.
 *
 * Revogar remove o objeto e vale IMEDIATAMENTE: `effectiveReplyMode` é lido no
 * CLAIM de cada turno, então a sala cai para sugestão já no próximo.
 */
export const setGroupAutopilotAck = mutation({
  args: {
    organizationId: v.id("organizations"),
    accept: v.boolean(),
    riskAck: v.optional(v.boolean()), // obrigatório true ao aceitar
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx); // sessão anônima legada não liga IA
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Ative a IA primeiro");
    const current = org.settings.aiConfig;

    const now = Date.now();
    if (args.accept) {
      if (args.riskAck !== true) {
        throw new Error(
          "Para a IA publicar sozinha num grupo, confirme que aceita responder sem revisão humana para todos os participantes da sala"
        );
      }
      if (current.groupAutopilotAck !== undefined) return null; // idempotente
      await ctx.db.patch(args.organizationId, {
        settings: {
          ...org.settings,
          aiConfig: { ...current, groupAutopilotAck: { acceptedAt: now, acceptedBy: member._id } },
        },
        updatedAt: now,
      });
    } else {
      if (current.groupAutopilotAck === undefined) return null;
      const { groupAutopilotAck: _removed, ...rest } = current;
      await ctx.db.patch(args.organizationId, {
        settings: { ...org.settings, aiConfig: rest },
        updatedAt: now,
      });
    }

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { groupAutopilotAck: current.groupAutopilotAck !== undefined },
        after: { groupAutopilotAck: args.accept },
      },
      metadata: { aiConfig: true, groupAutopilot: true },
      description: args.accept
        ? "Aceitou que a IA publique SOZINHA em grupos de WhatsApp, sem revisão humana"
        : "Revogou o aceite — a IA em grupos volta ao modo sugestão",
      severity: "high",
      createdAt: now,
    });
    return null;
  },
});

// Liga/desliga o master switch. Na PRIMEIRA ativação exige lgpdAck:true —
// registra quem aceitou e quando. Desligar nunca apaga o ack (histórico).
export const setAiEnabled = mutation({
  args: {
    organizationId: v.id("organizations"),
    enabled: v.boolean(),
    lgpdAck: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx); // sessão anônima legada não liga IA
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");

    const current = org.settings.aiConfig ?? {
      enabled: false,
      autoAssign: false,
      handoffThreshold: 0.8,
    };

    const now = Date.now();
    let lgpdAck = current.lgpdAck;
    if (args.enabled && !lgpdAck) {
      if (args.lgpdAck !== true) {
        throw new Error(
          "Para ativar a IA, confirme que sua política de privacidade divulga o uso de IA e a transferência internacional de dados"
        );
      }
      lgpdAck = { acceptedAt: now, acceptedBy: member._id };
    }

    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: { ...current, enabled: args.enabled, lgpdAck },
      },
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { aiEnabled: current.enabled },
        after: { aiEnabled: args.enabled },
      },
      metadata: { aiConfig: true, lgpdAckRecorded: args.enabled && !current.lgpdAck },
      description: args.enabled ? "Ativou a IA da organização" : "Desativou a IA da organização",
      severity: "high",
      createdAt: now,
    });
    return null;
  },
});

// Modo estrito de ZDR: o backend RECUSA rotas não-ZDR (toggle avançado por org).
export const setStrictZdr = mutation({
  args: { organizationId: v.id("organizations"), strictZdr: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const current = org.settings.aiConfig;
    if (!current) throw new Error("Ative a IA primeiro");

    const providerConfig = current.providerConfig ?? {
      mode: "platform" as const,
      zdr: true,
      models: { ...DEFAULT_STORED_MODELS },
    };

    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: {
          ...current,
          providerConfig: { ...providerConfig, strictZdr: args.strictZdr },
        },
      },
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { strictZdr: current.providerConfig?.strictZdr ?? false },
        after: { strictZdr: args.strictZdr },
      },
      description: buildAuditDescription({
        action: "update",
        entityType: "organization",
        metadata: { name: org.name },
      }),
      severity: "medium",
      createdAt: now,
    });
    return null;
  },
});

// ── Gestão do atendente (ativação em 1 toque + personalizar) ──


export const listAttendants = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const aiMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) =>
        q.eq("organizationId", args.organizationId).eq("type", "ai")
      )
      .collect();
    return aiMembers
      .filter((m) => m.agentProfile?.kind === "attendant")
      .map((m) => {
        // Sem os textos grandes: o editor carrega `getAttendantTexts` só ao abrir
        // (membro legado ainda os tem no doc — tirados aqui de qualquer forma).
        const agentProfile = stripAgentTexts(m.agentProfile!);
        return { _id: m._id, name: m.name, status: m.status, agentProfile };
      });
  },
});

/** Persona + conhecimento do atendente, carregados SÓ quando o editor abre. */
export const getAttendantTexts = query({
  args: { agentMemberId: v.id("teamMembers") },
  returns: v.union(
    v.null(),
    v.object({ systemPrompt: v.union(v.string(), v.null()), knowledge: v.union(v.string(), v.null()) })
  ),
  handler: async (ctx, args) => {
    const agent = await ctx.db.get(args.agentMemberId);
    if (!agent || agent.type !== "ai" || !agent.agentProfile) return null;
    // Mesmo gate de quem salva o editor (`updateAgentProfile`).
    await requirePermission(ctx, agent.organizationId, "settings", "manage");
    return await readAgentTexts(ctx, agent);
  },
});

// Ativação em 1 toque: cria o teamMember IA já semeado — modo SUGESTÃO, 24h.
export const createAttendantOneClick = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.optional(v.string()),
    personaId: v.optional(v.string()),
  },
  returns: v.id("teamMembers"),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx); // sessão anônima legada não liga IA
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const aiConfig = org.settings.aiConfig;
    if (!aiConfig?.enabled || !aiConfig.lgpdAck) {
      throw new Error("Ative a IA (com o aceite LGPD) antes de criar o atendente");
    }
    return await seedAttendantCore(ctx, org, member, args);
  },
});

// ── v4.2: ativação em UM fluxo — liga a IA, registra os aceites e cria o
// atendente numa única mutation transacional. MESMOS aceites e auditoria do
// caminho em passos; só a UX muda. Bridge sem aceite → ativa mesmo assim,
// apenas com o bridge de fora (o card continua disponível depois).
export const activateOneFlow = mutation({
  args: {
    organizationId: v.id("organizations"),
    lgpdAck: v.boolean(),
    bridgeRiskAck: v.optional(v.boolean()),
    personaId: v.optional(v.string()),
    attendantName: v.optional(v.string()),
  },
  returns: v.object({
    attendantId: v.id("teamMembers"),
    bridgeEnabled: v.boolean(),
    createdAttendant: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx); // sessão anônima legada não liga IA
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const current = org.settings.aiConfig ?? {
      enabled: false,
      autoAssign: false,
      handoffThreshold: 0.8,
    };
    const now = Date.now();

    let lgpdAck = current.lgpdAck;
    if (!lgpdAck) {
      if (args.lgpdAck !== true) {
        throw new Error(
          "Para ativar a IA, confirme que sua política de privacidade divulga o uso de IA e a transferência internacional de dados"
        );
      }
      lgpdAck = { acceptedAt: now, acceptedBy: member._id };
    }

    const channels = await ctx.db
      .query("channelConfigs")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();
    const hasBridge = channels.some(
      (c) => c.channel === "whatsapp" && c.provider === "bridge" && c.status === "active"
    );
    let bridgeAiAck = current.bridgeAiAck;
    if (hasBridge && args.bridgeRiskAck === true && !bridgeAiAck) {
      bridgeAiAck = { acceptedAt: now, acceptedBy: member._id };
    }

    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: {
          ...current,
          enabled: true,
          lgpdAck,
          attendantEnabled: true,
          ...(bridgeAiAck ? { bridgeAiAck } : {}),
        },
      },
      updatedAt: now,
    });

    // Reusa atendente existente (não duplica em re-ativação).
    const aiMembers = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) =>
        q.eq("organizationId", args.organizationId).eq("type", "ai")
      )
      .collect();
    const existing = aiMembers.find((m) => m.agentProfile?.kind === "attendant");
    let attendantId: Id<"teamMembers">;
    let createdAttendant = false;
    if (existing) {
      attendantId = existing._id;
      // Reativar pelo 1-toque vale como `reactivateTeamMember`: sem limpar
      // `removedAt`, o atendente voltava a responder mas seguia "removido"
      // (API key morta, tarefas/follow-ups dele recusados, "Removido" na Equipe).
      if (existing.status !== "active" || existing.removedAt !== undefined) {
        await ctx.db.patch(existing._id, {
          status: "active",
          removedAt: undefined,
          removedBy: undefined,
          updatedAt: now,
        });
        // O wizard promete "nunca autopilot": um atendente removido que estava
        // em autopilot não volta respondendo sozinho. A regra do wizard depende
        // deste reset, que vale SÓ na reativação (atendente ativo mantém o modo).
        // A mutation é compartilhada com o 1-toque das Configurações, então a
        // origem é a neutra "settings". Passa pelo port de perfil (auditoria).
        if (existing.agentProfile?.mode !== "suggest") {
          await updateAgentProfileCore(ctx, {
            agent: (await ctx.db.get(existing._id))!,
            member,
            via: "settings",
            patch: { mode: "suggest" },
          });
        }
      }
    } else {
      const orgFresh = (await ctx.db.get(args.organizationId))!;
      attendantId = await seedAttendantCore(ctx, orgFresh, member, {
        personaId: args.personaId,
        name: args.attendantName,
      });
      createdAttendant = true;
    }

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { aiEnabled: current.enabled },
        after: { aiEnabled: true },
      },
      metadata: {
        aiConfig: true,
        oneFlow: true,
        lgpdAckRecorded: !current.lgpdAck,
        bridgeAckRecorded: hasBridge && args.bridgeRiskAck === true && !current.bridgeAiAck,
        attendantCreated: createdAttendant,
      },
      description:
        "Ativou a IA em fluxo único (atendente em modo sugestão" +
        (bridgeAiAck && !current.bridgeAiAck ? ", com aceite de risco do bridge" : "") +
        ")",
      severity: "high",
      createdAt: now,
    });

    return { attendantId, bridgeEnabled: hasBridge && bridgeAiAck !== undefined, createdAttendant };
  },
});

// Personalização do perfil. Trocar para AUTOPILOT tem gate de métricas: só após
// >=10 sugestões revisadas com >=60% de aceitação (enforçado AQUI, no servidor).
// Quem já conhece o produto pode PULAR o gate com `autopilotRiskAck: true`
// (aceite explícito, gravado em `agentProfile.autopilotEarlyAck` + auditLog
// severity high). O gate continua sendo o caminho padrão — o bypass é opt-in
// consciente, nunca o default da UI.
export const updateAgentProfile = mutation({
  args: {
    agentMemberId: v.id("teamMembers"),
    patch: agentProfilePatchValidator,
    autopilotRiskAck: v.optional(v.boolean()),
    /** Novo nome do atendente (até 60 caracteres, uma linha; validado no core). */
    rename: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const agent = await ctx.db.get(args.agentMemberId);
    if (!agent || agent.type !== "ai" || !agent.agentProfile) {
      throw new Error("Agente IA não encontrado");
    }
    const member = await requirePermission(ctx, agent.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx); // sessão anônima legada não liga IA

    return await updateAgentProfileCore(ctx, {
      agent,
      member,
      patch: args.patch,
      autopilotRiskAck: args.autopilotRiskAck,
      via: "settings",
      ...(args.rename !== undefined ? { rename: args.rename } : {}),
    });
  },
});


/**
 * Ops: liga/desliga o guardrail anti-bot (v0.65) sem sessão de usuário — de um
 * atendente (`agentMemberId`) ou de TODOS os atendentes da org. Campos ausentes
 * ficam como estão (merge). `dryRun` é TRUE por padrão:
 * `npx convex run --prod aiSettings:internalSetBotGuard '{"organizationId":"…","enabled":false,"dryRun":false}'`.
 */
export const internalSetBotGuard = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.optional(v.id("teamMembers")),
    enabled: v.optional(v.boolean()),
    tag: v.optional(v.string()),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    let targets: Doc<"teamMembers">[];
    if (args.agentMemberId) {
      const agent = await ctx.db.get(args.agentMemberId);
      if (!agent || agent.organizationId !== args.organizationId) {
        throw new Error("Atendente IA não encontrado nesta organização");
      }
      targets = [agent];
    } else {
      targets = await ctx.db
        .query("teamMembers")
        .withIndex("by_organization_and_type", (q) =>
          q.eq("organizationId", args.organizationId).eq("type", "ai")
        )
        .collect();
    }
    targets = targets.filter((m) => m.type === "ai" && m.agentProfile?.kind === "attendant");
    if (targets.length === 0) throw new Error("Nenhum atendente IA encontrado");

    const patch = { enabled: args.enabled, tag: args.tag };
    const now = Date.now();
    const results: Array<Record<string, unknown>> = [];
    for (const agent of targets) {
      const profile = agent.agentProfile!;
      const before = profile.botGuard;
      const after = mergeBotGuard(before, patch);
      results.push({
        agentMemberId: agent._id,
        name: agent.name,
        before: before ?? null,
        after: after ?? null,
        effective: resolveBotGuardSettings({ botGuard: after }),
      });
      if (args.dryRun !== false) continue;
      await ctx.db.patch(agent._id, { agentProfile: { ...profile, botGuard: after }, updatedAt: now });
      await ctx.db.insert("auditLogs", {
        organizationId: agent.organizationId,
        entityType: "teamMember",
        entityId: agent._id,
        action: "update",
        actorType: "system",
        changes: {
          before: { botGuard: (before ?? null) as unknown as Record<string, unknown> },
          after: { botGuard: (after ?? null) as unknown as Record<string, unknown> },
        },
        metadata: { name: agent.name, agentConfig: true, via: "ops" },
        description: `Ops ${resolveBotGuardSettings({ botGuard: after }).enabled ? "ligou" : "desligou"} o guardrail anti-robô do atendente '${agent.name}'`,
        severity: "medium",
        createdAt: now,
      });
    }
    return { dryRun: args.dryRun !== false, agents: results };
  },
});

/**
 * Ops: define só o MODO dos follow-ups de um atendente (os ajustes finos ficam
 * como estão) e/ou o campo da data do evento. Existe porque `updateAgentProfile`
 * exige sessão de usuário. `dryRun` é TRUE por padrão (passe `"dryRun":false`):
 * `npx convex run --prod aiSettings:internalSetFollowUpMode '{"agentMemberId":"…","eventDateField":"data_evento","dryRun":false}'`.
 */
export const internalSetFollowUpMode = internalMutation({
  args: {
    agentMemberId: v.id("teamMembers"),
    mode: v.optional(v.union(v.literal("off"), v.literal("draft"), v.literal("send"))),
    // v0.64: chave do custom field com a data do evento; "" limpa.
    eventDateField: v.optional(v.string()),
    // Ops em prod: dryRun por padrão (só mostra o que mudaria).
    dryRun: v.optional(v.boolean()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const agent = await ctx.db.get(args.agentMemberId);
    if (!agent || agent.type !== "ai" || agent.agentProfile?.kind !== "attendant") {
      throw new Error("Atendente IA não encontrado");
    }
    const now = Date.now();
    const key = args.eventDateField?.trim();
    if (key && (key.length > 64 || !/^[a-z0-9_]+$/.test(key))) {
      throw new Error("eventDateField inválido: use a chave do campo ([a-z0-9_], até 64)");
    }
    const current = agent.agentProfile.followUps;
    const merged = {
      ...current,
      mode: args.mode ?? current?.mode ?? ("draft" as const),
      ...(args.eventDateField !== undefined ? { eventDateField: key || undefined } : {}),
    };
    const next = { ...agent.agentProfile, followUps: merged };
    if (args.dryRun !== false) {
      return { dryRun: true, before: current ?? null, after: merged };
    }
    await ctx.db.patch(agent._id, { agentProfile: next, updatedAt: now });
    await ctx.db.insert("auditLogs", {
      organizationId: agent.organizationId,
      entityType: "teamMember",
      entityId: agent._id,
      action: "update",
      actorType: "system",
      changes: {
        before: { followUps: agent.agentProfile.followUps as unknown as Record<string, unknown> },
        after: { followUps: next.followUps as unknown as Record<string, unknown> },
      },
      metadata: { name: agent.name, agentConfig: true, via: "ops" },
      description: `Ops definiu os follow-ups do atendente '${agent.name}' (modo '${merged.mode}', campo da data do evento '${merged.eventDateField ?? "-"}')`,
      severity: "medium",
      createdAt: now,
    });
    return { dryRun: false, after: merged };
  },
});

function providerConfigPinned(
  aiConfig: Doc<"organizations">["settings"]["aiConfig"],
  product: "telegramCopilot" | "translation" | string
): string | undefined {
  const products = aiConfig?.providerConfig?.products as Record<string, { model?: string } | undefined> | undefined;
  return products?.[product]?.model;
}

const MODEL_ROLES = ["copilot", "attendant", "classify", "complex"] as const;
type ModelRole = (typeof MODEL_ROLES)[number];

function parseModelRoles(roles: string[] | undefined): ModelRole[] {
  if (roles === undefined) return [...MODEL_ROLES];
  if (roles.length === 0) throw new Error("`roles` vazio: informe ao menos um papel ou omita o argumento");
  const unknown = roles.filter((r) => !(MODEL_ROLES as readonly string[]).includes(r));
  if (unknown.length > 0) throw new Error(`Papel desconhecido: ${unknown.join(", ")} (use ${MODEL_ROLES.join(", ")})`);
  return MODEL_ROLES.filter((r) => roles.includes(r));
}

/** Produto cuja ordem de provedores vale para cada papel (os demais seguem a da org). */
const ROLE_PRODUCT: Partial<Record<ModelRole, AiProduct>> = { copilot: "copilot", attendant: "attendant" };

/**
 * Dos papéis a trocar, os que continuariam com rota PRÓPRIA para um destino que
 * só existe no OpenRouter: BYO de outro provedor não o serve (`byo`), e a ordem
 * `opencode-only` tira o OpenRouter da cadeia (`noRoute`).
 */
function splitByRoute(
  aiConfig: Doc<"organizations">["settings"]["aiConfig"],
  to: string,
  roles: ModelRole[]
): { allowed: ModelRole[]; blocked: "byo" | "noRoute" | null } {
  if (!OPENROUTER_ONLY_MODELS.includes(to)) return { allowed: roles, blocked: null };
  const pc = aiConfig?.providerConfig;
  if (pc?.mode === "byo") {
    return pc.byo?.provider === "openrouter" ? { allowed: roles, blocked: null } : { allowed: [], blocked: "byo" };
  }
  const allowed = roles.filter((role) => effectivePlatformOrder(pc, ROLE_PRODUCT[role]) !== "opencode-only");
  return { allowed, blocked: allowed.length < roles.length ? "noRoute" : null };
}

/**
 * Núcleo da troca de modelo numa org (compartilhado por `internalReplaceOrgModel`
 * e `internalReplaceModelAllOrgs`). `onlyStored`: org SEM modelos gravados usa o
 * padrão do código e não é tocada (a troca em massa não grava ruído).
 * Com `dryRun` não escreve nada. Devolve os papéis trocados.
 */
async function replaceModelInOrg(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  from: string,
  to: string,
  opts: { dryRun: boolean; onlyStored: boolean; roles?: readonly ModelRole[] }
): Promise<string[]> {
  const current = org.settings.aiConfig;
  if (!current) return [];
  const stored = current.providerConfig?.models;
  if (!stored && opts.onlyStored) return [];
  const before = stored ?? { ...DEFAULT_STORED_MODELS };
  const after = { ...before };
  const changed: string[] = [];
  for (const role of opts.roles ?? MODEL_ROLES) {
    if (after[role] === from) {
      after[role] = to;
      changed.push(role);
    }
  }
  if (changed.length === 0 || opts.dryRun) return changed;
  const now = Date.now();
  await ctx.db.patch(org._id, {
    settings: {
      ...org.settings,
      aiConfig: {
        ...current,
        providerConfig: {
          ...current.providerConfig,
          mode: current.providerConfig?.mode ?? ("platform" as const),
          zdr: current.providerConfig?.zdr ?? true,
          models: after,
        },
      },
    },
  });
  await ctx.db.insert("auditLogs", {
    organizationId: org._id,
    entityType: "organization",
    entityId: org._id,
    action: "update",
    actorType: "system",
    changes: { before: { models: before }, after: { models: after } },
    metadata: { via: "ops", aiModels: true },
    description: `Ops trocou o modelo de IA '${from}' por '${to}' (${changed.join(", ")})`,
    severity: "medium",
    createdAt: now,
  });
  return changed;
}

function assertKnownTargetModel(to: string): void {
  if (isRetiredModel(to)) throw new Error(`O modelo "${to}" foi aposentado — escolha outro destino`);
  const known = [...OPENCODE_GO_MODELS, ...OPENROUTER_ONLY_MODELS] as readonly string[];
  if (!known.includes(to)) throw new Error(`Modelo desconhecido: ${to}`);
}

/**
 * Ops: troca um modelo por outro em TODOS os papéis da org que o usam
 * (`setModels` exige sessão de usuário). Só aceita destino conhecido do registry.
 *   npx convex run aiSettings:internalReplaceOrgModel '{"organizationId":"…","from":"deepseek-v4-flash","to":"deepseek-flash-latest"}'
 */
export const internalReplaceOrgModel = internalMutation({
  args: { organizationId: v.id("organizations"), from: v.string(), to: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    assertKnownTargetModel(args.to);
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Org sem IA configurada");
    return await replaceModelInOrg(ctx, org, args.from, args.to, { dryRun: false, onlyStored: false });
  },
});

/**
 * Ops: troca `from` por `to` em TODAS as orgs que o tenham GRAVADO (uma página
 * por chamada; repita com `continueCursor` até `isDone`). `dryRun` default TRUE.
 * Cada org trocada ganha seu `auditLogs`. Devolve só slug + papéis (sem dados
 * pessoais). Org sem modelos gravados usa o padrão do código e não aparece.
 * `roles` restringe os papéis trocados (ausente = todos). Destino só-OpenRouter
 * não é gravado em org BYO de outro provedor (`skippedByo`) nem no papel cuja
 * ordem é `opencode-only` (`skippedNoRoute`); os dois contam ORGS.
 *   npx convex run aiSettings:internalReplaceModelAllOrgs '{"from":"kimi-k2.7-code","to":"deepseek-flash-latest","roles":["copilot"]}'
 */
export const internalReplaceModelAllOrgs = internalMutation({
  args: {
    from: v.string(),
    to: v.string(),
    roles: v.optional(v.array(v.string())),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    affected: v.array(v.object({ slug: v.string(), roles: v.array(v.string()) })),
    skippedByo: v.number(),
    skippedNoRoute: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    assertKnownTargetModel(args.to);
    if (args.from === args.to) throw new Error("`from` e `to` são iguais");
    const wanted = parseModelRoles(args.roles);
    const dryRun = args.dryRun !== false;
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 50), 1), 100);
    const page = await ctx.db
      .query("organizations")
      .paginate({ numItems: pageSize, cursor: args.cursor ?? null });
    const affected: { slug: string; roles: string[] }[] = [];
    let skippedByo = 0;
    let skippedNoRoute = 0;
    for (const org of page.page) {
      const stored = org.settings.aiConfig?.providerConfig?.models;
      const matching = wanted.filter((role) => stored?.[role] === args.from);
      if (matching.length === 0) continue;
      const { allowed, blocked } = splitByRoute(org.settings.aiConfig, args.to, matching);
      if (blocked === "byo") skippedByo += 1;
      if (blocked === "noRoute") skippedNoRoute += 1;
      const roles = await replaceModelInOrg(ctx, org, args.from, args.to, { dryRun, onlyStored: true, roles: allowed });
      if (roles.length > 0) affected.push({ slug: org.slug, roles });
    }
    return {
      dryRun,
      scanned: page.page.length,
      affected,
      skippedByo,
      skippedNoRoute,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

// ── Métricas de aceitação (modo sugestão) + uso/custo ──


export const getAttendantMetrics = query({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.optional(v.id("teamMembers")),
  },
  returns: v.object({
    pending: v.number(),
    sent: v.number(),
    sentEdited: v.number(),
    discarded: v.number(),
    revised: v.number(),
    coached: v.number(),
    proactive: v.number(),
    reviewed: v.number(),
    acceptanceRate: v.number(),
    autopilotUnlocked: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const metrics = await computeAcceptanceMetrics(
      ctx,
      args.organizationId,
      args.agentMemberId
    );
    return {
      ...metrics,
      autopilotUnlocked: metrics.reviewed >= 10 && metrics.acceptanceRate >= 0.6,
    };
  },
});

// Medidor amigável: conversas atendidas no mês + custo + teto em R$ (v0.69).
// Lê UM documento (`aiUsageMonthly`) — antes varria todas as `agentRuns` do mês.
// O mês vem do cliente (`month` "AAAA-MM", UTC) — query sem Date.now(). `monthStart`
// é o argumento legado (início do mês em UTC), aceito por compatibilidade.
const usageByKindValidator = v.record(
  v.string(),
  v.object({ runs: v.number(), costUsdMicros: v.number() })
);

export const getAiUsage = query({
  args: {
    organizationId: v.id("organizations"),
    month: v.optional(v.string()),
    monthStart: v.optional(v.number()),
  },
  returns: v.object({
    month: v.string(),
    conversationsThisMonth: v.number(),
    runsThisMonth: v.number(),
    costUsdEstimate: v.number(),
    costUsdMicros: v.number(),
    estimatedRuns: v.number(),
    promptTokens: v.number(),
    completionTokens: v.number(),
    cachedPromptTokens: v.number(),
    byKind: usageByKindValidator,
    budget: v.union(v.number(), v.null()),
    spendCap: v.object({
      mode: v.union(v.literal("off"), v.literal("warn"), v.literal("block")),
      monthlyBrl: v.union(v.number(), v.null()),
      usdBrlRate: v.number(),
      warnPct: v.number(),
      active: v.boolean(),
      configured: v.boolean(),
    }),
    costBrl: v.number(),
    pct: v.union(v.number(), v.null()),
    level: v.union(v.literal("none"), v.literal("ok"), v.literal("warn"), v.literal("reached")),
    blocked: v.boolean(),
    byo: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const month =
      args.month !== undefined
        ? args.month
        : args.monthStart !== undefined
          ? monthKeyUtc(args.monthStart)
          : null;
    if (!month || !isValidMonthKey(month)) throw new Error("Informe o mês (AAAA-MM)");
    const org = await ctx.db.get(args.organizationId);
    const usage = await getMonthlyUsageDoc(ctx, args.organizationId, month);
    const aiConfig = org?.settings.aiConfig;
    const cap = resolveSpendCap(aiConfig?.spendCap);
    const costUsdMicros = usage?.costUsdMicros ?? 0;
    const evaluation = evaluateSpend(costUsdMicros, cap);
    return {
      month,
      // Congelado (código antigo) + atendimentos por contato do livro (B2).
      conversationsThisMonth: totalAttendances(usage, await getOrgUsageMonthly(ctx, args.organizationId, month)),
      runsThisMonth: usage?.runs ?? 0,
      costUsdEstimate: costUsdMicros / 1_000_000,
      costUsdMicros,
      estimatedRuns: usage?.estimatedRuns ?? 0,
      promptTokens: usage?.promptTokens ?? 0,
      completionTokens: usage?.completionTokens ?? 0,
      cachedPromptTokens: usage?.cachedPromptTokens ?? 0,
      byKind: usage?.byKind ?? {},
      budget: aiConfig?.monthlyConversationBudget ?? null,
      spendCap: {
        mode: cap.mode,
        monthlyBrl: cap.monthlyBrl,
        usdBrlRate: cap.usdBrlRate,
        warnPct: cap.warnPct,
        active: cap.active,
        configured: aiConfig?.spendCap !== undefined,
      },
      costBrl: (costUsdMicros / 1_000_000) * cap.usdBrlRate,
      pct: evaluation.pct,
      level: evaluation.level,
      blocked: evaluation.blocked,
      // Chave própria: a conta do provider é do CLIENTE — conta igual, rotula na UI.
      byo: aiConfig?.providerConfig?.mode === "byo",
    };
  },
});

/**
 * Teto de GASTO mensal em R$ (v0.69). Validação no servidor (`lib/aiSpend.ts`):
 * cotação 1–20 (default 5,5), teto ≥ 0 (0 = sem valor), aviso 50–95% (default
 * 80). `block` só suspende quando há valor definido; `off` desliga avisos e
 * bloqueio. Mudança auditada (`high` quando liga o bloqueio).
 */
export const setSpendCap = mutation({
  args: {
    organizationId: v.id("organizations"),
    mode: v.union(v.literal("off"), v.literal("warn"), v.literal("block")),
    monthlyBrl: v.optional(v.union(v.number(), v.null())),
    usdBrlRate: v.optional(v.union(v.number(), v.null())),
    warnPct: v.optional(v.union(v.number(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Ative a IA primeiro");
    // MERGE com o que existe (padrão `mergeBotGuard`): campo AUSENTE mantém o
    // valor atual, `null` limpa — `{mode:"block"}` sozinho não zera o teto.
    const input = {
      mode: args.mode,
      ...(typeof args.monthlyBrl === "number" ? { monthlyBrl: args.monthlyBrl } : {}),
      ...(typeof args.usdBrlRate === "number" ? { usdBrlRate: args.usdBrlRate } : {}),
      ...(typeof args.warnPct === "number" ? { warnPct: args.warnPct } : {}),
    };
    const invalid = validateSpendCapInput(input);
    if (invalid) throw new Error(invalid);
    const spendCap = mergeSpendCap(org.settings.aiConfig.spendCap, {
      mode: args.mode,
      monthlyBrl: args.monthlyBrl,
      usdBrlRate: args.usdBrlRate,
      warnPct: args.warnPct,
    });
    const before = org.settings.aiConfig.spendCap ?? null;
    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: { ...org.settings.aiConfig, spendCap },
      },
      updatedAt: now,
    });
    // Teto/cotação/limiar mudou no meio do mês: os avisos voltam a valer para a
    // régua NOVA (senão subir o teto e estourá-lo de novo passaria calado).
    const thresholdChanged =
      before?.monthlyBrl !== spendCap.monthlyBrl ||
      before?.usdBrlRate !== spendCap.usdBrlRate ||
      before?.warnPct !== spendCap.warnPct;
    if (thresholdChanged) {
      const usage = await getMonthlyUsageDoc(ctx, args.organizationId, monthKeyUtc(now));
      if (usage && (usage.warnedAt !== undefined || usage.reachedAt !== undefined)) {
        await ctx.db.patch(usage._id, { warnedAt: undefined, reachedAt: undefined, updatedAt: now });
      }
    }
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { spendCap: before },
        after: { spendCap },
      },
      description:
        args.mode === "block"
          ? "Configurou o teto de gastos de IA em modo bloquear"
          : "Atualizou o teto de gastos de IA",
      severity: args.mode === "block" && before?.mode !== "block" ? "high" : "medium",
      createdAt: now,
    });
    return null;
  },
});

export const setMonthlyBudget = mutation({
  args: {
    organizationId: v.id("organizations"),
    budget: v.union(v.number(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Ative a IA primeiro");
    if (args.budget !== null && (args.budget < 1 || args.budget > 1_000_000)) {
      throw new Error("Budget inválido");
    }
    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: {
          ...org.settings.aiConfig,
          monthlyConversationBudget: args.budget ?? undefined,
        },
      },
      updatedAt: Date.now(),
    });
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { monthlyConversationBudget: org.settings.aiConfig.monthlyConversationBudget },
        after: { monthlyConversationBudget: args.budget },
      },
      description: "Atualizou o budget mensal de conversas da IA",
      severity: "medium",
      createdAt: Date.now(),
    });
    return null;
  },
});

// Seletor de modelo com selo de residência/ZDR — expõe o registry ao admin.
export const getModelOptions = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    // Aposentados (RETIRED_MODEL_ALIASES) não são oferecidos, EXCETO o que a org
    // ainda tem gravado (o seletor precisa mostrar o valor atual; sai quando ela trocar).
    const org = await ctx.db.get(args.organizationId);
    const pc = org?.settings.aiConfig?.providerConfig;
    const stored = new Set<string | undefined>([
      ...Object.values(pc?.models ?? {}),
      pc?.products?.telegramCopilot?.model,
      pc?.products?.translation?.model,
    ]);
    const offered = (id: string) => !isRetiredModel(id) || stored.has(id);
    return [
      ...OPENCODE_GO_MODELS.filter(offered).map((id) => ({ id, route: routeInfo("opencode-go", id) })),
      // Só no OpenRouter (a cadeia pula o elo do OpenCode Go para eles).
      ...OPENROUTER_ONLY_MODELS.filter(offered).map((id) => ({ id, route: routeInfo("openrouter", id) })),
    ];
  },
});

export const setModels = mutation({
  args: {
    organizationId: v.id("organizations"),
    models: v.object({
      copilot: v.string(),
      attendant: v.string(),
      classify: v.string(),
      complex: v.optional(v.string()),
    }),
    // Exigido quando alguma rota escolhida não é ZDR (aviso → aceite; v3 §3).
    nonZdrAck: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Ative a IA primeiro");
    const current = org.settings.aiConfig;

    const chosen = [
      args.models.copilot,
      args.models.attendant,
      args.models.classify,
      ...(args.models.complex ? [args.models.complex] : []),
    ];
    // Modelo aposentado não é escolha nova; manter o que já está gravado no
    // MESMO papel é permitido (salvar outro campo não pode falhar por isso).
    // A UI manda `classify = attendant`: vale manter qualquer id aposentado que a
    // org já tem gravado em QUALQUER papel (senão trocar só o copiloto seria barrado).
    const storedModels = current.providerConfig?.models;
    const storedIds = new Set<string | undefined>(Object.values(storedModels ?? {}));
    for (const role of MODEL_ROLES) {
      const next = args.models[role];
      if (next && isRetiredModel(next) && !storedIds.has(next)) {
        throw new Error(`O modelo "${next}" foi aposentado — use "deepseek-flash-latest"`);
      }
    }
    const nonZdrRoutes = chosen.filter((m) => !routeInfo("opencode-go", m).zdrCapable);
    const zdrOn = current.providerConfig?.zdr !== false;
    let nonZdrAck = current.providerConfig?.nonZdrAck;
    if (zdrOn && nonZdrRoutes.length > 0) {
      if (current.providerConfig?.strictZdr) {
        // Modo estrito: recusa no backend (o aviso vira bloqueio de verdade).
        throw new Error(
          `Modo ZDR estrito ativo — as rotas ${nonZdrRoutes.join(", ")} retêm dados e foram recusadas`
        );
      }
      if (args.nonZdrAck !== true) {
        throw new Error(
          `As rotas ${nonZdrRoutes.join(", ")} não são zero-retention — confirme o aceite para continuar`
        );
      }
      nonZdrAck = {
        acceptedAt: Date.now(),
        acceptedBy: member._id,
        route: nonZdrRoutes.join(","),
      };
    }

    const providerConfig = {
      // Espalha o atual: `products` (rota/modelo por produto) e qualquer campo
      // futuro não podem sumir ao trocar só os modelos.
      ...current.providerConfig,
      mode: current.providerConfig?.mode ?? ("platform" as const),
      byo: current.providerConfig?.byo,
      zdr: zdrOn,
      strictZdr: current.providerConfig?.strictZdr,
      platformOrder: current.providerConfig?.platformOrder,
      nonZdrAck,
      models: args.models,
    };
    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: { ...current, providerConfig },
      },
      updatedAt: Date.now(),
    });
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { models: current.providerConfig?.models },
        after: { models: args.models },
      },
      description: "Atualizou os modelos de IA da organização",
      severity: "medium",
      createdAt: Date.now(),
    });
    return null;
  },
});

// ── Modo de provider: platform (default) ou BYO (key própria da org) ──

export const setProviderMode = mutation({
  args: {
    organizationId: v.id("organizations"),
    mode: v.union(v.literal("platform"), v.literal("byo")),
    byo: v.optional(
      v.object({
        provider: v.union(
          v.literal("opencode-go"),
          v.literal("openrouter"),
          v.literal("openai"),
          v.literal("anthropic"),
          v.literal("custom")
        ),
        baseUrl: v.optional(v.string()),
        orgSecretId: v.id("orgSecrets"),
      })
    ),
    // Aviso ZDR → aceite quando o provider BYO não é zero-retention.
    nonZdrAck: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org?.settings.aiConfig) throw new Error("Ative a IA primeiro");
    const current = org.settings.aiConfig;

    let byo: NonNullable<typeof current.providerConfig>["byo"];
    let nonZdrAck = current.providerConfig?.nonZdrAck;
    if (args.mode === "byo") {
      if (!args.byo) throw new Error("Informe provider e chave para o modo BYO");
      const secret = await ctx.db.get(args.byo.orgSecretId);
      if (!secret || secret.organizationId !== args.organizationId) {
        throw new Error("Chave de API não encontrada");
      }
      if (args.byo.provider === "custom" && !args.byo.baseUrl) {
        throw new Error("Base URL é obrigatória para provider custom");
      }
      if (args.byo.provider === "custom" && args.byo.baseUrl) {
        assertOutboundUrl(args.byo.baseUrl, "Base URL do provider custom");
      }
      // ZDR: aviso, não bloqueio — mas sob modo estrito, recusa (v3 §3).
      const modelForCheck =
        current.providerConfig?.models.attendant ?? DEFAULT_MODELS.attendant;
      const route = routeInfo(args.byo.provider, modelForCheck);
      const zdrOn = current.providerConfig?.zdr !== false;
      if (zdrOn && !route.zdrCapable && args.byo.provider !== "opencode-go") {
        if (current.providerConfig?.strictZdr) {
          throw new Error(
            `Modo ZDR estrito ativo — o provider ${args.byo.provider} não garante zero-retention e foi recusado`
          );
        }
        if (args.nonZdrAck !== true) {
          throw new Error(
            `O provider ${args.byo.provider} pode reter dados (${route.retention}, residência ${route.dataResidency}) — confirme o aceite para continuar`
          );
        }
        nonZdrAck = {
          acceptedAt: Date.now(),
          acceptedBy: member._id,
          route: `byo:${args.byo.provider}`,
        };
      }
      byo = {
        provider: args.byo.provider,
        baseUrl: args.byo.baseUrl,
        apiKeyRef: { kind: "orgSecret" as const, id: args.byo.orgSecretId },
      };
    }

    const providerConfig = {
      ...current.providerConfig,
      mode: args.mode,
      byo: args.mode === "byo" ? byo : undefined,
      zdr: current.providerConfig?.zdr ?? true,
      strictZdr: current.providerConfig?.strictZdr,
      platformOrder: current.providerConfig?.platformOrder,
      nonZdrAck,
      models: current.providerConfig?.models ?? { ...DEFAULT_STORED_MODELS },
    };
    await ctx.db.patch(args.organizationId, {
      settings: { ...org.settings, aiConfig: { ...current, providerConfig } },
      updatedAt: Date.now(),
    });
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { providerMode: current.providerConfig?.mode ?? "platform" },
        after: { providerMode: args.mode },
      },
      metadata: args.mode === "byo" ? { byoProvider: args.byo!.provider } : {},
      description:
        args.mode === "byo"
          ? `Trocou o provider de IA para BYO (${args.byo!.provider})`
          : "Voltou o provider de IA para o padrão da plataforma",
      severity: "high",
      createdAt: Date.now(),
    });
    return null;
  },
});

// ── Roteamento da cadeia da plataforma (primário/fallback) ──
// Só afeta mode "platform" — em BYO a org usa uma rota única com a própria key.
export const setPlatformOrder = mutation({
  args: {
    organizationId: v.id("organizations"),
    platformOrder: v.union(
      v.literal("auto"),
      v.literal("openrouter-first"),
      v.literal("opencode-only"),
      v.literal("openrouter-only")
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const current = org.settings.aiConfig;
    if (!current) throw new Error("Ative a IA primeiro");

    const providerConfig = current.providerConfig ?? {
      mode: "platform" as const,
      zdr: true,
      models: { ...DEFAULT_STORED_MODELS },
    };

    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: {
          ...current,
          providerConfig: { ...providerConfig, platformOrder: args.platformOrder },
        },
      },
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { platformOrder: current.providerConfig?.platformOrder ?? "auto" },
        after: { platformOrder: args.platformOrder },
      },
      description: "Atualizou o roteamento de provider da IA",
      severity: "medium",
      createdAt: now,
    });
    return null;
  },
});

/**
 * Roteamento (e, na visão, o modelo) POR PRODUTO de IA. Cada produto herda o
 * padrão da org quando `order` vem como "inherit"; para a visão, `model` vazio
 * significa "Automático" — a cadeia inteira com fallover.
 *
 * A chave própria (BYO) NÃO entra aqui: é decisão da organização inteira
 * (`setProviderMode`), porque BYO não tem fallback e um produto sozinho numa
 * rota caída é uma falha silenciosa.
 */
export const setProductRouting = mutation({
  args: {
    organizationId: v.id("organizations"),
    product: v.union(
      v.literal("copilot"),
      v.literal("attendant"),
      v.literal("vision"),
      // Publicações programadas em grupo (F3) e agente de grupo (F4) escolhem a
      // própria rota; só a visão escolhe o próprio MODELO por aqui.
      v.literal("groupPosts"),
      v.literal("groupAgent"),
      // Copiloto no Telegram (D16): rota E modelo (lista de modelos de texto).
      v.literal("telegramCopilot"),
      // Tradução automática (F1): rota E modelo (lista de modelos de texto).
      v.literal("translation")
    ),
    // "inherit" limpa o override e volta a seguir o padrão da org.
    order: v.optional(
      v.union(
        v.literal("inherit"),
        v.literal("auto"),
        v.literal("openrouter-first"),
        v.literal("opencode-only"),
        v.literal("openrouter-only")
      )
    ),
    // Só para "vision". String vazia = Automático (limpa a escolha).
    model: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const current = org.settings.aiConfig;
    if (!current) throw new Error("Ative a IA primeiro");

    if (
      args.model !== undefined &&
      args.product !== "vision" &&
      args.product !== "telegramCopilot" &&
      args.product !== "translation"
    ) {
      throw new Error("Só a leitura de imagens, o Copiloto no Telegram e a tradução escolhem o modelo por aqui");
    }
    // Fail-closed: um id fora da allowlist medida entraria como uma cadeia vazia
    // e a org descobriria só quando a primeira imagem não fosse lida. Recusar
    // aqui é o único ponto em que dá para avisar a tempo.
    const pinned = args.model?.trim();
    if (pinned && args.product === "vision") {
      const known = visionModelOptions().some((o) => o.id === pinned);
      if (!known) throw new Error(`"${pinned}" não é um modelo de visão validado`);
    }
    if (pinned && (args.product === "telegramCopilot" || args.product === "translation")) {
      const known = ([...OPENCODE_GO_MODELS, ...OPENROUTER_ONLY_MODELS] as readonly string[]).includes(pinned);
      if (!known) throw new Error(`"${pinned}" não é um modelo de texto conhecido`);
      if (isRetiredModel(pinned) && providerConfigPinned(current, args.product) !== pinned) {
        throw new Error(`O modelo "${pinned}" foi aposentado — use "deepseek-flash-latest"`);
      }
    }

    const providerConfig = current.providerConfig ?? {
      mode: "platform" as const,
      zdr: true,
      models: { ...DEFAULT_STORED_MODELS },
    };
    const before = providerConfig.products?.[args.product] ?? {};
    const next: { order?: "auto" | "openrouter-first" | "opencode-only" | "openrouter-only"; model?: string } = {
      ...before,
    };
    if (args.order !== undefined) {
      if (args.order === "inherit") delete next.order;
      else next.order = args.order;
    }
    if (args.model !== undefined) {
      if (pinned) next.model = pinned;
      else delete next.model;
    }

    const products = { ...(providerConfig.products ?? {}), [args.product]: next };
    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: {
        ...org.settings,
        aiConfig: { ...current, providerConfig: { ...providerConfig, products } },
      },
      updatedAt: now,
    });

    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: {
        before: { product: args.product, order: before.order ?? "inherit", model: before.model ?? "auto" },
        after: { product: args.product, order: next.order ?? "inherit", model: next.model ?? "auto" },
      },
      description: `Atualizou provider/modelo do produto de IA "${args.product}"`,
      severity: "medium",
      createdAt: now,
    });
    return null;
  },
});

/**
 * Modelos de visão que a org pode fixar, com as rotas onde cada um existe e os
 * números MEDIDOS (latência, tokens de imagem, acurácia). A lista é curta de
 * propósito: dois modelos do catálogo aceitam a imagem, ignoram em silêncio e
 * devolvem tudo nulo, e não há erro para detectar isso em runtime.
 */
export const getVisionModelOptions = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    return visionModelOptions().map((o) => ({
      ...o,
      route: routeInfo(o.providers[0], o.id),
      zdrOnAllRoutes: o.providers.every((p) => supportsVision(o.id, p)),
    }));
  },
});

// Internal: providerConfig cru para actions (diagnóstico de conexão).
export const internalGetProviderConfig = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    return org?.settings.aiConfig?.providerConfig ?? null;
  },
});

// ── Agenda externa do atendente (v0.64) ──
// O endpoint da org (fonte de verdade de datas/valores/vagas) + a chave dele,
// cifrada em `orgSecrets` (purpose "external-agenda-api-key"). A cifra exige
// action (Web Crypto + env), então a escrita é action → internalMutation, no
// mesmo desenho de `orgSecrets.createOrgSecret`.

const externalAgendaApplyResult = v.object({
  dryRun: v.boolean(),
  agentName: v.string(),
  enabled: v.boolean(),
  url: v.string(), // sem query string — pode carregar segredo
  headerName: v.string(),
  keyAction: v.union(v.literal("kept"), v.literal("replaced"), v.literal("none")),
});

/** URL para exibir/auditar: origem + caminho, sem query string nem fragmento. */
function redactAgendaUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "(url inválida)";
  }
}

function validateExternalAgendaInput(args: { url: string; headerName?: string; apiKey?: string | null }): {
  url: string;
  headerName: string | undefined;
  apiKey: string | null;
} {
  const url = args.url.trim();
  const urlProblem = agendaUrlProblem(url);
  if (urlProblem) throw new Error(urlProblem);
  const headerName = args.headerName?.trim() || undefined;
  if (headerName && !isValidHeaderName(headerName)) {
    throw new Error("Nome de header inválido (use letras, números e hífen, ex.: X-API-Key)");
  }
  const apiKey = typeof args.apiKey === "string" ? args.apiKey.trim() : null;
  if (apiKey !== null && apiKey.length > 0 && apiKey.length < 8) {
    throw new Error("Chave de API muito curta");
  }
  return { url, headerName, apiKey: apiKey && apiKey.length > 0 ? apiKey : null };
}

/** Configura a agenda externa de um atendente (Configurações → IA). */
export const setExternalAgenda = action({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.id("teamMembers"),
    enabled: v.boolean(),
    url: v.string(),
    headerName: v.optional(v.string()),
    // string = troca a chave; null/ausente = mantém a atual.
    apiKey: v.optional(v.union(v.string(), v.null())),
  },
  returns: externalAgendaApplyResult,
  handler: async (ctx, args): Promise<{
    dryRun: boolean;
    agentName: string;
    enabled: boolean;
    url: string;
    headerName: string;
    keyAction: "kept" | "replaced" | "none";
  }> => {
    // Guard ANTES de cifrar qualquer coisa.
    await ctx.runQuery(internal.channelConfigs.internalRequireSettingsManage, {
      organizationId: args.organizationId,
    });
    const input = validateExternalAgendaInput(args);
    const encryptedKey = input.apiKey ? await encryptSecret(input.apiKey) : undefined;
    return await ctx.runMutation(internal.aiSettings.internalApplyExternalAgenda, {
      organizationId: args.organizationId,
      agentMemberId: args.agentMemberId,
      enabled: args.enabled,
      url: input.url,
      headerName: input.headerName,
      ...(encryptedKey && input.apiKey
        ? { encryptedKey, last4: secretLast4(input.apiKey) }
        : {}),
      actor: "user",
      dryRun: false,
    });
  },
});

/**
 * Ops (sem sessão de usuário), dryRun por padrão:
 *   npx convex run --prod aiSettings:internalSetExternalAgenda '{"organizationId":"…","agentMemberId":"…","enabled":true,"url":"https://…","apiKey":"…","dryRun":false}'
 */
export const internalSetExternalAgenda = internalAction({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.id("teamMembers"),
    enabled: v.boolean(),
    url: v.string(),
    headerName: v.optional(v.string()),
    apiKey: v.optional(v.union(v.string(), v.null())),
    dryRun: v.optional(v.boolean()),
  },
  returns: externalAgendaApplyResult,
  handler: async (ctx, args): Promise<{
    dryRun: boolean;
    agentName: string;
    enabled: boolean;
    url: string;
    headerName: string;
    keyAction: "kept" | "replaced" | "none";
  }> => {
    const dryRun = args.dryRun !== false;
    const input = validateExternalAgendaInput(args);
    const encryptedKey = input.apiKey && !dryRun ? await encryptSecret(input.apiKey) : undefined;
    return await ctx.runMutation(internal.aiSettings.internalApplyExternalAgenda, {
      organizationId: args.organizationId,
      agentMemberId: args.agentMemberId,
      enabled: args.enabled,
      url: input.url,
      headerName: input.headerName,
      ...(encryptedKey && input.apiKey ? { encryptedKey, last4: secretLast4(input.apiKey) } : {}),
      ...(dryRun && input.apiKey ? { wouldReplaceKey: true } : {}),
      actor: "ops",
      dryRun,
    });
  },
});

export const internalApplyExternalAgenda = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    agentMemberId: v.id("teamMembers"),
    enabled: v.boolean(),
    url: v.string(),
    headerName: v.optional(v.string()),
    encryptedKey: v.optional(v.string()),
    last4: v.optional(v.string()),
    wouldReplaceKey: v.optional(v.boolean()),
    actor: v.union(v.literal("user"), v.literal("ops")),
    dryRun: v.boolean(),
  },
  returns: externalAgendaApplyResult,
  handler: async (ctx, args) => {
    const member =
      args.actor === "user"
        ? await requirePermission(ctx, args.organizationId, "settings", "manage")
        : null;
    const agent = await ctx.db.get(args.agentMemberId);
    if (
      !agent ||
      agent.organizationId !== args.organizationId ||
      agent.type !== "ai" ||
      agent.agentProfile?.kind !== "attendant"
    ) {
      throw new Error("Atendente IA não encontrado nesta organização");
    }
    const previous = agent.agentProfile.externalAgenda;
    const replacing = args.encryptedKey !== undefined || args.wouldReplaceKey === true;
    const keyAction: "kept" | "replaced" | "none" = replacing
      ? "replaced"
      : previous?.apiKeyRef
        ? "kept"
        : "none";
    const summary = {
      dryRun: args.dryRun,
      agentName: agent.name,
      enabled: args.enabled,
      url: redactAgendaUrl(args.url),
      headerName: args.headerName ?? DEFAULT_AGENDA_HEADER,
      keyAction,
    };
    if (args.dryRun) return summary;

    const now = Date.now();
    let apiKeyRef = previous?.apiKeyRef;
    if (args.encryptedKey !== undefined) {
      const secretId = await ctx.db.insert("orgSecrets", {
        organizationId: args.organizationId,
        name: "Agenda externa",
        purpose: "external-agenda-api-key",
        encryptedValue: args.encryptedKey,
        last4: args.last4 ?? "",
        createdBy: member?._id ?? agent._id,
        createdAt: now,
        updatedAt: now,
      });
      // A chave anterior sai junto — só se for MESMO da agenda desta org.
      if (previous?.apiKeyRef) {
        const old = await ctx.db.get(previous.apiKeyRef.id);
        if (
          old &&
          old.organizationId === args.organizationId &&
          old.purpose === "external-agenda-api-key"
        ) {
          await ctx.db.delete(old._id);
        }
      }
      apiKeyRef = { kind: "orgSecret" as const, id: secretId };
    }

    const next = {
      enabled: args.enabled,
      url: args.url,
      ...(args.headerName ? { headerName: args.headerName } : {}),
      ...(apiKeyRef ? { apiKeyRef } : {}),
    };
    await ctx.db.patch(agent._id, {
      agentProfile: { ...agent.agentProfile, externalAgenda: next },
      updatedAt: now,
    });

    // Auditoria SEM a chave e sem query string da URL.
    const auditView = (cfg: typeof previous) =>
      cfg
        ? {
            enabled: cfg.enabled,
            url: redactAgendaUrl(cfg.url),
            headerName: cfg.headerName ?? DEFAULT_AGENDA_HEADER,
            hasKey: cfg.apiKeyRef !== undefined,
          }
        : null;
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "teamMember",
      entityId: agent._id,
      action: "update",
      ...(member ? { actorId: member._id } : {}),
      actorType: member ? "human" : "system",
      changes: {
        before: { externalAgenda: auditView(previous) },
        after: { externalAgenda: auditView(next) },
      },
      metadata: {
        name: agent.name,
        agentConfig: true,
        externalAgenda: true,
        keyAction,
        ...(member ? {} : { via: "ops" }),
      },
      description: `${args.enabled ? "Ligou" : "Desligou"} a agenda externa do atendente '${agent.name}'${
        keyAction === "replaced" ? " (chave de API trocada)" : ""
      }`,
      severity: "medium",
      createdAt: now,
    });
    return summary;
  },
});

/** Estado da agenda externa para o editor do atendente — NUNCA a chave. */
export const getExternalAgendaConfig = query({
  args: { agentMemberId: v.id("teamMembers") },
  returns: v.union(
    v.null(),
    v.object({
      enabled: v.boolean(),
      url: v.string(),
      headerName: v.string(),
      hasKey: v.boolean(),
      keyLast4: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    const agent = await ctx.db.get(args.agentMemberId);
    if (!agent || agent.type !== "ai") return null;
    await requirePermission(ctx, agent.organizationId, "settings", "view");
    const config = agent.agentProfile?.externalAgenda;
    if (!config) return null;
    let keyLast4: string | null = null;
    if (config.apiKeyRef) {
      const secret = await ctx.db.get(config.apiKeyRef.id);
      if (secret && secret.organizationId === agent.organizationId) keyLast4 = secret.last4;
    }
    return {
      enabled: config.enabled,
      url: config.url,
      headerName: config.headerName ?? DEFAULT_AGENDA_HEADER,
      hasKey: keyLast4 !== null,
      keyLast4,
    };
  },
});
