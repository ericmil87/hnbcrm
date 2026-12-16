/**
 * Retry CURTO de uma mutation chamada de dentro de uma action agendada.
 *
 * Action agendada roda no máximo uma vez; se `ctx.runMutation` falhar por
 * conflito de escrita (OCC) depois dos retries internos do Convex, a mensagem
 * do cliente se perderia. Aqui repetimos dentro da MESMA action, com jitter, no
 * máximo 4 tentativas e ~2 s de espera no total: a mensagem recebida é gravada
 * com a hora do servidor, então um backoff longo (ou reagendar) inverteria a
 * ordem do thread e fecharia o turno do atendente IA pela metade.
 *
 * Seguro porque (1) mutation que falhou foi revertida e (2) as de ingest
 * deduplicam por `externalId` dentro da própria mutation.
 *
 * Kill switch (lido em runtime): `INGEST_RETRY=off` => uma tentativa só.
 * Não registre telefone, texto, e-mail, externalId completo nem payload no log.
 */
import { ConvexError } from "convex/values";

/** Faixas [min, max] em ms da espera ANTES da tentativa 2, 3 e 4. */
export const RETRY_DELAY_RANGES_MS: ReadonlyArray<readonly [number, number]> = [
  [100, 300],
  [250, 600],
  [500, 1000],
];
export const MAX_ATTEMPTS = RETRY_DELAY_RANGES_MS.length + 1;

/**
 * `ConvexError` é erro de negócio/validação (determinístico): repetir não
 * adianta. Numa action o erro chega reconstruído como `ConvexError` (syscall),
 * mas detectamos também pelo nome e pelo símbolo de identificação, para o caso
 * de duas cópias do pacote.
 */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof ConvexError) return false;
  if (typeof error === "object" && error !== null) {
    const e = error as { name?: unknown };
    if (e.name === "ConvexError") return false;
    if (Symbol.for("ConvexError") in error) return false;
  }
  return true;
}

export type RunWithRetryOptions = {
  /** Padrão: `isRetryableError`. */
  isRetryable?: (error: unknown) => boolean;
  /** Chamado antes de dormir, com o número da tentativa que acabou de falhar. */
  onRetry?: (attempt: number, error: unknown) => void;
  /** Injetáveis para teste. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

function retryDisabled(): boolean {
  return process.env.INGEST_RETRY === "off";
}

/** Log padrão de retry: só o nome curto da função e a tentativa. */
export function logIngestRetry(fn: string): (attempt: number) => void {
  return (attempt) => {
    console.warn(JSON.stringify({ event: "ingestRetry", fn, attempt }));
  };
}

export async function runWithRetry<T>(fn: () => Promise<T>, opts: RunWithRetryOptions = {}): Promise<T> {
  const isRetryable = opts.isRetryable ?? isRetryableError;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = opts.random ?? Math.random;
  const maxAttempts = retryDisabled() ? 1 : MAX_ATTEMPTS;

  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= maxAttempts || !isRetryable(error)) throw error;
      opts.onRetry?.(attempt, error);
      const [min, max] = RETRY_DELAY_RANGES_MS[attempt - 1];
      await sleep(Math.round(min + random() * (max - min)));
    }
  }
}
