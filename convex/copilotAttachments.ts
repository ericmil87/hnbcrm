/**
 * Voice and image for the panel Copilot.
 *
 * Bytes come in only through `POST /api/copilot/attachment`
 * (`copilotAttachmentsHttp.ts`), which stores them and records the owner in
 * `copilotUploads`. A `storageId` is accepted only with a row of that member
 * and organization, not used before. Blobs are deleted through `lib/fileRefs.ts`
 * after use, and in any case by the expiry scheduled at upload; the row goes
 * away only once the blob is gone. Never log transcripts or descriptions.
 */
import { v } from "convex/values";
import { action, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { requireAuth } from "./lib/auth";
import { monthKeyUtc } from "./lib/aiSpend";
import { deleteOrphanBlob, isStorageReferenced } from "./lib/fileRefs";
import { evaluateFixedWindow } from "./lib/onboardingBudget";
import { copilotGateError } from "./lib/copilotAttachments";
import { voicePrompt } from "./lib/voiceVocabulary";

const HOUR_MS = 60 * 60 * 1000;
/** Uploads per member per hour (voice + image). */
export const ATTACHMENTS_PER_HOUR = 30;
/** An upload is discarded this long after it arrives, used or not. */
export const UPLOAD_TTL_MS = 15 * 60 * 1000;
/** A claim this recent may still be running (Convex action limit): expiry waits. */
const CLAIM_GRACE_MS = 10 * 60 * 1000;
const DISCARD_ATTEMPTS = 5;

const kindValidator = v.union(v.literal("audio"), v.literal("image"));

/** Session of the caller plus the panel gate (reported, not thrown, so the blob can still be discarded). */
export const internalGate = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    memberId: v.id("teamMembers"),
    memberName: v.string(),
    orgName: v.string(),
    refusal: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    return { memberId: member._id, memberName: member.name, orgName: org.name, refusal: copilotGateError(org) };
  },
});

/** One slot of the member's hourly limit, taken before the body is read. */
export const internalTakeUploadSlot = internalMutation({
  args: { memberId: v.id("teamMembers") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const key = `copilotAttachment:${args.memberId}:1h`;
    const window = await ctx.db
      .query("onboardingRateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    const rate = evaluateFixedWindow(window, Date.now(), { windowMs: HOUR_MS, limit: ATTACHMENTS_PER_HOUR });
    if (!rate.allowed) return false;
    if (window) await ctx.db.patch(window._id, rate.next);
    else await ctx.db.insert("onboardingRateLimits", { key, ...rate.next });
    return true;
  },
});

export const internalRecordUpload = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    storageId: v.id("_storage"),
    kind: kindValidator,
    mimeType: v.string(),
    size: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const uploadId = await ctx.db.insert("copilotUploads", args);
    await ctx.scheduler.runAfter(UPLOAD_TTL_MS, internal.copilotAttachments.internalExpireUpload, {
      uploadId,
      attempt: 0,
    });
    return null;
  },
});

const claimValidator = v.union(
  v.object({ status: v.literal("ok"), storageId: v.id("_storage"), size: v.number(), mimeType: v.string() }),
  v.object({ status: v.union(v.literal("not_found"), v.literal("bad_type")) })
);
export type UploadClaim =
  | { status: "ok"; storageId: Id<"_storage">; size: number; mimeType: string }
  | { status: "not_found" | "bad_type" };

const uploadByStorageId = (ctx: MutationCtx, storageId: Id<"_storage">) =>
  ctx.db
    .query("copilotUploads")
    .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
    .first();

/** Deletes the blob and then its row; `false` (row kept) while the blob is still there. */
async function discard(ctx: MutationCtx, row: Doc<"copilotUploads">): Promise<boolean> {
  await deleteOrphanBlob(ctx, row.storageId);
  const left = await ctx.db.system.get(row.storageId);
  // Referenced by `files` = no longer ours to delete.
  if (left && !(await isStorageReferenced(ctx, row.storageId))) return false;
  await ctx.db.delete(row._id);
  return true;
}

/**
 * Takes the member's own upload, once. `ok` leaves the delete to the caller.
 * The caller proves `memberId` belongs to `organizationId`.
 */
export const internalClaimUpload = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    storageId: v.string(),
    kind: kindValidator,
  },
  returns: claimValidator,
  handler: async (ctx, args): Promise<UploadClaim> => {
    const storageId = ctx.db.system.normalizeId("_storage", args.storageId);
    const row = storageId ? await uploadByStorageId(ctx, storageId) : null;
    if (
      !storageId ||
      !row ||
      row.organizationId !== args.organizationId ||
      row.memberId !== args.memberId ||
      row.usedAt !== undefined ||
      !(await ctx.db.system.get(storageId)) ||
      (await isStorageReferenced(ctx, storageId))
    ) {
      return { status: "not_found" };
    }
    if (row.kind !== args.kind) {
      await discard(ctx, row);
      return { status: "bad_type" };
    }
    await ctx.db.patch(row._id, { usedAt: Date.now() });
    return { status: "ok", storageId, size: row.size, mimeType: row.mimeType };
  },
});

export const internalDiscardUpload = internalMutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await uploadByStorageId(ctx, args.storageId);
    if (row) await discard(ctx, row);
    return null;
  },
});

/** Safety net scheduled at upload: never used, action died mid-way or the delete failed. */
export const internalExpireUpload = internalMutation({
  args: { uploadId: v.id("copilotUploads"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.uploadId);
    if (!row) return null;
    const running = row.usedAt !== undefined && Date.now() - row.usedAt < CLAIM_GRACE_MS;
    if (!running && (await discard(ctx, row))) return null;
    const attempt = running ? args.attempt : args.attempt + 1;
    if (attempt < DISCARD_ATTEMPTS) {
      await ctx.scheduler.runAfter(UPLOAD_TTL_MS, internal.copilotAttachments.internalExpireUpload, {
        uploadId: row._id,
        attempt,
      });
    }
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

/**
 * Voice → text for the person to review in the input box. It never enters a turn
 * here. `rate_limited` and `too_large` stay in the contract, but the upload route
 * is what enforces both.
 */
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
    const gate: { memberId: Id<"teamMembers">; memberName: string; orgName: string; refusal: string | null } =
      await ctx.runQuery(internal.copilotAttachments.internalGate, { organizationId: args.organizationId });
    const claim: UploadClaim = await ctx.runMutation(internal.copilotAttachments.internalClaimUpload, {
      organizationId: args.organizationId,
      memberId: gate.memberId,
      storageId: args.storageId,
      kind: "audio",
    });
    if (claim.status !== "ok") return { status: claim.status };
    try {
      if (gate.refusal) return { status: "unavailable" };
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
      // A failure here must not replace a finished transcript: the scheduled expiry collects the blob.
      try {
        await ctx.runMutation(internal.copilotAttachments.internalDiscardUpload, { storageId: claim.storageId });
      } catch {
        console.warn("[copilot] voz do painel: falha no descarte");
      }
    }
  },
});
