"use node";
/**
 * `safeFetch` com rede real (Node): resolve o DNS com `dns.lookup` e conecta
 * por `https.request` NO IP validado pelo núcleo (`lib/safeFetch.ts`). O
 * `lookup` da conexão é substituído por um que devolve só esse IP — não há
 * segunda resolução (defesa contra DNS rebinding) — e o SNI/Host/validação do
 * certificado continuam pelo NOME (`servername`).
 *
 * Só importado por arquivos "use node" (actions). Sem cookies, sem agente
 * compartilhado (keep-alive desligado), sem proxy de ambiente. Corpo
 * comprimido: só gzip/deflate/br, descomprimido por `stream.pipeline` (erro
 * do descompressor propaga para a leitura); qualquer outro `content-encoding`
 * é recusado. O limite de bytes do núcleo conta o corpo JÁ descomprimido.
 */
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";
import { pipeline, Readable } from "node:stream";
import zlib from "node:zlib";
import {
  ResolvedAddress,
  SafeFetchConnectRequest,
  SafeFetchDeps,
  SafeFetchOptions,
  SafeFetchRawResponse,
  SafeFetchResult,
  safeFetchCore,
} from "./safeFetch";

async function nodeResolve(hostname: string): Promise<ResolvedAddress[]> {
  const all = await lookup(hostname, { all: true, verbatim: true });
  return all.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
}

function flattenHeaders(res: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(res.headers)) {
    if (val === undefined || k === "set-cookie") continue;
    out[k.toLowerCase()] = Array.isArray(val) ? val.join(", ") : String(val);
  }
  return out;
}

type LookupCallback = (
  err: Error | null,
  addr: string | { address: string; family: number }[],
  family?: number
) => void;

/** `lookup` da conexão: devolve SEMPRE e SÓ o IP validado (ignora o nome pedido). */
export function makePinnedLookup(address: ResolvedAddress) {
  return (_host: string, options: unknown, cb: LookupCallback) => {
    const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all;
    if (wantsAll) cb(null, [{ address: address.address, family: address.family }]);
    else cb(null, address.address, address.family);
  };
}

/** Opções do `https.request` / `http.request` (exportado para teste). */
export function buildRequestOptions(req: SafeFetchConnectRequest): https.RequestOptions {
  const { url, address } = req;
  const headers: Record<string, string | number> = { ...req.headers, Host: url.host };
  if (req.method === "POST") headers["Content-Length"] = String(Buffer.byteLength(req.body ?? "", "utf8"));
  if (url.protocol === "http:") {
    // Só webhooks legados (`allowHttp`): mesma pinagem de IP, sem TLS.
    return {
      protocol: "http:",
      hostname: req.servername,
      port: url.port ? Number(url.port) : 80,
      path: `${url.pathname}${url.search}`,
      method: req.method ?? "GET",
      headers,
      lookup: makePinnedLookup(address) as never,
      agent: false,
      signal: req.signal,
    };
  }
  return {
    protocol: "https:",
    hostname: req.servername,
    // SNI só com nome (IP literal no SNI é proibido pela RFC 6066).
    servername: isIP(req.servername) ? undefined : req.servername,
    port: url.port ? Number(url.port) : 443,
    path: `${url.pathname}${url.search}`,
    method: req.method ?? "GET",
    headers,
    lookup: makePinnedLookup(address) as never,
    agent: false,
    signal: req.signal,
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
  };
}

export class UnsupportedEncodingError extends Error {
  constructor() {
    super("content-encoding não suportado");
    this.name = "UnsupportedEncodingError";
  }
}

/** Corpo decodificado pelo `content-encoding`; desconhecido lança. */
export function decodedBody(encodingHeader: string | undefined, res: Readable): AsyncIterable<Uint8Array> {
  const encoding = String(encodingHeader ?? "identity").toLowerCase().trim();
  if (encoding === "" || encoding === "identity") return res;
  let decoder: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress;
  if (encoding === "gzip" || encoding === "x-gzip") decoder = zlib.createGunzip();
  else if (encoding === "deflate") decoder = zlib.createInflate();
  else if (encoding === "br") decoder = zlib.createBrotliDecompress();
  else throw new UnsupportedEncodingError();
  // pipeline: erro em qualquer ponta destrói as duas e rejeita a leitura.
  return pipeline(res, decoder, () => {});
}

function nodeConnect(req: SafeFetchConnectRequest): Promise<SafeFetchRawResponse> {
  return new Promise((resolve, reject) => {
    const options = buildRequestOptions(req);
    const requestFn = options.protocol === "http:" ? http.request : https.request;
    const request = requestFn(options, (res) => {
      // Defesa extra: o socket tem de estar no IP validado.
      const remote = res.socket?.remoteAddress?.replace(/^::ffff:/, "");
      const expected = req.address.address.replace(/^::ffff:/, "");
      if (remote && remote !== expected) {
        request.destroy();
        reject(new Error("pinned address mismatch"));
        return;
      }
      let body: AsyncIterable<Uint8Array>;
      try {
        body = decodedBody(res.headers["content-encoding"] as string | undefined, res);
      } catch (e) {
        request.destroy();
        res.destroy();
        reject(e);
        return;
      }
      resolve({
        status: res.statusCode ?? 0,
        headers: flattenHeaders(res),
        body,
        cancel: () => {
          request.destroy();
          res.destroy();
        },
      });
    });
    request.on("error", reject);
    if (req.method === "POST") request.end(req.body ?? "");
    else request.end();
  });
}

export const nodeSafeFetchDeps: SafeFetchDeps = { resolve: nodeResolve, connect: nodeConnect };

// ---------------------------------------------------------------------------
// Costura de teste (só sob vitest). Em produção não há como trocar a rede.
// Os conectores falsos ficam em `safeFetchNode.test-helper.ts`.
// ---------------------------------------------------------------------------

let testDeps: SafeFetchDeps | null = null;

/**
 * Sob vitest SEM conector falso, nenhuma rede real: o DNS falha (DNS_FAILED) e
 * IP literal falha na conexão (NETWORK). Ex.: um teste que roda os jobs
 * agendados e acorda o worker de webhooks nunca faz POST de verdade.
 */
const offlineDeps: SafeFetchDeps = {
  resolve: async () => {
    throw new Error("rede desligada em teste");
  },
  connect: async () => {
    throw new Error("rede desligada em teste");
  },
};

export function setSafeFetchDepsForTests(deps: SafeFetchDeps | null): void {
  if (process.env.VITEST !== "true") throw new Error("somente em teste");
  testDeps = deps;
}

/**
 * Rede de teste que usa o `fetch` global (stubado pelo teste) e resolve todo
 * nome para `resolveTo` (público por padrão). Sem pinagem: só para teste.
 * Ligada pelo teste (`useFetchBackedSafeFetchForTests` em
 * `safeFetchNode.test-helper.ts`); o padrão sob vitest é `offlineDeps`.
 */
export function fetchBackedSafeFetchDeps(
  opts: { resolveTo?: string | ((host: string) => string[]); onConnect?: (req: SafeFetchConnectRequest) => void } = {}
): SafeFetchDeps {
  if (process.env.VITEST !== "true") throw new Error("somente em teste");
  return {
    resolve: async (host) => {
      const r = opts.resolveTo ?? "93.184.216.34";
      const list = typeof r === "function" ? r(host) : [r];
      return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    connect: async (req) => {
      opts.onConnect?.(req);
      const res = await fetch(req.url.toString(), {
        method: req.method ?? "GET",
        headers: req.headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
        signal: req.signal,
        redirect: "manual",
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      return {
        status: res.status,
        headers,
        body: (async function* () {
          if (buf.byteLength) yield buf;
        })(),
        cancel: () => {},
      };
    },
  };
}

function activeDeps(): SafeFetchDeps {
  if (testDeps) return testDeps;
  if (process.env.VITEST === "true") return offlineDeps;
  return nodeSafeFetchDeps;
}

/** Ponto de entrada das actions Node. Nunca lança. */
export function safeFetch(url: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  return safeFetchCore(url, opts, activeDeps());
}
