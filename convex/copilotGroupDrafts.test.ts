/// <reference types="vite/client" />
/**
 * Publicação em grupo pelo Copiloto (`lib/groupCopilotTools.ts`): conferência de datas no rascunho (uma devolução por
 * turno), avisos no cartão de ativação e cabeçalho curto quando os grupos são muitos.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { wrapUntrustedJson } from "./lib/promptEnvelope";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
/** 28/12/2026, segunda, 12:00 em São Paulo. */
const NOW = Date.UTC(2026, 11, 28, 15);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Out = any;

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

async function seed(groupCount = 1) {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Estúdio Aurora", slug: "estudio-aurora", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...base,
    });
    const userId = await ctx.db.insert("users", { email: "marta@example.com" });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Marta", role: "admin", type: "human", status: "active", ...base,
    });
    const channelConfigId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Recepção", bridgeGroupsEnabled: true, status: "active", ...base,
    });
    const groups: Id<"groupChats">[] = [];
    for (let n = 1; n <= groupCount; n++) {
      const jid = `${n}@g.us`;
      const groupChatId = await ctx.db.insert("groupChats", {
        organizationId, channelConfigId, jid, subject: `Turma ${n}`, monitored: true,
        participantsCount: 10 + n, participantsMigratedAt: now, ...base,
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, kind: "group", externalChatId: jid, groupChatId, channel: "whatsapp", channelConfigId,
        status: "active", messageCount: 0, ...base,
      });
      await ctx.db.patch(groupChatId, { conversationId });
      groups.push(groupChatId);
    }
    return { organizationId, memberId, groups };
  });
  const threadId: Id<"copilotThreads"> = await t.mutation(internal.copilot.internalGetOrCreateThread, {
    organizationId: s.organizationId, memberId: s.memberId,
  });
  return { ...s, threadId };
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** Executa a ferramenta como o loop: grava o resultado na thread antes da seguinte. */
async function run(s: Seed, name: string, args: Record<string, unknown>): Promise<Out> {
  const result: Out = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name, argsJson: JSON.stringify(args), organizationId: s.organizationId, memberId: s.memberId,
    threadId: s.threadId, turnStartedAt: NOW,
  });
  await t.run((ctx) =>
    ctx.db.insert("copilotMessages", {
      organizationId: s.organizationId, threadId: s.threadId, role: "tool", content: wrapUntrustedJson(`resultado de ${name}`, result), createdAt: Date.now(),
    })
  );
  return result;
}
const draft = (s: Seed, messages: string[]) => run(s, "createGroupPostDraft", { name: "Avisos", groupChatIds: s.groups, times: ["12:00"], messages });
const posts = () => t.run((ctx) => ctx.db.query("groupPosts").collect());
async function activationPreview(s: Seed, groupPostId: string): Promise<{ result: Out; preview: string }> {
  const result = await run(s, "activateGroupPost", { groupPostId });
  const preview = await t.run(async (ctx) => (await ctx.db.query("pendingActions").collect())[0].preview);
  return { result, preview };
}

describe("rascunho de publicação em grupo confere as datas", () => {
  test("data sem ano: devolve uma vez sem gravar; na segunda grava e avisa", async () => {
    const s = await seed();
    const first = await draft(s, ["Recesso: fechado dia 31/12"]);
    expect(first.status).toBe("revisar_datas");
    expect(first.next).toContain('"31/12" está sem ano.');
    expect(await posts()).toEqual([]);

    const second = await draft(s, ["Recesso: fechado dia 31/12"]);
    expect(second.status).toBe("rascunho_criado");
    expect(second.next).toContain('aviso de data: "31/12" está sem ano.');
    expect(await posts()).toHaveLength(1);
  });

  test("data que não existe: grava, avisa no resultado e no cartão de ativação", async () => {
    const s = await seed();
    const result = await draft(s, ["Aula no dia 31/02/2027"]);
    expect(result.status).toBe("rascunho_criado");
    expect(result.next).toContain('aviso de data: "31/02/2027" não existe no calendário.');
    const { preview } = await activationPreview(s, result.groupPostId);
    expect(preview.split("\n\n")[0].split("\n")).toContain('Atenção: "31/02/2027" não existe no calendário.');
  });

  test('"hoje" numa publicação é o dia do envio: sem devolução nem aviso', async () => {
    const s = await seed();
    const result = await draft(s, ["Hoje tem aula! Inscrições até 05/01/2027."]);
    expect(result.status).toBe("rascunho_criado");
    expect(result.next).not.toContain("aviso de data");
    const { preview } = await activationPreview(s, result.groupPostId);
    expect(preview).not.toContain("Atenção:");
  });
});

describe("cartão de ativação com muitos grupos", () => {
  test("o cabeçalho traz o total e a lista vai para o corpo", async () => {
    const s = await seed(6);
    const result = await draft(s, ["Bom dia!"]);
    const { result: proposal, preview } = await activationPreview(s, result.groupPostId);
    const [header, ...body] = preview.split("\n\n");
    expect(header.split("\n")[1]).toBe("Grupos: 6 (a lista está abaixo).");
    expect(header).not.toContain("Turma 1");
    expect(body.join("\n\n")).toBe(
      `Grupos:\n${s.groups.map((_, i) => `${i + 1}. «Turma ${i + 1}» (${11 + i} pessoas)`).join("\n")}\n\nTexto publicado:\nBom dia!`
    );
    expect(proposal.preview).toContain("(texto de 8 caracteres, completo no cartão)");
  });
});
