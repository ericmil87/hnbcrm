/**
 * Lado da action da descrição da assinatura (v0.84.1): relê a assinatura no Asaas e só faz o PUT
 * (`setSubscriptionDescription`, corpo = descrição + `updatePendingPayments:false`) quando a descrição está
 * vazia ou no formato antigo (`descriptionNeedsUpdate`): cobranças já geradas nunca são tocadas. Usado pelo sync best-effort (`billingAsaas.internalSyncSubscriptionDescription`) e
 * pela op de backfill (`opsBilling.internalAsaasBackfillSubscriptionDescriptions`). Só `lib/asaasApi.ts`
 * fala com o Asaas.
 */
import { AsaasError, getSubscription, setSubscriptionDescription } from "./asaasApi";
import { descriptionNeedsUpdate } from "./subscriptionDescription";

export type DescriptionSyncOutcome =
  /** PUT feito (ou, em dry run, seria feito). */
  | { outcome: "updated" | "would_update" }
  /** Já tem a descrição esperada. */
  | { outcome: "unchanged" }
  /** Assinatura apagada/inativa no Asaas: nada a fazer. */
  | { outcome: "inactive" }
  /** Falhou (GET ou PUT): só o status HTTP (0 = rede/desligada), nunca corpo. */
  | { outcome: "failed"; status: number };

export async function syncSubscriptionDescription(
  providerSubscriptionId: string,
  expected: string,
  opts: { dryRun: boolean }
): Promise<DescriptionSyncOutcome> {
  try {
    const current = await getSubscription(providerSubscriptionId);
    if (current.deleted === true || (current.status !== undefined && current.status !== "ACTIVE")) return { outcome: "inactive" };
    if (!descriptionNeedsUpdate(current.description, expected)) return { outcome: "unchanged" };
    if (opts.dryRun) return { outcome: "would_update" };
    await setSubscriptionDescription(providerSubscriptionId, expected);
    return { outcome: "updated" };
  } catch (e) {
    if (e instanceof AsaasError && e.status === 404) return { outcome: "inactive" };
    return { outcome: "failed", status: e instanceof AsaasError ? e.status : 0 };
  }
}
