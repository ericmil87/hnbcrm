/**
 * Leitura da auditoria (`auditLogs.ts`): quem pode ver cada registro do catálogo. A permissão `auditLogs: view` é da
 * organização inteira, mas o registro de um item leva nome, preço, campos e dono: só chega a quem veria o ITEM.
 *
 * | Registro | Quem vê |
 * |---|---|
 * | item que existe | quem o vê hoje (`canSeeItem`) |
 * | item excluído, lote, importação e o que não se reconhece | a gestão, com `catalog: view` |
 * | combinação, campo do ramo, característica do perfil | quem tem `catalog: view` (já lê as listas delas) |
 *
 * O registro escondido SOME da lista, e a leitura continua do último lido até completar a mesma janela: a página é a de
 * uma organização sem ele. Só ao bater no teto de leitura ela vem curta, com o ponto de onde a próxima continua. Sem
 * registro do catálogo na janela (é o caso de quem nunca usou o módulo), nenhuma leitura a mais.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { canSeeItem, canViewCatalog, loadCatalogViewer, restCatalogViewer, type CatalogMemberViewer } from "./catalogAccess";
import type { Permissions } from "./permissions";

type Log = Doc<"auditLogs">;
/** Posição no índice (`createdAt`, depois `_creationTime`): a leitura segue pelos registros estritamente mais antigos. */
export type LogPosition = { createdAt: number; creationTime: number };
/** A consulta de quem chama, do mais novo ao mais antigo; com `after`, a partir dali. */
type TakeLogs = (count: number, after?: LogPosition) => Promise<Log[]>;

/**
 * Tetos de UMA chamada, para caber com folga nos 16 MiB e nas 4.096 faixas de leitura de uma transação. Registro de
 * auditoria: ~1 KB (com antes e depois de um item, até uns 4 KB); item: ~2 KB (com descrição e variações cheias, uns
 * 15 KB). Típico: 1.200 × 1 KB + 300 × 2 KB ≈ 2 MB; tudo grande: 1.200 × 4 KB + 300 × 15 KB ≈ 9 MB. Faixas: ~300 itens
 * mais os lotes. A primeira janela (até 801 registros) cabe no teto.
 */
export const MAX_LOGS_READ = 1200;
export const MAX_ITEMS_CHECKED = 300;
/** Registros por lote depois da primeira janela. */
const MIN_BATCH = 100;

const isCatalogType = (entityType: string | undefined) => entityType !== undefined && entityType.startsWith("catalog");

/** Quem lê: a pessoa logada ou o membro da chave de API (com as permissões dela). */
export type AuditReader =
  | { member: Doc<"teamMembers"> }
  | { organizationId: Id<"organizations">; actorMemberId: Id<"teamMembers">; actorPermissions: Permissions };

export type ReadableLogs = {
  logs: Log[];
  /** O último registro julgado, legível ou não. */
  last: LogPosition | null;
  /** `window` = janela completa; `end` = acabaram os registros; `capped` = parou no teto, pode haver mais depois de `last`. */
  stop: "window" | "end" | "capped";
};

export const positionOf = (log: Pick<Log, "createdAt" | "_creationTime">): LogPosition => ({
  createdAt: log.createdAt,
  creationTime: log._creationTime,
});

/** Cursor de continuação (`createdAt|scan<_creationTime>`): a leitura recomeça no ponto exato, em vez de do topo. */
const SCAN_ID = /^scan(\d+)(?:x(\d+))?$/;
export const buildScanCursor = (at: LogPosition): string => `${at.createdAt}|scan${String(at.creationTime).replace(".", "x")}`;
export function parseScanCursor(cursor: { ts: number; id: string } | null): LogPosition | null {
  const m = cursor && SCAN_ID.exec(cursor.id);
  return m ? { createdAt: cursor.ts, creationTime: Number(m[2] ? `${m[1]}.${m[2]}` : m[1]) } : null;
}

/**
 * Os `window` registros mais novos (depois de `after`) que o leitor pode ver. `entityType` = o filtro pedido, para não
 * varrer à toa quem não vê o catálogo; `since` = data inicial pedida, abaixo da qual não há o que procurar.
 */
export async function takeReadableLogs(
  ctx: QueryCtx,
  reader: AuditReader,
  args: { window: number; entityType?: string; since?: number; after?: LogPosition; take: TakeLogs },
): Promise<ReadableLogs> {
  let loaded: CatalogMemberViewer | null = null;
  const loadViewer = async () =>
    (loaded ??= await ("member" in reader
      ? loadCatalogViewer(ctx, reader.member)
      : restCatalogViewer(ctx, reader.organizationId, reader.actorMemberId, reader.actorPermissions)));
  const verdicts = new Map<string, boolean>();

  /** `null` = o registro é de mais um item, e o teto de itens acabou. */
  const canRead = async (log: Log): Promise<boolean | null> => {
    if (!isCatalogType(log.entityType)) return true;
    const viewer = await loadViewer();
    if (!canViewCatalog(viewer)) return false;
    if (log.entityType !== "catalogItem") return true;
    const known = verdicts.get(log.entityId);
    if (known !== undefined) return known;
    if (verdicts.size >= MAX_ITEMS_CHECKED) return null;
    const itemId = ctx.db.normalizeId("catalogItems", log.entityId);
    const item = itemId && (await ctx.db.get(itemId));
    const verdict = item
      ? canSeeItem(viewer, item)
      : viewer.seesManagement || ctx.db.normalizeId("catalogPairings", log.entityId) !== null;
    verdicts.set(log.entityId, verdict);
    return verdict;
  };

  const logs: Log[] = [];
  let last = args.after ?? null;
  if (isCatalogType(args.entityType) && !canViewCatalog(await loadViewer())) return { logs, last, stop: "end" };
  for (let read = 0, size = args.window; ; ) {
    const batch = await args.take(size, last ?? undefined);
    read += batch.length;
    for (const log of batch) {
      const verdict = await canRead(log);
      if (verdict === null) return { logs, last, stop: "capped" };
      if (verdict) logs.push(log);
      last = positionOf(log);
      if (logs.length === args.window) return { logs, last, stop: "window" };
    }
    if (batch.length < size || (last && args.since !== undefined && last.createdAt < args.since)) return { logs, last, stop: "end" };
    if (read >= MAX_LOGS_READ) return { logs, last, stop: "capped" };
    size = Math.min(Math.max(args.window - logs.length, MIN_BATCH), MAX_LOGS_READ - read);
  }
}
