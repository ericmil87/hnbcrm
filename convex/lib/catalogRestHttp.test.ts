import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { catalogErrorStatus, isWriteConflict, restArchiveItem, restCreateItem, WRITE_CONFLICT_MESSAGE, type CatalogRestAuth } from "./catalogRestHttp";
import type { ActionCtx } from "../_generated/server";

const auth = { organizationId: "org", teamMemberId: "membro", permissions: {} } as unknown as CatalogRestAuth;
/** O texto que o Convex devolve quando esgota as tentativas dele. */
const conflict = () =>
  new Error('Documents read from or written to the "catalogTotals" table changed while this mutation was being run and on every subsequent retry. Another call changed the document with ID "abc123".');

function fakeCtx(failures: number, error: () => Error = conflict) {
  let calls = 0;
  const ctx = {
    runQuery: async () => ({ currentImageUrls: [] }),
    runMutation: async () => {
      if (calls++ < failures) throw error();
      return { itemId: "item" };
    },
  } as unknown as ActionCtx;
  return { ctx, calls: () => calls };
}

const settle = async <T,>(promise: Promise<T>) => {
  const done = promise.then((value) => ({ value, error: undefined }), (error: unknown) => ({ value: undefined, error }));
  await vi.runAllTimersAsync();
  return await done;
};

describe("gravações simultâneas pela API", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test("conflito de escrita é repetido até gravar", async () => {
    for (const run of [(ctx: ActionCtx) => restCreateItem(ctx, auth, { item: { name: "Curso" } }), (ctx: ActionCtx) => restArchiveItem(ctx, auth, { code: "A1" })]) {
      const fake = fakeCtx(3);
      const result = await settle(run(fake.ctx));
      expect(result.value).toMatchObject({ success: true, itemId: "item" });
      expect(fake.calls()).toBe(4);
    }
  });

  test("tentativas esgotadas: recusa 503 que se pode repetir, sem tabela nem id", async () => {
    const fake = fakeCtx(99);
    const { error } = await settle(restCreateItem(fake.ctx, auth, { item: { name: "Curso" } }));
    expect((error as ConvexError<string>).data).toBe(WRITE_CONFLICT_MESSAGE);
    expect(catalogErrorStatus(WRITE_CONFLICT_MESSAGE)).toBe(503);
    expect(fake.calls()).toBe(5);
  });

  test("o conflito é reconhecido como erro ou como texto, e só ele", () => {
    expect(isWriteConflict(conflict())).toBe(true);
    expect(isWriteConflict("OptimisticConcurrencyControlFailure")).toBe(true);
    expect(isWriteConflict(new Error("Invalid API key"))).toBe(false);
  });

  test("outra falha não é repetida", async () => {
    const fake = fakeCtx(99, () => new ConvexError("Já existe um item com este código"));
    const { error } = await settle(restCreateItem(fake.ctx, auth, { item: { name: "Curso" } }));
    expect((error as ConvexError<string>).data).toBe("Já existe um item com este código");
    expect(fake.calls()).toBe(1);
  });
});
