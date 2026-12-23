/**
 * PORTA DE GRAVAÇÃO de `catalogItems` (guard: `catalogAvailabilityPort.test.ts`). Todo insert, `db.replace`, exclusão e
 * mudança de texto, `visible` ou escopo passa por aqui, para o vocabulário da busca e o total da organização
 * (`lib/catalogWords.ts`) e as opções de filtro (`lib/catalogFacets.ts`) mudarem na mesma transação, e para os webhooks `catalog.item.*` saírem
 * (`lib/catalogSideEffects.ts`). NÃO autoriza nada: quem chama já passou por `lib/catalogAccess.ts`.
 *
 *   const items = openItemWrites(ctx, organizationId);
 *   …await items.replace(current, next)…
 *   await items.flush(); // uma vez, no fim: sem isto o vocabulário não é gravado e nenhum evento sai
 *
 * Código: item de gestão nunca fica com o código automático puro (`auto:<nome>`), que diria aos outros que o nome existe;
 * criado ou movido para lá, ganha sufixo aleatório. De volta à equipe, mantém o que tem (o desfazer da importação devolve o
 * de antes, se livre). Código que muda, aqui ou na edição, muda junto nas combinações que o citam
 * (`lib/catalogPairingCodes.ts`): elas apontam para o item, e o código antigo pode passar a ser de outro.
 *
 * `importSummary` (planilha e o desfazer dela): no lugar dos eventos por item, um `catalog.items.imported` por transação.
 */
import { ConvexError } from "convex/values";
import type { WithoutSystemFields } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { autoCodeBase, typedAutoCode } from "./catalog";
import { freeAutoCode } from "./catalogAccess";
import { openFacetLedger, type FacetItem } from "./catalogFacets";
import { removeItemFlags } from "./catalogFlagOps";
import { openPairingCodes } from "./catalogPairingCodes";
import { deleteAttachments, deleteProductImages } from "./catalogImageOps";
import { visibilityOf } from "./catalogScope";
import { emitImportSummary, emitItemChange, emitItemRemoved } from "./catalogSideEffects";
import { MAX_ITEMS_PER_ORG } from "./catalogTypes";
import { openItemLedger, type CountableItem } from "./catalogWords";

type Item = Doc<"catalogItems">;
type NewItem = Omit<WithoutSystemFields<Item>, "countedAs">;

export const ITEM_LIMIT_REACHED = `O catálogo chegou ao limite de ${String(MAX_ITEMS_PER_ORG).replace(/(\d)(?=(\d{3})+$)/g, "$1.")} itens. Exclua itens para cadastrar outros.`;

export function openItemWrites(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  opts: { importSummary?: { runId?: Id<"catalogImportRuns"> } } = {},
) {
  const ledger = openItemLedger(ctx, organizationId);
  const facets = openFacetLedger(ctx, organizationId);
  const pairings = openPairingCodes(ctx, organizationId);
  const changes: { itemId: Id<"catalogItems">; before: Item | null; after: NewItem }[] = [];
  const removed: Item[] = [];
  type Counted = CountableItem & FacetItem;
  const track = (before: Counted | null, after: Counted | null) => {
    facets.change(before, after);
    return ledger.change(before, after);
  };
  const withOwnCode = async <T extends Pick<NewItem, "code" | "visibility">>(item: T): Promise<T> =>
    visibilityOf(item) !== "team" && typedAutoCode(item) && item.code === autoCodeBase(item.code)
      ? { ...item, code: await freeAutoCode(ctx, organizationId, item.code) }
      : item;
  return {
    /** Cabe mais um item, além de `extra` ainda não gravados (prévia da importação)? Quem já passou do teto só não cria. */
    async hasRoom(extra = 0): Promise<boolean> {
      return (await ledger.count()) + extra < MAX_ITEMS_PER_ORG;
    },

    async insert(input: NewItem): Promise<Id<"catalogItems">> {
      if ((await ledger.count()) >= MAX_ITEMS_PER_ORG) throw new ConvexError(ITEM_LIMIT_REACHED);
      const item = await withOwnCode(input);
      const itemId = await ctx.db.insert("catalogItems", { ...item, countedAs: track(null, item) });
      changes.push({ itemId, before: null, after: item });
      return itemId;
    },

    async replace(current: Item, wanted: NewItem): Promise<void> {
      const next = await withOwnCode(wanted);
      await ctx.db.replace(current._id, { ...next, countedAs: track(current, next) });
      pairings.renamed(current.code, next.code);
      changes.push({ itemId: current._id, before: current, after: next });
    },

    async patch(current: Item, patch: Partial<NewItem>): Promise<void> {
      const after = await withOwnCode({ ...current, ...patch });
      await ctx.db.patch(current._id, { ...patch, ...(after.code !== current.code ? { code: after.code } : {}), countedAs: track(current, after) });
      pairings.renamed(current.code, after.code);
      changes.push({ itemId: current._id, before: current, after });
    },

    /** O que é só do item sai junto. */
    async remove(item: Item): Promise<void> {
      await deleteProductImages(ctx, item.organizationId, item.imageFiles);
      await deleteAttachments(ctx, item.organizationId, item.attachments);
      await removeItemFlags(ctx, item._id);
      track(item, null);
      await ctx.db.delete(item._id);
      removed.push(item);
    },

    async flush(): Promise<void> {
      await ledger.flush();
      await facets.flush();
      await pairings.flush();
      const gone = removed.splice(0);
      const written = changes.splice(0);
      if (opts.importSummary) {
        await emitImportSummary(ctx, { organizationId, ...opts.importSummary, changes: written, removed: gone });
        return;
      }
      for (const item of gone) await emitItemRemoved(ctx, item);
      for (const change of written) await emitItemChange(ctx, { organizationId, ...change });
    },
  };
}
