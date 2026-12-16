/**
 * Conectores falsos do `safeFetch` para testes (não é módulo do Convex: o
 * nome tem dois pontos e fica fora do glob de módulos dos testes).
 */
import { fetchBackedSafeFetchDeps, setSafeFetchDepsForTests } from "./safeFetchNode";

export { fetchBackedSafeFetchDeps };

export function useFetchBackedSafeFetchForTests(opts?: Parameters<typeof fetchBackedSafeFetchDeps>[0]): void {
  setSafeFetchDepsForTests(fetchBackedSafeFetchDeps(opts));
}
