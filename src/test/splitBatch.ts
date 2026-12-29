import { ConvexError } from "convex/values";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cada conta de mentira tem o seu tipo de argumentos
type Args = Record<string, any>;

export const SPLIT_BATCH = "reports:getLeadSplits";

/**
 * Responde `reports.getLeadSplits` com as respostas de `reports:getLeadSplit` da conta de mentira, um pedido por vez:
 * os testes continuam descrevendo (e contando) recortes, viajem eles juntos ou não. Resposta que nunca chega em um
 * recorte segura o lote inteiro, como no servidor.
 */
export function answerSplitBatch(args: Args, one: (name: string, args: Args) => unknown): Promise<unknown> | unknown {
  const { requests, ...shared } = args as { requests: Args[] } & Args;
  const answers = requests.map((request) => {
    try {
      return one("reports:getLeadSplit", { ...shared, ...request });
    } catch (error) {
      return error;
    }
  });
  if (answers.some((a) => a === undefined)) return undefined;
  return Promise.all(
    answers.map(async (answer) => {
      try {
        const data = await answer;
        if (data instanceof Error) throw data;
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: error instanceof ConvexError ? String(error.data) : error instanceof Error ? error.message : String(error) };
      }
    })
  );
}
