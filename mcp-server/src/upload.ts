/**
 * Input of `crm_upload_file`: a local path or base64 bytes, checked BEFORE anything is read or sent. Never logs nor
 * returns the file content (errors carry only the file name and the size). No dependency besides node built-ins, so
 * the root test suite can import it.
 *
 * Closed by default: reading a local `path` needs `HNBCRM_UPLOAD_DIR`. An agent can be steered by text it reads
 * (prompt injection) into "uploading" ~/.ssh/id_rsa or a .env and sending it to a customer; without the directory
 * only `base64` (bytes the agent already holds) is accepted. With it, the resolved path (symlinks followed) must stay
 * inside the directory and no path segment may start with "." (hidden files and folders such as .env, .ssh, .git).
 * The MIME type comes from the extension (never from the caller) and must be one the CRM accepts.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

/** Default upload cap: 16 MB (the WhatsApp media limit). `HNBCRM_MAX_UPLOAD_BYTES` lowers or raises it (max 50 MB). */
export const DEFAULT_MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const HARD_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Extensions the CRM accepts (subset of the server's `lib/fileValidation.ts`) and their MIME type. */
export const MIME_BY_EXT: Readonly<Record<string, string>> = {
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

export const UPLOAD_DIR_REQUIRED_MESSAGE =
  "Reading local files is disabled. To allow it, the person running the MCP server sets HNBCRM_UPLOAD_DIR to an absolute directory (only files inside it can be uploaded). Otherwise pass the bytes as base64 with a name.";

export class UploadInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadInputError";
  }
}

export interface UploadOptions {
  maxBytes: number;
  /** Only with this set can `path` be used; it must resolve inside this directory (symlinks resolved). */
  uploadDir?: string;
}

export function uploadOptionsFromEnv(env: Record<string, string | undefined>): UploadOptions {
  const raw = Number(env.HNBCRM_MAX_UPLOAD_BYTES);
  const maxBytes = Number.isInteger(raw) && raw > 0 ? Math.min(raw, HARD_MAX_UPLOAD_BYTES) : DEFAULT_MAX_UPLOAD_BYTES;
  const dir = env.HNBCRM_UPLOAD_DIR?.trim();
  return { maxBytes, ...(dir ? { uploadDir: dir } : {}) };
}

/** MIME type from the extension, or null when the CRM does not accept that kind of file. */
export function mimeTypeFor(name: string): string | null {
  return MIME_BY_EXT[path.extname(name).toLowerCase()] ?? null;
}

function acceptedMime(name: string): string {
  const mime = mimeTypeFor(name);
  if (!mime) {
    throw new UploadInputError(
      `File type not accepted: ${path.basename(name)}. Accepted extensions: ${Object.keys(MIME_BY_EXT).join(", ")}`
    );
  }
  return mime;
}

function tooBig(name: string, size: number, max: number): UploadInputError {
  return new UploadInputError(`File too large: ${name} has ${size} bytes, the limit is ${max} bytes (HNBCRM_MAX_UPLOAD_BYTES)`);
}

function hasHiddenSegment(relative: string): boolean {
  return relative.split(/[\\/]+/).some((seg) => seg.startsWith("."));
}

/** Bytes + name + MIME type of the file to upload, from exactly one of `path` or `base64`. */
export async function resolveUploadInput(
  input: { path?: string; base64?: string; name?: string },
  options: UploadOptions
): Promise<{ bytes: Uint8Array; name: string; mimeType: string }> {
  const hasPath = typeof input.path === "string" && input.path.trim() !== "";
  const hasBase64 = typeof input.base64 === "string" && input.base64.trim() !== "";
  if (hasPath === hasBase64) throw new UploadInputError("Pass exactly one of path or base64");

  if (hasPath) {
    if (!options.uploadDir) throw new UploadInputError(UPLOAD_DIR_REQUIRED_MESSAGE);
    const given = input.path!.trim();
    if (!path.isAbsolute(given)) throw new UploadInputError("path must be absolute");
    let root: string;
    try {
      root = await realpath(options.uploadDir);
    } catch {
      throw new UploadInputError("HNBCRM_UPLOAD_DIR does not exist");
    }
    let real: string;
    try {
      real = await realpath(given);
    } catch {
      throw new UploadInputError(`File not found: ${path.basename(given)}`);
    }
    const rel = path.relative(root, real);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new UploadInputError("path is outside HNBCRM_UPLOAD_DIR");
    }
    // Hidden file or folder (.env, .ssh, .git…): in the path as given AND after resolving links.
    if (hasHiddenSegment(rel) || hasHiddenSegment(path.relative(root, path.resolve(given)))) {
      throw new UploadInputError("Hidden files and folders (name starting with '.') cannot be uploaded");
    }
    const name = input.name?.trim() || path.basename(real);
    // Type from the extension of the REAL file, checked before reading a single byte.
    const mimeType = acceptedMime(real);
    if (input.name && mimeTypeFor(name) !== mimeType) {
      throw new UploadInputError(`name must keep the file's extension (${path.extname(real)})`);
    }
    const info = await stat(real);
    if (!info.isFile()) throw new UploadInputError(`Not a regular file: ${path.basename(given)}`);
    if (info.size > options.maxBytes) throw tooBig(name, info.size, options.maxBytes);
    if (info.size === 0) throw new UploadInputError(`Empty file: ${name}`);
    const bytes = new Uint8Array(await readFile(real));
    return { bytes, name, mimeType };
  }

  const name = input.name?.trim();
  if (!name) throw new UploadInputError("name is required with base64 (e.g. photo.jpg)");
  if (path.basename(name).startsWith(".")) {
    throw new UploadInputError("Hidden files (name starting with '.') cannot be uploaded");
  }
  const mimeType = acceptedMime(name);
  const clean = input.base64!.replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new UploadInputError("base64 is not valid base64");
  // Size check before decoding (3 bytes per 4 chars).
  const approx = Math.floor((clean.length * 3) / 4);
  if (approx > options.maxBytes + 2) throw tooBig(name, approx, options.maxBytes);
  const bytes = new Uint8Array(Buffer.from(clean, "base64"));
  if (bytes.length === 0) throw new UploadInputError(`Empty file: ${name}`);
  if (bytes.length > options.maxBytes) throw tooBig(name, bytes.length, options.maxBytes);
  return { bytes, name, mimeType };
}
