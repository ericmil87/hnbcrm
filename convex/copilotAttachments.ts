// STUB for the frontend typecheck only: replaced by the server implementation at integration.
import { v } from "convex/values";
import { action, mutation } from "./_generated/server";

export const generateUploadUrl = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.string(),
  handler: async (): Promise<string> => {
    throw new Error("not implemented");
  },
});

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
  handler: async (): Promise<{ status: "failed"; text?: string }> => {
    throw new Error("not implemented");
  },
});
