import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConvex } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { queryKey } from "@/lib/queryKey";

/**
 * Leituras pontuais (sem assinatura) de uma página de cartões: a foto da equipe é lida ao abrir, no
 * botão Atualizar e ao voltar para a aba depois de 15 min, nunca por intervalo. Cartões com a mesma
 * consulta e os mesmos argumentos fazem uma leitura só.
 */

/** O pedaço do `ConvexReactClient` usado aqui (os testes passam um falso). */
export interface CardQueryClient {
  query<Query extends FunctionReference<"query">>(
    query: Query,
    args: FunctionArgs<Query>
  ): Promise<FunctionReturnType<Query>>;
}

export const CARD_DATA_STALE_MS = 15 * 60_000;
const MINUTE = 60_000;
const roundedNow = () => Math.floor(Date.now() / MINUTE) * MINUTE;

export interface CardData {
  /** Instante da leitura, arredondado ao minuto: é o `now` das consultas (só muda em `refresh`). */
  now: number;
  /** Quando chegou a primeira resposta desde a última atualização ("Atualizado há X min"). */
  updatedAt: number | null;
  isRefreshing: boolean;
  refresh: () => void;
}

interface CardDataContextValue extends CardData {
  /** Muda quando há leitura a refazer. */
  epoch: number;
  read: (key: string, load: (client: CardQueryClient) => Promise<unknown>) => Promise<unknown>;
  /** `quiet`: releitura de fundo, sem girar o botão Atualizar; se falhar, vale a leitura anterior. */
  invalidate: (key: string, quiet?: boolean) => void;
  /** Alguém já leu esta chave desde o último Atualizar. */
  has: (key: string) => boolean;
}

const CardDataContext = createContext<CardDataContextValue | null>(null);

export interface CardDataProviderProps {
  children: ReactNode;
  /** Padrão: o cliente do `ConvexProvider`. */
  client?: CardQueryClient;
  /** Instante da foto de onde a pessoa veio (minuto cheio): a primeira leitura usa este `now`. */
  initialNow?: number | null;
}

export function CardDataProvider({ children, client, initialNow }: CardDataProviderProps) {
  const convex = useConvex() as CardQueryClient | undefined;
  const reader = client ?? convex;
  const cache = useRef(new Map<string, Promise<unknown>>());
  const [now, setNow] = useState(() => initialNow ?? roundedNow());
  const [epoch, setEpoch] = useState(0);
  const [pending, setPending] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const readSince = useRef<number | null>(null);
  if (readSince.current === null) readSince.current = Date.now();
  const awaitingStamp = useRef(true);
  /** Releituras de fundo pedidas, com a leitura que cada uma substitui. */
  const quietKeys = useRef(new Map<string, Promise<unknown> | undefined>());
  // Só `refresh` abre outra geração; a resposta de uma anterior não carimba "Atualizado".
  const generation = useRef(0);

  const read = useCallback(
    (key: string, load: (client: CardQueryClient) => Promise<unknown>) => {
      const cached = cache.current.get(key);
      if (cached) return cached;
      if (!reader) return Promise.reject(new Error("CardDataProvider without a Convex client"));
      const quiet = quietKeys.current.has(key);
      const before = quietKeys.current.get(key);
      quietKeys.current.delete(key);
      if (!quiet) setPending((n) => n + 1);
      const startedIn = generation.current;
      const request = load(reader)
        .then((data) => {
          if (awaitingStamp.current && startedIn === generation.current) {
            awaitingStamp.current = false;
            setUpdatedAt(Date.now());
          }
          return data;
        })
        .catch((error: unknown) => {
          if (before) return before;
          throw error;
        })
        .finally(() => {
          if (!quiet) setPending((n) => n - 1);
        });
      cache.current.set(key, request);
      return request;
    },
    [reader]
  );

  const invalidate = useCallback((key: string, quiet = false) => {
    if (quiet) quietKeys.current.set(key, cache.current.get(key));
    cache.current.delete(key);
    setEpoch((e) => e + 1);
  }, []);

  const has = useCallback((key: string) => cache.current.has(key), []);

  const refresh = useCallback(() => {
    cache.current.clear();
    quietKeys.current.clear();
    generation.current += 1;
    readSince.current = Date.now();
    awaitingStamp.current = true;
    setNow(roundedNow());
    setEpoch((e) => e + 1);
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - (readSince.current ?? 0) >= CARD_DATA_STALE_MS) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const value = useMemo<CardDataContextValue>(
    () => ({ now, updatedAt, isRefreshing: pending > 0, refresh, epoch, read, invalidate, has }),
    [now, updatedAt, pending, refresh, epoch, read, invalidate, has]
  );
  return <CardDataContext.Provider value={value}>{children}</CardDataContext.Provider>;
}

function useCardDataContext(): CardDataContextValue {
  const context = useContext(CardDataContext);
  if (!context) throw new Error("useCardData must be used inside CardDataProvider");
  return context;
}

/** `now`, "atualizado há" e o botão Atualizar da página. */
export function useCardData(): CardData {
  const { now, updatedAt, isRefreshing, refresh } = useCardDataContext();
  return { now, updatedAt, isRefreshing, refresh };
}

/**
 * Relê em segundo plano uma leitura que OUTROS cartões da página usam, depois de uma ação que muda o número deles
 * (concluir uma tarefa, por exemplo). Só refaz o que alguém já leu; o cartão mantém o número anterior até o novo
 * chegar, o botão Atualizar não gira e, se a releitura falhar, vale a anterior.
 */
export function useCardReread(): <Query extends FunctionReference<"query">>(query: Query, args: FunctionArgs<Query>) => void {
  const { invalidate, has } = useCardDataContext();
  return useCallback(
    (query, args) => {
      const key = queryKey(query, args);
      if (has(key)) invalidate(key, true);
    },
    [invalidate, has]
  );
}

export interface CardQueryResult<T> {
  /** Mantém o dado anterior enquanto só se atualiza; some quando os argumentos mudam. */
  data: T | undefined;
  /** O `now` com que `data` foi lido: durante o Atualizar, o da página já é outro. */
  readNow: number | undefined;
  status: "loading" | "ready" | "error";
  error: Error | null;
  /** Refaz esta leitura para todos os cartões que a usam. */
  retry: () => void;
}

/**
 * Leitura compartilhada de um cartão. Passe o `now` de `useCardData()` quando a consulta pedir.
 * `everyMs` relê de tempos em tempos com a aba do navegador visível: só para leitura pequena (o dia
 * de hoje), num cartão só; a foto da equipe nunca é lida por intervalo.
 * `load` troca o caminho da leitura (um lote, por exemplo) sem mudar a chave: para o cartão, e para quem divide a
 * leitura com ele, continua sendo esta consulta com estes argumentos.
 */
export function useCardQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
  {
    everyMs,
    load,
  }: { everyMs?: number; load?: (client: CardQueryClient, args: FunctionArgs<Query>) => Promise<FunctionReturnType<Query>> } = {}
): CardQueryResult<FunctionReturnType<Query>> {
  const { read, invalidate, epoch } = useCardDataContext();
  const key = args === "skip" ? null : queryKey(query, args);
  // Sem o `now` nem o `asOf` (que anda com ele): a mesma leitura em outro instante. Por isso um mesmo hook não
  // pode alternar entre `asOf` definido e ausente: são números diferentes, e o de antes ficaria na tela.
  const identity = args === "skip" ? null : queryKey(query, { ...args, now: undefined, asOf: undefined });
  const [state, setState] = useState<{ identity: string | null; data?: FunctionReturnType<Query>; readNow?: number; error: Error | null }>({
    identity: null,
    error: null,
  });
  // Os argumentos entram pela chave: o objeto muda a cada render.
  const latest = useRef({ query, args, load });
  latest.current = { query, args, load };

  useEffect(() => {
    const { query: ref, args: current, load: via } = latest.current;
    if (key === null || current === "skip") return;
    let active = true;
    read(key, (client) => (via ? via(client, current) : client.query(ref, current))).then(
      (data) => {
        if (active) setState({ identity, data: data as FunctionReturnType<Query>, readNow: (current as { now?: number }).now, error: null });
      },
      (error: unknown) => {
        if (active) setState({ identity, error: error instanceof Error ? error : new Error(String(error)) });
      }
    );
    return () => {
      active = false;
    };
  }, [key, identity, epoch, read]);

  useEffect(() => {
    if (!everyMs || key === null) return;
    let last = Date.now();
    const reread = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < everyMs - 1000) return;
      last = Date.now();
      invalidate(key, true);
    };
    const timer = setInterval(reread, everyMs);
    document.addEventListener("visibilitychange", reread);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", reread);
    };
  }, [everyMs, key, invalidate]);

  const retry = useCallback(() => {
    if (key === null) return;
    setState({ identity: null, error: null });
    invalidate(key);
  }, [key, invalidate]);

  const current = identity !== null && state.identity === identity;
  const error = current ? state.error : null;
  const data = current ? state.data : undefined;
  return { data, readNow: current ? state.readNow : undefined, error, retry, status: error ? "error" : data === undefined ? "loading" : "ready" };
}
