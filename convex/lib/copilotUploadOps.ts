/**
 * Removing the blob of a panel Copilot upload (`copilotUploads`), including the
 * one of a row whose `storageId` never got recorded: the upload action died
 * between `storage.store` and the write that completes the row.
 */
import { Doc, Id } from "../_generated/dataModel";
import { MutationCtx } from "../_generated/server";
import { deleteOrphanBlob, isStorageReferenced } from "./fileRefs";

/** `store` follows the row at once; a short window keeps other people's blobs out of the match. */
const ORPHAN_WINDOW_MS = 2 * 60 * 1000;
const ORPHAN_SCAN_LIMIT = 200;

function hexToBase64(hex: string): string {
  return btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16))));
}

/**
 * A blob with the row's size and sha256, born right after it, that no `files`
 * row and no other upload points at.
 */
async function findOrphanBlob(ctx: MutationCtx, row: Doc<"copilotUploads">): Promise<Id<"_storage"> | null> {
  if (!row.sha256) return null;
  // `_storage.sha256` comes back in base64 (checked on a real deployment), while
  // the file metadata docs say hex: both encode the same digest.
  const digests = [row.sha256, hexToBase64(row.sha256)];
  const born = await ctx.db.system
    .query("_storage")
    .withIndex("by_creation_time", (q) =>
      q.gte("_creationTime", row._creationTime).lte("_creationTime", row._creationTime + ORPHAN_WINDOW_MS)
    )
    .take(ORPHAN_SCAN_LIMIT);
  for (const blob of born) {
    if (blob.size !== row.size || !digests.includes(blob.sha256)) continue;
    if (await isStorageReferenced(ctx, blob._id)) continue;
    const owner = await ctx.db
      .query("copilotUploads")
      .withIndex("by_storage_id", (q) => q.eq("storageId", blob._id))
      .first();
    if (!owner) return blob._id;
  }
  if (born.length === ORPHAN_SCAN_LIMIT) console.warn("[copilot] upload órfão: busca no storage bateu o teto de leitura");
  return null;
}

/** Completes the row with the blob it announced; throws when the row is gone. */
export async function attachUploadBlob(
  ctx: MutationCtx,
  uploadId: Id<"copilotUploads">,
  storageId: Id<"_storage">
): Promise<void> {
  await ctx.db.patch(uploadId, { storageId });
}

/** `false` while the blob is still there (keep the row and try again). */
export async function removeUploadBlob(ctx: MutationCtx, row: Doc<"copilotUploads">): Promise<boolean> {
  const storageId = row.storageId ?? (await findOrphanBlob(ctx, row));
  if (!storageId) return true;
  await deleteOrphanBlob(ctx, storageId);
  const left = await ctx.db.system.get(storageId);
  // Referenced by `files` = no longer ours to delete.
  return !left || (await isStorageReferenced(ctx, storageId));
}
