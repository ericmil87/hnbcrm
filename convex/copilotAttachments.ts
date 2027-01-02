/**
 * Voice and image for the panel Copilot.
 *
 * Convex storage has no owner, so each `generateUploadUrl` leaves a ticket in
 * `copilotUploads`; a storageId is accepted only once, when it matches an open
 * ticket of that member (blob created after it) and nothing else references it.
 * Only a claimed blob is ever deleted, always through `lib/fileRefs.ts`.
 * Never log transcripts or descriptions.
 */
import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { requireAuth } from "./lib/auth";
import { monthKeyUtc } from "./lib/aiSpend";
import { deleteOrphanBlob, isStorageReferenced } from "./lib/fileRefs";
import { evaluateFixedWindow } from "./lib/onboardingBudget";
import { ATTACHMENT_ERROR_MESSAGES, MAX_VOICE_BYTES, VOICE_MIME, baseMime, copilotGateError } from "./lib/copilotAttachments";
import { voicePrompt } from "./lib/voiceVocabulary";
import { MAX_IMAGE_BYTES, SUPPORTED_MIME } from "./vision";

const HOUR_MS = 60 * 60 * 1000;
/** Attachments processed per member per hour (voice + image). */
export const ATTACHMENTS_PER_HOUR = 30;
/** Upload URLs per member per hour (bounds blobs that are never used). */
export const UPLOAD_URLS_PER_HOUR = 60;
const TICKET_TTL_MS = HOUR_MS;

export const generateUploadUrl = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const refusal = copilotGateError(org);
    if (refusal) throw new ConvexError(refusal);
    const now = Date.now();
    const mine = () =>
      ctx.db.query("copilotUploads").withIndex("by_organization_and_member", (q) =>
        q.eq("organizationId", args.organizationId).eq("memberId", member._id)
      );
    // Newest first: the oldest beyond the window are dropped as the member keeps using it.
    const rows = await mine().order("desc").take(UPLOAD_URLS_PER_HOUR + 20);
    if (rows.filter((r) => r._creationTime > now - HOUR_MS).length >= UPLOAD_URLS_PER_HOUR) {
      throw new ConvexError(ATTACHMENT_ERROR_MESSAGES.attachment_rate_limited);
    }
    for (const row of rows) {
      if (row._creationTime < now - 2 * HOUR_MS) await ctx.db.delete(row._id);
    }
    await ctx.db.insert("copilotUploads", { organizationId: args.organizationId, memberId: member._id });
    return await ctx.storage.generateUploadUrl();
  },
});

/** Session of the caller plus the panel gate (reported, not thrown, so the blob can still be discarded). */
export const internalGate = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    memberId: v.id("teamMembers"),
    memberName: v.string(),
    orgName: v.string(),
    refused: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    return { memberId: member._id, memberName: member.name, orgName: org.name, refused: copilotGateError(org) !== null };
  },
});

const claimValidator = v.union(
  v.object({ status: v.literal("ok"), storageId: v.id("_storage"), size: v.number(), mimeType: v.string() }),
  v.object({
    status: v.union(v.literal("not_found"), v.literal("rate_limited"), v.literal("bad_type"), v.literal("too_large")),
  })
);
export type UploadClaim =
  | { status: "ok"; storageId: Id<"_storage">; size: number; mimeType: string }
  | { status: "not_found" | "rate_limited" | "bad_type" | "too_large" };

/**
 * Takes ownership of an uploaded blob, once. Type and size come from `_storage`.
 * Any refusal of an owned blob deletes it; `ok` leaves the delete to the caller.
 * The caller proves `memberId` belongs to `organizationId`.
 */
export const internalClaimUpload = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    storageId: v.string(),
    kind: v.union(v.literal("audio"), v.literal("image")),
  },
  returns: claimValidator,
  handler: async (ctx, args): Promise<UploadClaim> => {
    const storageId = ctx.db.system.normalizeId("_storage", args.storageId);
    const blob = storageId ? await ctx.db.system.get(storageId) : null;
    if (!storageId || !blob || (await isStorageReferenced(ctx, storageId))) return { status: "not_found" };
    const claimed = await ctx.db
      .query("copilotUploads")
      .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
      .first();
    if (claimed) return { status: "not_found" };
    const now = Date.now();
    const tickets = await ctx.db
      .query("copilotUploads")
      .withIndex("by_organization_and_member", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("memberId", args.memberId)
          .gte("_creationTime", now - TICKET_TTL_MS)
          .lte("_creationTime", blob._creationTime)
      )
      .order("desc")
      .take(UPLOAD_URLS_PER_HOUR);
    const ticket = tickets.find((t) => t.storageId === undefined);
    if (!ticket) return { status: "not_found" };
    await ctx.db.patch(ticket._id, { storageId });

    const refuse = async (status: "rate_limited" | "bad_type" | "too_large"): Promise<UploadClaim> => {
      await deleteOrphanBlob(ctx, storageId);
      return { status };
    };
    const key = `copilotAttachment:${args.memberId}:1h`;
    const window = await ctx.db
      .query("onboardingRateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    const rate = evaluateFixedWindow(window, now, { windowMs: HOUR_MS, limit: ATTACHMENTS_PER_HOUR });
    if (!rate.allowed) return await refuse("rate_limited");
    if (window) await ctx.db.patch(window._id, rate.next);
    else await ctx.db.insert("onboardingRateLimits", { key, ...rate.next });

    const mimeType = baseMime(blob.contentType);
    const allowed = args.kind === "audio" ? VOICE_MIME : SUPPORTED_MIME;
    if (!allowed.includes(mimeType)) return await refuse("bad_type");
    if (blob.size > (args.kind === "audio" ? MAX_VOICE_BYTES : MAX_IMAGE_BYTES)) return await refuse("too_large");
    return { status: "ok", storageId, size: blob.size, mimeType };
  },
});

export const internalDiscardUpload = internalMutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await deleteOrphanBlob(ctx, args.storageId);
    return null;
  },
});

type VoiceStatus =
  | "done"
  | "empty"
  | "too_large"
  | "bad_type"
  | "not_found"
  | "unavailable"
  | "rate_limited"
  | "failed";

/** Voice → text for the person to review in the input box. It never enters a turn here. */
export const transcribeVoice = action({
  args: { organizationId: v.id("organizations"), storageId: v.id("_storage") },
  returns: v.object({
    status: v.union(
      v.literal("done"),
      v.literal("empty"),
      v.literal("too_large"),
      v.literal("bad_type"),
      v.literal("not_found"),
      v.literal("unavailable"),
      v.literal("rate_limited"),
      v.literal("failed")
    ),
    text: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<{ status: VoiceStatus; text?: string }> => {
    const gate: { memberId: Id<"teamMembers">; memberName: string; orgName: string; refused: boolean } =
      await ctx.runQuery(internal.copilotAttachments.internalGate, { organizationId: args.organizationId });
    const claim: UploadClaim = await ctx.runMutation(internal.copilotAttachments.internalClaimUpload, {
      organizationId: args.organizationId,
      memberId: gate.memberId,
      storageId: args.storageId,
      kind: "audio",
    });
    if (claim.status !== "ok") return { status: claim.status };
    try {
      if (gate.refused) return { status: "unavailable" };
      const spend: { blocked: boolean } = await ctx.runQuery(internal.aiSpend.internalSpendGate, {
        organizationId: args.organizationId,
        month: monthKeyUtc(Date.now()),
        now: Date.now(),
      });
      if (spend.blocked) return { status: "unavailable" };
      const res: { status: Exclude<VoiceStatus, "bad_type" | "rate_limited">; text?: string } = await ctx.runAction(
        internal.transcription.internalTranscribeMemberVoice,
        {
          organizationId: args.organizationId,
          storageId: claim.storageId,
          size: claim.size,
          prompt: voicePrompt(gate.orgName, gate.memberName),
        }
      );
      return res.status === "done" && res.text ? { status: "done", text: res.text } : { status: res.status };
    } catch {
      console.warn("[copilot] voz do painel: falha inesperada");
      return { status: "failed" };
    } finally {
      await ctx.runMutation(internal.copilotAttachments.internalDiscardUpload, { storageId: claim.storageId });
    }
  },
});
