/**
 * Trava anti duplo clique do checkout e do ciclo de vida (`orgSubscriptions.checkoutStartedAt`, 60 s).
 * Porta única dos chamadores: `withCheckoutLock` carimba (`internalBeginCheckout`) e, se a tentativa
 * FALHAR, solta o carimbo desta tentativa (`internalReleaseCheckout`), para o cliente poder tentar de
 * novo na hora (E2E 09/12: um 400 deixava "Já estamos criando a sua assinatura" por 60 s).
 *
 * A trava fica (60 s) só quando soltar pode duplicar cobrança:
 *  - resultado desconhecido: falha de rede/tempo esgotado (`AsaasError.status === 0`), 5xx ou resposta
 *    2xx ilegível (o Asaas pode ter criado);
 *  - limpeza que falhou: criamos algo no Asaas, a gravação falhou e o cancelamento também (`keepCheckoutLock`);
 *  - "pagamento em processamento" (`PAYMENT_BEING_PROCESSED`);
 *  - erro já convertido para `ConvexError` marcado com `keepCheckoutLock` (ex.: `checkoutErrorFor` de um
 *    resultado desconhecido, estorno sem resposta).
 * Sucesso: as mutations de gravação já limpam o carimbo (nada muda aqui).
 */
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { AsaasError } from "./asaasApi";

export const PAYMENT_BEING_PROCESSED = "Recebemos um pagamento e ele está sendo processado; aguarde alguns minutos.";

const KEEP = new WeakSet<object>();

/** Marca um erro (já convertido) como "resultado desconhecido": a trava não sai. Devolve o mesmo erro. */
export function keepCheckoutLock<E extends object>(err: E): E {
  KEEP.add(err);
  return err;
}

/**
 * Erro do Asaas cujo efeito não se sabe (pode ter criado/cobrado): sem resposta, 5xx (um 504 pode ter
 * criado a assinatura) ou 2xx ilegível. Só 4xx prova que nada foi feito.
 */
export function isOutcomeUnknown(e: unknown): boolean {
  return e instanceof AsaasError && (e.status === 0 || e.status >= 500 || (e.status >= 200 && e.status < 300));
}

/** `true` = a falha não deixou nada pela metade que um novo clique possa duplicar. Puro. */
export function shouldReleaseCheckoutLock(e: unknown): boolean {
  if (typeof e === "object" && e !== null && KEEP.has(e)) return false;
  if (isOutcomeUnknown(e)) return false;
  if (e instanceof ConvexError && e.data === PAYMENT_BEING_PROCESSED) return false;
  return true;
}

/**
 * Carimba a trava, roda o fluxo e, se ele lançar um erro "seguro" (`shouldReleaseCheckoutLock`), solta o
 * carimbo DESTA tentativa (outro carimbo, de outra aba, nunca é apagado). O erro original sempre propaga.
 */
export async function withCheckoutLock<T>(ctx: ActionCtx, organizationId: Id<"organizations">, run: () => Promise<T>): Promise<T> {
  const { startedAt } = await ctx.runMutation(internal.billingAsaas.internalBeginCheckout, { organizationId });
  try {
    return await run();
  } catch (e) {
    if (shouldReleaseCheckoutLock(e)) {
      try {
        await ctx.runMutation(internal.billingAsaas.internalReleaseCheckout, { organizationId, startedAt });
      } catch {
        // melhor esforço: no pior caso a trava vence sozinha em 60 s
      }
    }
    throw e;
  }
}
