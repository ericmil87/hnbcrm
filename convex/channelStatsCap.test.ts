/// <reference types="vite/client" />
/** getChannelStats (ramo WhatsApp): teto de leitura CHANNEL_STATS_SCAN_CAP. */
import { expect, test, describe } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { CHANNEL_STATS_SCAN_CAP } from "./channelConfigs";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 24 * 3600 * 1000;

async function seed(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const mkOrg = async (slug: string) =>
      await ctx.db.insert("organizations", {
        name: slug,
        slug,
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now,
        updatedAt: now,
      });
    const mkMember = async (organizationId: Id<"organizations">, email: string, role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email });
      await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name: email,
        role,
        type: "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return userId;
    };
    const organizationId = await mkOrg("org");
    const otherOrgId = await mkOrg("other");
    const adminUserId = await mkMember(organizationId, "admin@example.test", "admin");
    const agentUserId = await mkMember(organizationId, "agent@example.test", "agent");
    const outsiderUserId = await mkMember(otherOrgId, "out@example.test", "admin");
    const mkConv = async (orgId: Id<"organizations">, channel: "whatsapp" | "email") =>
      await ctx.db.insert("conversations", {
        organizationId: orgId,
        channel,
        status: "active",
        messageCount: 0,
        createdAt: now,
        updatedAt: now,
      });
    return {
      now,
      organizationId,
      adminUserId,
      agentUserId,
      outsiderUserId,
      waConv: await mkConv(organizationId, "whatsapp"),
      emailConv: await mkConv(organizationId, "email"),
      otherWaConv: await mkConv(otherOrgId, "whatsapp"),
      otherOrgId,
    };
  });
}

type Seed = Awaited<ReturnType<typeof seed>>;

async function addMsg(
  t: TestConvex<typeof schema>,
  orgId: Id<"organizations">,
  conversationId: Id<"conversations">,
  direction: "inbound" | "outbound",
  createdAt: number,
  extra: { deliveryStatus?: "sent" | "delivered" | "read" | "failed"; isInternal?: boolean } = {}
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("messages", {
      organizationId: orgId,
      conversationId,
      direction,
      senderType: direction === "inbound" ? "contact" : "human",
      content: "x",
      contentType: "text",
      isInternal: extra.isInternal ?? false,
      ...(extra.deliveryStatus ? { deliveryStatus: extra.deliveryStatus } : {}),
      createdAt,
    });
  });
}

const stats = (t: TestConvex<typeof schema>, s: Seed, userId: Id<"users">, since: number) =>
  t.withIdentity({ subject: `${userId}|test` }).query(api.channelConfigs.getChannelStats, {
    organizationId: s.organizationId,
    since,
  });

describe("getChannelStats teto de leitura", () => {
  test("abaixo do teto: contagens corretas, ignora nota interna, não-WhatsApp e outra org", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const o = s.organizationId;
    const n = s.now;
    await addMsg(t, o, s.waConv, "inbound", n - 1000);
    await addMsg(t, o, s.waConv, "inbound", n - 900);
    await addMsg(t, o, s.waConv, "outbound", n - 800, { deliveryStatus: "sent" });
    await addMsg(t, o, s.waConv, "outbound", n - 700, { deliveryStatus: "delivered" });
    await addMsg(t, o, s.waConv, "outbound", n - 600, { deliveryStatus: "read" });
    await addMsg(t, o, s.waConv, "outbound", n - 500, { deliveryStatus: "failed" });
    await addMsg(t, o, s.waConv, "outbound", n - 400, { isInternal: true, deliveryStatus: "failed" });
    await addMsg(t, o, s.emailConv, "outbound", n - 300, { deliveryStatus: "failed" });
    await addMsg(t, o, s.emailConv, "inbound", n - 200);
    await addMsg(t, s.otherOrgId, s.otherWaConv, "inbound", n - 100);
    const r = await stats(t, s, s.adminUserId, n - DAY);
    expect(r).toEqual({
      sent: 4,
      delivered: 2,
      read: 1,
      failed: 1,
      inbound: 2,
      lastInboundAt: n - 900,
      lastOutboundAt: n - 500,
      sampled: false,
    });
  });

  test("lastInboundAt/lastOutboundAt vêm de fora da janela since", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const n = s.now;
    await addMsg(t, s.organizationId, s.waConv, "inbound", n - 30 * DAY);
    await addMsg(t, s.organizationId, s.waConv, "outbound", n - 29 * DAY, { deliveryStatus: "sent" });
    const r = await stats(t, s, s.adminUserId, n - 7 * DAY);
    expect(r).toMatchObject({
      sent: 0,
      inbound: 0,
      lastInboundAt: n - 30 * DAY,
      lastOutboundAt: n - 29 * DAY,
      sampled: false,
    });
  });

  test("acima do teto: sampled e só as mais recentes entram", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const extra = 20;
    await t.run(async (ctx) => {
      // Mais antigas primeiro (a ordem é por _creationTime): 20 outbound "failed"
      // que devem ficar de fora, depois CAP inbound recentes.
      for (let i = 0; i < extra; i++) {
        await ctx.db.insert("messages", {
          organizationId: s.organizationId,
          conversationId: s.waConv,
          direction: "outbound",
          senderType: "human",
          content: "x",
          contentType: "text",
          isInternal: false,
          deliveryStatus: "failed",
          createdAt: s.now - 5000 + i,
        });
      }
      for (let i = 0; i < CHANNEL_STATS_SCAN_CAP; i++) {
        await ctx.db.insert("messages", {
          organizationId: s.organizationId,
          conversationId: s.waConv,
          direction: "inbound",
          senderType: "contact",
          content: "x",
          contentType: "text",
          isInternal: false,
          createdAt: s.now - 1000 + i,
        });
      }
    });
    const r = await stats(t, s, s.adminUserId, s.now - DAY);
    expect(r.sampled).toBe(true);
    expect(r.inbound).toBe(CHANNEL_STATS_SCAN_CAP);
    expect(r.sent).toBe(0);
    expect(r.failed).toBe(0);
  });

  test("agent (sem settings:view) e membro de outra org são recusados", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(stats(t, s, s.agentUserId, s.now - DAY)).rejects.toThrow();
    await expect(stats(t, s, s.outsiderUserId, s.now - DAY)).rejects.toThrow();
  });
});
