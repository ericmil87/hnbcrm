/**
 * HTTP client for the HNBCRM REST API, with guardrails for AI agents:
 * - per-request timeout (AbortController);
 * - retry with exponential backoff + jitter on 429/503, honouring `Retry-After`,
 *   ONLY for GET or for writes that carry an idempotency key (never repeats a
 *   non-idempotent write);
 * - local sliding-window limit on writes, so an agent stuck in a loop is stopped
 *   before it hits the server;
 * - read-only mode: every non-GET call fails locally.
 *
 * No dependency besides the global `fetch`, so the root test suite can import it.
 * Error messages never carry the API key nor query strings (they may hold e-mails
 * or phone numbers): only the method and the path.
 */

/**
 * Error from the HNBCRM REST API. `status` is the HTTP status and `body` the
 * parsed JSON error body (e.g. `{ error, code: 409, optOut: true }`), so tools
 * can react to specific answers instead of only reading the message.
 */
export class HnbCrmApiError extends Error {
  constructor(message: string, public status: number, public body: Record<string, any>) {
    super(message);
    this.name = "HnbCrmApiError";
  }
}

/** Failure decided by this client, before or without a server answer. */
export type ClientErrorCode = "read_only" | "local_write_limit" | "timeout" | "network";

export class HnbCrmClientError extends Error {
  constructor(message: string, public code: ClientErrorCode, public retryAfterSeconds?: number) {
    super(message);
    this.name = "HnbCrmClientError";
  }
}

export interface HnbCrmClientOptions {
  /** Per-attempt timeout in ms. Default 30 000. */
  timeoutMs?: number;
  /** Max writes (non-GET) in any 60 s window; 0 = no local limit. Default 60. */
  maxWritesPerMinute?: number;
  /** When true every non-GET call fails locally. Default false. */
  readOnly?: boolean;
  /** Total attempts for retryable calls (first try included). Default 3. */
  maxAttempts?: number;
  /** A `Retry-After` longer than this is not waited for: the call fails at once and says how long to wait. Default 15 000. */
  maxRetryWaitMs?: number;
  /** Base of the exponential backoff in ms (attempt n waits ~base·2^(n-1)). Default 1 000. */
  backoffBaseMs?: number;
  // Test seams.
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export interface WriteOptions {
  /** Sent as `Idempotency-Key`; makes the write safe to retry. */
  idempotencyKey?: string;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_WRITES_PER_MINUTE = 60;
const WRITE_WINDOW_MS = 60_000;

type Env = Record<string, string | undefined>;

function intFromEnv(raw: string | undefined, fallback: number, min: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min ? n : fallback;
}

/** Reads `HNBCRM_TIMEOUT_MS`, `HNBCRM_MAX_WRITES_PER_MINUTE` and `HNBCRM_READ_ONLY`; invalid values fall back to the defaults. */
export function clientOptionsFromEnv(env: Env): HnbCrmClientOptions {
  return {
    timeoutMs: intFromEnv(env.HNBCRM_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 1),
    maxWritesPerMinute: intFromEnv(env.HNBCRM_MAX_WRITES_PER_MINUTE, DEFAULT_MAX_WRITES_PER_MINUTE, 0),
    readOnly: /^(1|true|yes|on)$/i.test((env.HNBCRM_READ_ONLY ?? "").trim()),
  };
}

/** A wait for a human-readable error: "45 s" under 2 min, "12 min" under 2 h, else "24 h" (rounded up). */
export function formatWait(seconds: number): string {
  if (seconds < 120) return `${seconds} s`;
  if (seconds < 7200) return `${Math.ceil(seconds / 60)} min`;
  return `${Math.ceil(seconds / 3600)} h`;
}

/** `Retry-After` as seconds (delta or HTTP date); undefined when absent or unreadable. */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - nowMs) / 1000));
}

/** "500 ms" below one second (E2E N15: it used to say "0 s"), otherwise whole seconds. */
export function formatTimeout(ms: number): string {
  return ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${Math.round(ms / 1000)} s`;
}

type Method = "GET" | "POST" | "PUT";

export class HnbCrmClient {
  private baseUrl: string;
  private apiKey: string;
  private timeoutMs: number;
  private maxWritesPerMinute: number;
  readonly readOnly: boolean;
  private maxAttempts: number;
  private maxRetryWaitMs: number;
  private backoffBaseMs: number;
  private fetchImpl: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  private random: () => number;
  private writeTimes: number[] = [];

  constructor(baseUrl: string, apiKey: string, options: HnbCrmClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxWritesPerMinute = options.maxWritesPerMinute ?? DEFAULT_MAX_WRITES_PER_MINUTE;
    this.readOnly = options.readOnly ?? false;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    this.maxRetryWaitMs = options.maxRetryWaitMs ?? 15_000;
    this.backoffBaseMs = options.backoffBaseMs ?? 1_000;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  async get(path: string, params?: Record<string, string>): Promise<any> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== "") {
          url.searchParams.set(key, value);
        }
      });
    }
    return this.request("GET", path, url.toString());
  }

  async post(path: string, body: Record<string, any>, options?: WriteOptions): Promise<any> {
    return this.request("POST", path, `${this.baseUrl}${path}`, body, options);
  }

  async put(path: string, body: Record<string, any>, options?: WriteOptions): Promise<any> {
    return this.request("PUT", path, `${this.baseUrl}${path}`, body, options);
  }

  /**
   * Sends file bytes to a one-time upload URL returned by POST /api/v1/files/upload-url (Convex storage). The API key is
   * NOT sent there (the URL itself authorizes the upload) and nothing about the content is logged. Counts as a write
   * (read-only mode and the local write limit apply). Returns the storage response (`{ storageId }`).
   */
  async uploadBytes(uploadUrl: string, bytes: Uint8Array, contentType: string): Promise<{ storageId: string }> {
    const label = "POST (upload URL)";
    if (this.readOnly) {
      throw new HnbCrmClientError(
        `HNBCRM MCP is in read-only mode (HNBCRM_READ_ONLY=true): writes are disabled. The file was NOT uploaded.`,
        "read_only"
      );
    }
    this.takeWriteSlot("POST", "(upload URL)");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: bytes as unknown as BodyInit,
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new HnbCrmClientError(`The upload did not finish within ${formatTimeout(this.timeoutMs)} (${label}).`, "timeout");
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new HnbCrmClientError(this.redact(`Could not upload the file (${label}): ${reason}`), "network");
    } finally {
      clearTimeout(timer);
    }
    const data: Record<string, any> = await res.json().catch(() => ({}));
    if (!res.ok || typeof data.storageId !== "string") {
      throw new HnbCrmApiError(`Upload failed (HTTP ${res.status})`, res.status, {});
    }
    return { storageId: data.storageId };
  }

  private redact(text: string): string {
    return this.apiKey ? text.split(this.apiKey).join("[redacted]") : text;
  }

  /** Error body without the API key (it reaches the agent through `errorResult`). */
  private redactBody(data: unknown): Record<string, any> {
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    if (!this.apiKey) return data as Record<string, any>;
    try {
      return JSON.parse(this.redact(JSON.stringify(data)));
    } catch {
      return {};
    }
  }

  /** Sliding 60 s window over write attempts; throws instead of calling the server when full. */
  private takeWriteSlot(method: Method, path: string) {
    if (this.maxWritesPerMinute <= 0) return;
    const now = this.now();
    this.writeTimes = this.writeTimes.filter((t) => now - t < WRITE_WINDOW_MS);
    if (this.writeTimes.length >= this.maxWritesPerMinute) {
      const waitSeconds = Math.max(1, Math.ceil((this.writeTimes[0] + WRITE_WINDOW_MS - now) / 1000));
      throw new HnbCrmClientError(
        `Local write limit reached: ${this.maxWritesPerMinute} writes per minute (HNBCRM_MAX_WRITES_PER_MINUTE). ` +
          `${method} ${path} was NOT sent. Wait about ${waitSeconds} s before writing again, and check you are not repeating the same action in a loop.`,
        "local_write_limit",
        waitSeconds
      );
    }
    this.writeTimes.push(now);
  }

  private backoffMs(attempt: number): number {
    const base = this.backoffBaseMs * 2 ** (attempt - 1);
    return Math.round(base / 2 + this.random() * (base / 2));
  }

  private async request(method: Method, path: string, url: string, body?: Record<string, any>, options?: WriteOptions): Promise<any> {
    const isWrite = method !== "GET";
    if (isWrite && this.readOnly) {
      throw new HnbCrmClientError(
        `HNBCRM MCP is in read-only mode (HNBCRM_READ_ONLY=true): writes are disabled. ${method} ${path} was NOT sent.`,
        "read_only"
      );
    }
    // The API accepts the key as the `Idempotency-Key` header or as `requestId` in the body.
    const bodyKey = body && typeof body.requestId === "string" && body.requestId !== "" ? body.requestId : undefined;
    const idempotencyKey = options?.idempotencyKey || bodyKey;
    const retryable = !isWrite || idempotencyKey !== undefined;
    if (isWrite) this.takeWriteSlot(method, path);

    const headers: Record<string, string> = { "X-API-Key": this.apiKey };
    if (isWrite) headers["Content-Type"] = "application/json";
    if (options?.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    const init: RequestInit = { method, headers, ...(isWrite ? { body: JSON.stringify(body ?? {}) } : {}) };

    for (let attempt = 1; ; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let res: Response;
      try {
        res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) {
          throw new HnbCrmClientError(
            `HNBCRM did not answer within ${formatTimeout(this.timeoutMs)} (${method} ${path}).` +
              (isWrite
                ? " The write may or may not have been applied: read the current state before trying again."
                : " Try again later."),
            "timeout"
          );
        }
        const reason = error instanceof Error ? error.message : String(error);
        throw new HnbCrmClientError(this.redact(`Could not reach HNBCRM (${method} ${path}): ${reason}`), "network");
      } finally {
        clearTimeout(timer);
      }

      if (res.ok) return res.json();

      const data: Record<string, any> = this.redactBody(await res.json().catch(() => ({})));
      const serverMessage = this.redact(typeof data.error === "string" && data.error ? data.error : `HTTP ${res.status}`);
      if (res.status !== 429 && res.status !== 503) {
        throw new HnbCrmApiError(serverMessage, res.status, data);
      }

      const retryAfter = parseRetryAfter(res.headers.get("Retry-After"), this.now());
      const waitMs = retryAfter !== undefined ? retryAfter * 1000 : this.backoffMs(attempt);
      if (retryable && attempt < this.maxAttempts && waitMs <= this.maxRetryWaitMs) {
        await this.sleep(waitMs);
        continue;
      }

      const waitSeconds = retryAfter ?? Math.max(1, Math.ceil(this.backoffMs(attempt + 1) / 1000));
      // `send_cap` is the server's cap on agent messages (per conversation without a reply, per hour, per day), not
      // the per-key request rate: name it as such so the agent does not just slow down and try again.
      const sendCap = res.status === 429 && data.code === "send_cap";
      const what = sendCap
        ? "AI agent message cap reached (HTTP 429, send_cap)"
        : res.status === 429
          ? "HNBCRM rate limit hit (HTTP 429)"
          : "HNBCRM is temporarily unavailable (HTTP 503)";
      const tries = attempt > 1 ? ` after ${attempt} attempts` : "";
      const note =
        isWrite && !retryable ? " The write was not retried automatically (no idempotency key)." : "";
      const wait = sendCap
        ? `Wait about ${formatWait(waitSeconds)} (Retry-After) before sending again; do not retry in a loop.`
        : `Wait about ${formatWait(waitSeconds)} before calling again; do not retry in a loop.`;
      throw new HnbCrmApiError(
        `${what}${tries} on ${method} ${path}: ${serverMessage.replace(/[\s.]+$/, "")}. ${wait}${note}`,
        res.status,
        { ...data, retryAfterSeconds: waitSeconds }
      );
    }
  }
}
