/**
 * Input of `crm_upload_file`: a local path or base64 bytes, checked BEFORE anything is sent. Never logs nor returns the
 * file content (errors carry only the file name and the size). No dependency besides node built-ins, so the root test
 * suite can import it.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

/** Default upload cap: 16 MB (the WhatsApp media limit). `HNBCRM_MAX_UPLOAD_BYTES` lowers or raises it (max 50 MB). */
export const DEFAULT_MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const HARD_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export class UploadInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadInputError";
  }
}

export interface UploadOptions {
  maxBytes: number;
  /** When set, `path` must resolve inside this directory (symlinks resolved). */
  uploadDir?: string;
}

export function uploadOptionsFromEnv(env: Record<string, string | undefined>): UploadOptions {
  const raw = Number(env.HNBCRM_MAX_UPLOAD_BYTES);
  const maxBytes = Number.isInteger(raw) && raw > 0 ? Math.min(raw, HARD_MAX_UPLOAD_BYTES) : DEFAULT_MAX_UPLOAD_BYTES;
  const dir = env.HNBCRM_UPLOAD_DIR?.trim();
  return { maxBytes, ...(dir ? { uploadDir: dir } : {}) };
}

export function guessMimeType(name: string): string {
  return MIME_BY_EXT[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}

function tooBig(name: string, size: number, max: number): UploadInputError {
  return new UploadInputError(`File too large: ${name} has ${size} bytes, the limit is ${max} bytes (HNBCRM_MAX_UPLOAD_BYTES)`);
}

/** Bytes + name + MIME type of the file to upload, from exactly one of `path` or `base64`. */
export async function resolveUploadInput(
  input: { path?: string; base64?: string; name?: string; mimeType?: string },
  options: UploadOptions
): Promise<{ bytes: Uint8Array; name: string; mimeType: string }> {
  const hasPath = typeof input.path === "string" && input.path.trim() !== "";
  const hasBase64 = typeof input.base64 === "string" && input.base64.trim() !== "";
  if (hasPath === hasBase64) throw new UploadInputError("Pass exactly one of path or base64");

  if (hasPath) {
    const given = input.path!.trim();
    if (!path.isAbsolute(given)) throw new UploadInputError("path must be absolute");
    let real: string;
    try {
      real = await realpath(given);
    } catch {
      throw new UploadInputError(`File not found: ${path.basename(given)}`);
    }
    if (options.uploadDir) {
      const root = await realpath(options.uploadDir).catch(() => path.resolve(options.uploadDir!));
      const rel = path.relative(root, real);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new UploadInputError("path is outside HNBCRM_UPLOAD_DIR");
      }
    }
    const info = await stat(real);
    if (!info.isFile()) throw new UploadInputError(`Not a regular file: ${path.basename(given)}`);
    const name = input.name?.trim() || path.basename(real);
    if (info.size > options.maxBytes) throw tooBig(name, info.size, options.maxBytes);
    if (info.size === 0) throw new UploadInputError(`Empty file: ${name}`);
    const bytes = new Uint8Array(await readFile(real));
    return { bytes, name, mimeType: input.mimeType?.trim() || guessMimeType(name) };
  }

  const name = input.name?.trim();
  if (!name) throw new UploadInputError("name is required with base64 (e.g. photo.jpg)");
  const clean = input.base64!.replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new UploadInputError("base64 is not valid base64");
  // Size check before decoding (3 bytes per 4 chars).
  const approx = Math.floor((clean.length * 3) / 4);
  if (approx > options.maxBytes + 2) throw tooBig(name, approx, options.maxBytes);
  const bytes = new Uint8Array(Buffer.from(clean, "base64"));
  if (bytes.length === 0) throw new UploadInputError(`Empty file: ${name}`);
  if (bytes.length > options.maxBytes) throw tooBig(name, bytes.length, options.maxBytes);
  return { bytes, name, mimeType: input.mimeType?.trim() || guessMimeType(name) };
}
