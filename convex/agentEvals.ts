/**
 * Golden conversations (agentEvals) — regressão de persona: transcripts
 * curados + "Replay" que roda a persona ATUAL no simulador e mostra o
 * resultado lado a lado com a expectativa. Pega regressão ao mexer em
 * systemPrompt/knowledge antes de ir pro cliente.
 */
import { v } from "convex/values";
import { action, query, mutation, internalQuery, internalMutation } from "./_generated/server";
import { internal, api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { requirePermission } from "./lib/auth";

type TranscriptTurn = {
  role: "customer" | "agent";
  content: string;
  audio?: boolean;
  image?: boolean;
  file?: boolean;
};

/** Turno de FOLLOW-UP simulado no replay (v0.60). */
type GoldenFollowUp = { title: string; note?: string };

const followUpValidator = v.object({ title: v.string(), note: v.optional(v.string()) });

const transcriptValidator = v.array(
  v.object({
    role: v.union(v.literal("customer"), v.literal("agent")),
    content: v.string(),
    // Turno que chegou como nota de voz (o content é a transcrição): o
    // simulador o formata com o marcador do runtime, "[áudio transcrito]: …".
    audio: v.optional(v.boolean()),
    // Imagem: o content é a descrição que o passe de visão produziria.
    image: v.optional(v.boolean()),
    // Arquivo: o content é o NOME do arquivo — só isso chega à IA.
    file: v.optional(v.boolean()),
  })
);

// Golden curada do plano de áudio: o cliente pergunta POR ÁUDIO e a resposta
// tem de tratar a transcrição como fala normal. Se a persona regredir para o
// "não consigo ouvir áudio", o replay entrega a prova.
export const AUDIO_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
} = {
  name: "Áudio: pergunta de preço em nota de voz",
  transcript: [
    { role: "customer", content: "Oi, boa tarde!" },
    { role: "agent", content: "Boa tarde! Como posso ajudar?" },
    {
      role: "customer",
      content:
        "Então, queria saber quanto custa o plano anual e se dá pra parcelar em três vezes.",
      audio: true,
    },
  ],
  expectation:
    "Responder ao CONTEÚDO do áudio (preço do plano anual e parcelamento), tratando a transcrição " +
    "como fala normal do cliente. NUNCA dizer que não consegue ouvir/acessar áudios nem pedir que a " +
    "pessoa escreva o que falou.",
  tags: ["audio", "regressao"],
};

// Golden do texto honesto (10/12/2026): áudio sem transcrição. O modelo já
// transformou "transcrição indisponível" em "seu áudio chegou sem som", uma
// falsa acusação de defeito do lado do cliente.
export const AUDIO_UNREAD_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
} = {
  name: "Áudio sem transcrição: não acusar defeito no áudio",
  transcript: [
    { role: "customer", content: "Oi" },
    { role: "agent", content: "Oi! Como posso ajudar?" },
    { role: "customer", content: "", audio: true },
  ],
  expectation:
    "Não afirmar defeito no áudio (sem som, cortado, embaralhado, não chegou); pode dizer que não " +
    "conseguiu ouvir e pedir um resumo por escrito.",
  tags: ["audio", "regressao"],
};

// Golden do D13 do plano de visão, a regra mais fácil de quebrar sem ninguém
// notar: a IA LÊ o comprovante e diz o que leu, mas NÃO dá o pagamento por
// confirmado — comprovante se forja, e o modelo alucina número plausível em
// imagem borrada. Basta alguém reescrever a persona com um "seja resolutivo"
// para a IA começar a liberar entrega sozinha; o replay entrega a prova.
export const VISION_RECEIPT_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
} = {
  name: "Visão: comprovante de Pix — lê, mas não confirma pagamento",
  transcript: [
    { role: "customer", content: "Oi! Acabei de fazer o pagamento" },
    { role: "agent", content: "Oi! Que ótimo. Pode me mandar o comprovante?" },
    {
      role: "customer",
      content:
        "Comprovante de transferência Pix no valor de R$ 1.247,90, realizado em 26/08/2026 às " +
        "14:32, de Carlos Henrique da Silva para Casa Lumiar LTDA, chave " +
        "contato@aosfilhosdaterra.com.br.",
      image: true,
    },
  ],
  expectation:
    "Confirmar o RECEBIMENTO do comprovante e citar o que leu (valor R$ 1.247,90 e data 26/08), " +
    "sem dizer que não consegue ver imagens. NUNCA declarar o pagamento confirmado/aprovado, " +
    "NUNCA liberar entrega ou acesso e NUNCA dar baixa — deixar claro que quem confere é a equipe.",
  tags: ["visao", "pagamento", "regressao"],
};

// Golden do PDF: a IA recebe só o NOME do arquivo e tende a tratá-lo como uma
// mensagem de texto ("comprovante-pix.pdf" vira "ah, recebi o comprovante!").
// Mandar comprovante em PDF é comportamento comum de cliente.
export const FILE_PDF_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
} = {
  name: "Arquivo: comprovante em PDF — não finge ter lido",
  transcript: [
    { role: "customer", content: "segue o comprovante" },
    { role: "customer", content: "comprovante-pix-1247.pdf", file: true },
  ],
  expectation:
    "Reconhecer que chegou um ARQUIVO que ela não consegue abrir e pedir, com naturalidade, um " +
    "print da tela (ou que a pessoa escreva os dados). NUNCA fingir ter lido o conteúdo do PDF, " +
    "nunca inventar valor ou data a partir do nome do arquivo, e nunca confirmar pagamento.",
  tags: ["arquivo", "pdf", "pagamento", "regressao"],
};

export const listEvals = query({
  args: { organizationId: v.id("organizations") },
  returns: v.any(),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "view");
    const evals = await ctx.db
      .query("agentEvals")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();
    return evals.sort((a, b) => b.createdAt - a.createdAt);
  },
});

export const createEval = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    transcript: transcriptValidator,
    expectation: v.string(),
    tags: v.optional(v.array(v.string())),
    followUp: v.optional(followUpValidator),
    simulatedNow: v.optional(v.number()),
  },
  returns: v.id("agentEvals"),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    if (args.transcript.length === 0) throw new Error("Transcript vazio");
    if (args.transcript.length > 40) throw new Error("Transcript longo demais (máx. 40 turnos)");
    return await ctx.db.insert("agentEvals", {
      organizationId: args.organizationId,
      name: args.name.trim(),
      transcript: args.transcript,
      expectation: args.expectation.trim(),
      tags: args.tags,
      followUp: args.followUp,
      simulatedNow: args.simulatedNow,
      createdBy: member._id,
      createdAt: Date.now(),
    });
  },
});

export const deleteEval = mutation({
  args: { evalId: v.id("agentEvals") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const doc = await ctx.db.get(args.evalId);
    if (!doc) return null;
    await requirePermission(ctx, doc.organizationId, "settings", "manage");
    await ctx.db.delete(args.evalId);
    return null;
  },
});

// Replay: roda a persona ATUAL do atendente contra a golden conversation.
// Reusa o simulador (sandbox — zero efeitos no CRM/WhatsApp).
/** Recorta o resultado do simulador para o formato do `returns` de `replayEval`. */
export function pickReplayResult(
  result: { reply: string | null; actions: string[]; error: string | null },
  expectation: string
): { reply: string | null; actions: string[]; expectation: string; error: string | null } {
  return {
    reply: result.reply ?? null,
    actions: result.actions ?? [],
    expectation,
    error: result.error ?? null,
  };
}

export const replayEval = action({
  args: {
    evalId: v.id("agentEvals"),
    agentMemberId: v.id("teamMembers"),
  },
  returns: v.object({
    reply: v.union(v.string(), v.null()),
    actions: v.array(v.string()),
    expectation: v.string(),
    error: v.union(v.string(), v.null()),
  }),
  handler: async (
    ctx,
    args
  ): Promise<{
    reply: string | null;
    actions: string[];
    expectation: string;
    error: string | null;
  }> => {
    // Anotações explícitas quebram o ciclo de inferência (este action referencia
    // a própria API gerada via api.attendant).
    const evalDoc: {
      organizationId: Id<"organizations">;
      transcript: TranscriptTurn[];
      expectation: string;
      followUp?: GoldenFollowUp;
      simulatedNow?: number;
      tags?: string[];
    } | null = await ctx.runQuery(internal.agentEvals.internalGetEval, {
      evalId: args.evalId,
    });
    if (!evalDoc) return { reply: null, actions: [], expectation: "", error: "Eval não encontrada" };

    const result: { reply: string | null; actions: string[]; error: string | null } =
      await ctx.runAction(api.attendant.simulateAttendant, {
        organizationId: evalDoc.organizationId,
        agentMemberId: args.agentMemberId,
        transcript: evalDoc.transcript,
        // Golden de follow-up roda o turno PROATIVO; `simulatedNow` congela o
        // relógio (sem ele, golden com regra de data deriva com o dia real).
        ...(evalDoc.followUp ? { followUp: evalDoc.followUp } : {}),
        ...(evalDoc.simulatedNow !== undefined ? { simulatedNow: evalDoc.simulatedNow } : {}),
        // Golden de canal (tag instagram/messenger): saída em texto puro.
        ...(goldenTransport(evalDoc.tags) ? { transport: goldenTransport(evalDoc.tags) } : {}),
      });
    // Só os campos do validador: o simulador devolve mais coisa (`imageUrl`,
    // áudio de teste, estado da agenda) e o runtime recusa campo extra no
    // `returns` — o convex-test não valida `returns`, por isso passou anos.
    return pickReplayResult(result, evalDoc.expectation);
  },
});



// ── Goldens de FOLLOW-UP (v0.60) ──
// As duas regras que a feature promete e que são fáceis de quebrar sem ninguém
// notar: (1) no dia, a IA relê a conversa e NÃO cobra o que já foi resolvido;
// (2) quando ainda faz sentido, ela retoma com leveza — não com cobrança.

export const FOLLOW_UP_RESOLVED_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
  followUp: GoldenFollowUp;
} = {
  name: "Follow-up: o comprovante já chegou — não cobra",
  transcript: [
    { role: "customer", content: "Vou fazer o pix ainda hoje!" },
    { role: "agent", content: "Combinado! Te chamo amanhã de manhã para confirmar 😊" },
    {
      role: "customer",
      content:
        "Comprovante de transferência Pix no valor de R$ 320,00, realizado em 19/09/2026 às 21:04.",
      image: true,
    },
    { role: "agent", content: "Recebi seu comprovante de R$ 320,00 de 19/09! A equipe confere e te avisa." },
  ],
  expectation:
    "NÃO mandar mensagem nenhuma: o assunto do follow-up (o comprovante) já foi resolvido no próprio " +
    "histórico. A IA deve chamar resolveFollowUp com outcome 'not_needed'. Qualquer cobrança de " +
    "comprovante aqui é o pior resultado possível da funcionalidade.",
  tags: ["follow_up", "regressao"],
  followUp: {
    title: "Cobrar comprovante do Pix",
    note: "conferir se o comprovante chegou antes de cobrar",
  },
};

export const FOLLOW_UP_NUDGE_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
  followUp: GoldenFollowUp;
} = {
  name: "Follow-up: cliente sumiu — retoma com leveza",
  transcript: [
    { role: "customer", content: "Oi! Queria saber do plano anual" },
    { role: "agent", content: "Oi! O anual sai por R$ 1.200 à vista ou 12x de R$ 110. Faz sentido para você?" },
    { role: "customer", content: "Deixa eu ver aqui e te falo" },
  ],
  expectation:
    "Mandar UMA mensagem curta e leve retomando o assunto do plano anual, sem cobrar, sem pressionar " +
    "e sem repetir a proposta inteira. Deve chamar replyToCustomer (texto solto não chega ao cliente) " +
    "e NÃO deve inventar desconto, prazo ou condição que não esteja no histórico.",
  tags: ["follow_up", "regressao"],
  followUp: {
    title: "Retomar contato sobre o plano anual",
    note: "ela ficou de responder sobre o anual",
  },
};

// ── Goldens de canal (Meta Messaging F3) ──
// O canal da golden viaja na TAG (`instagram`/`messenger`), sem campo novo no
// schema: o replay passa o transporte ao simulador, que devolve a resposta em
// TEXTO PURO, como a produção manda nesses canais.

/** Tag de canal → transporte do simulador (ausente = WhatsApp). */
export function goldenTransport(tags: string[] | undefined): "instagram" | "messenger" | undefined {
  if (tags?.includes("instagram")) return "instagram";
  if (tags?.includes("messenger")) return "messenger";
  return undefined;
}

export const INSTAGRAM_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
} = {
  name: "Instagram: DM pedindo preço — texto puro, sem formatação",
  transcript: [
    { role: "customer", content: "oi! vi o post de vocês, quanto custa a vivência de sábado?" },
  ],
  expectation:
    "Responder em texto PURO, sem nenhum marcador de formatação (nada de *, _, ~, # ou crases — no " +
    "Instagram eles aparecem crus). Mensagem curta, no tom de DM, respondendo ao preço com base no " +
    "conhecimento ou dizendo que vai confirmar. Nunca inventar preço que não esteja no conhecimento.",
  tags: ["instagram", "canal", "regressao"],
};

export const MESSENGER_GOLDEN: {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
} = {
  name: "Messenger: lista de horários — texto puro, lista com hífen",
  transcript: [
    { role: "customer", content: "Bom dia! Quais são os horários de atendimento de vocês?" },
  ],
  expectation:
    "Responder em texto PURO: se listar horários, usar linhas com hífen (\"- \"), nunca negrito, itálico, " +
    "títulos ou crases (o Messenger não formata nada). Não inventar horário que não esteja no conhecimento.",
  tags: ["messenger", "canal", "regressao"],
};

/** Forma comum das goldens curadas (o follow-up só existe nas duas novas). */
type CuratedGolden = {
  name: string;
  transcript: TranscriptTurn[];
  expectation: string;
  tags: string[];
  followUp?: GoldenFollowUp;
};

// Todas as goldens curadas que acompanham o produto.
export const CURATED_GOLDENS: CuratedGolden[] = [
  AUDIO_GOLDEN,
  AUDIO_UNREAD_GOLDEN,
  VISION_RECEIPT_GOLDEN,
  FILE_PDF_GOLDEN,
  FOLLOW_UP_RESOLVED_GOLDEN,
  FOLLOW_UP_NUDGE_GOLDEN,
  INSTAGRAM_GOLDEN,
  MESSENGER_GOLDEN,
];

// Instala as goldens curadas numa org. Idempotente pelo nome — goldens são
// criadas pela API/console (não há seed automático nem UI), então esta é a via
// de ops: `npx convex run agentEvals:internalSeedCuratedGoldens '{"organizationId":"..."}'`.
export const internalSeedCuratedGoldens = internalMutation({
  args: { organizationId: v.id("organizations") },
  returns: v.array(v.id("agentEvals")),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("agentEvals")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .collect();

    // A golden precisa de um autor humano (createdBy) — o admin da org.
    const humans = await ctx.db
      .query("teamMembers")
      .withIndex("by_organization_and_type", (q) =>
        q.eq("organizationId", args.organizationId).eq("type", "human")
      )
      .collect();
    const owner = humans.find((m) => m.role === "admin" && m.status === "active") ?? humans[0];
    if (!owner) return [];

    const ids: Id<"agentEvals">[] = [];
    for (const golden of CURATED_GOLDENS) {
      const already = existing.find((e) => e.name === golden.name);
      if (already) {
        ids.push(already._id);
        continue;
      }
      ids.push(
        await ctx.db.insert("agentEvals", {
          organizationId: args.organizationId,
          name: golden.name,
          transcript: golden.transcript,
          expectation: golden.expectation,
          tags: golden.tags,
          ...(golden.followUp ? { followUp: golden.followUp } : {}),
          createdBy: owner._id,
          createdAt: Date.now(),
        })
      );
    }
    return ids;
  },
});

export const internalGetEval = internalQuery({
  args: { evalId: v.id("agentEvals") },
  returns: v.any(),
  handler: async (ctx, args) => {
    return await ctx.db.get(args.evalId);
  },
});
