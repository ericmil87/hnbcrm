// Copy and pure rules of the module release controls in /admin (the "Módulos" page and the company card).
// Who decides is the backend (`convex/lib/catalogRelease.ts`); here there is only text and which actions to offer.
import { t } from "@lingui/core/macro";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { defineCopy } from "@/i18n/defineCopy";
import type { api } from "../../convex/_generated/api";

// Derived from the public API: a file outside the catalog imports no catalog code, not even types (`catalogSeams.test.ts`).
export type ModuleReleaseMode = FunctionReturnType<typeof api.platformModules.getModuleReleases>["modules"][number]["mode"];
export type ModuleReleaseState = FunctionArgs<typeof api.platformModules.setOrgModuleRelease>["state"];

export const MODE_ORDER: ReadonlyArray<ModuleReleaseMode> = ["closed", "selected", "all"];

export const MODE_COPY = defineCopy(() => ({
  closed: {
    label: t`Fechado`,
    help: t`Nenhuma empresa consegue ligar o módulo.`,
    consequence: t`Daqui em diante, nenhuma empresa vai conseguir ligar o módulo, nem as liberadas.`,
  },
  selected: {
    label: t`Empresas escolhidas`,
    help: t`Só as empresas que você liberar, uma a uma.`,
    consequence: t`Daqui em diante, só as empresas liberadas vão conseguir ligar o módulo.`,
  },
  all: {
    label: t`Todas as empresas`,
    help: t`Qualquer empresa pode ligar em Configurações. Para quem não ligar, nada muda.`,
    consequence: t`Toda empresa que não estiver bloqueada vai poder ligar o módulo em Configurações.`,
  },
}));

export const KEEPS_USING_NOTE = defineCopy(() => ({ text: t`Quem já usa o módulo continua usando.` }));

export const STATE_LABELS = defineCopy<Record<ModuleReleaseState, string>>(() => ({
  released: t`Liberada`,
  blocked: t`Bloqueada`,
  default: t`Segue o modo geral`,
}));

/** Company actions, each named after the state it writes. Only the ones that change something are offered. */
export function releaseActionsFor(state: ModuleReleaseState): ModuleReleaseState[] {
  const all: ModuleReleaseState[] = ["released", "blocked", "default"];
  return all.filter((target) => target !== state);
}

export const RELEASE_ACTION_COPY = defineCopy(() => ({
  released: { button: t`Liberar`, title: t`Liberar o catálogo`, done: t`Catálogo liberado para a empresa` },
  blocked: { button: t`Bloquear`, title: t`Bloquear o catálogo`, done: t`Catálogo bloqueado para a empresa` },
  default: { button: t`Voltar ao modo geral`, title: t`Voltar ao modo geral`, done: t`A empresa voltou a seguir o modo geral` },
}));

/**
 * One sentence of consequence for the confirmation of a company action. With the module already on, releasing or going
 * back to the global mode only decides whether the company can turn it on again after turning it off.
 */
export function releaseConsequence(target: ModuleReleaseState, mode: ModuleReleaseMode, moduleEnabled: boolean): string {
  const modeLabel = MODE_COPY[mode].label;
  if (target === "blocked") return t`A empresa não vai conseguir ligar o catálogo, qualquer que seja o modo geral.`;
  if (target === "released") {
    if (moduleEnabled) {
      return mode === "closed"
        ? t`O catálogo já está ligado. A liberação fica registrada, mas o modo geral está em Fechado: se a empresa desligar, só consegue ligar de novo quando o modo mudar.`
        : t`O catálogo já está ligado. A liberação garante que a empresa consiga ligar de novo se desligar.`;
    }
    return mode === "closed"
      ? t`A liberação fica registrada, mas o modo geral está em Fechado: a empresa só consegue ligar quando o modo mudar.`
      : t`A empresa vai poder ligar o catálogo em Configurações.`;
  }
  if (moduleEnabled) {
    return mode === "all"
      ? t`A empresa passa a seguir o modo geral (${modeLabel}). Se desligar o catálogo, consegue ligar de novo.`
      : t`A empresa passa a seguir o modo geral (${modeLabel}). Se desligar o catálogo, não consegue ligar de novo.`;
  }
  return mode === "all"
    ? t`A empresa passa a seguir o modo geral (${modeLabel}) e vai poder ligar o catálogo.`
    : t`A empresa passa a seguir o modo geral (${modeLabel}) e não vai conseguir ligar o catálogo.`;
}

export interface ModuleCounts {
  organizations: number;
  enabled: number;
  released: number;
  blocked: number;
}

export function moduleCountsText({ organizations, enabled, released, blocked }: ModuleCounts): string {
  return [
    organizations === 1 ? t`${organizations} empresa` : t`${organizations} empresas`,
    t`${enabled} com o módulo ligado`,
    released === 1 ? t`${released} liberada` : t`${released} liberadas`,
    blocked === 1 ? t`${blocked} bloqueada` : t`${blocked} bloqueadas`,
  ].join(" · ");
}
