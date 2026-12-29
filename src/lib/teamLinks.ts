/**
 * Endereços da ficha e da lista por trás de um número. Porta única: Painel, Relatórios e telas de equipe
 * montam o link aqui.
 *
 * Passe sempre o `now` com que o número foi lido: a tela aberta lê com o mesmo instante e bate com ele.
 */
import { SNAPSHOT_PARAM, type ListBucket } from "./teamSnapshotView";
import { choiceParams, RANGE_PARAMS, type PeriodBucket, type PeriodChoice, type PeriodRange } from "./teamPeriodView";
import { TAB_ROUTES } from "./routes";

const withQuery = (path: string, params: URLSearchParams) => {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
};

/** O campo e o grupo da lista `balde=field`. */
export const FIELD_PARAMS = { key: "campo", group: "opcao" } as const;

/** Os números da equipe: "Agora" e "No período". */
export const teamNumbersPath = `${TAB_ROUTES.team}/agora`;

/** Ficha da pessoa. `period` escolhe o que os blocos "no período" mostram ao abrir. */
export function memberSheetPath(memberId: string, { now, period }: { now?: number; period?: PeriodChoice } = {}): string {
  const params = new URLSearchParams(period && choiceParams(period));
  if (now !== undefined) params.set(SNAPSHOT_PARAM, String(now));
  return withQuery(`${TAB_ROUTES.team}/${memberId}`, params);
}

export type MemberListPathOptions =
  | {
      bucket: ListBucket;
      /** Com `stage`. */
      stageId?: string;
      /** Com `field`: o campo e a chave do grupo que vieram de `team.getMemberFields`. */
      fieldKey?: string;
      fieldGroup?: string;
      now?: number;
      period?: undefined;
    }
  | {
      bucket: PeriodBucket;
      now?: number;
      /**
       * Os mesmos dias do número. `from`: "team" quando ele está na tabela da equipe, "member" (padrão) na ficha;
       * as duas leituras têm tetos diferentes.
       */
      period: PeriodRange & { from?: "team" | "member" };
      stageId?: undefined;
      fieldKey?: undefined;
      fieldGroup?: undefined;
    };

/**
 * Lista. `memberKey`: id da pessoa ou "all", "none", "shared"; e ainda "ai" na foto de agora, "device" no período.
 * Sem `period`, o balde é o da foto (`getMemberLeads`/`getMemberTasks`); com ele, o de `getPeriodLeads`.
 */
export function memberListPath(memberKey: string, { bucket, stageId, fieldKey, fieldGroup, now, period }: MemberListPathOptions): string {
  const params = new URLSearchParams({ balde: bucket });
  if (stageId) params.set("etapa", stageId);
  if (fieldKey && fieldGroup) {
    params.set(FIELD_PARAMS.key, fieldKey);
    params.set(FIELD_PARAMS.group, fieldGroup);
  }
  if (period) {
    params.set(RANGE_PARAMS.from, period.fromDay);
    params.set(RANGE_PARAMS.to, period.toDay);
    if (period.from === "team") params.set(RANGE_PARAMS.source, "equipe");
  }
  if (now !== undefined) params.set(SNAPSHOT_PARAM, String(now));
  return withQuery(`${TAB_ROUTES.team}/${memberKey}/lista`, params);
}
