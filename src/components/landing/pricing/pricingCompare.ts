/**
 * Linhas da tabela "Compare os planos" (pura). Todo número sai de
 * `convex/lib/plans.ts` / `billingMath.ts`; dinheiro e contagens por `format.ts`.
 */
import { t } from "@lingui/core/macro";
import { annualMonthlyBrl, overageUnitCents } from "../../../../convex/lib/billingMath";
import {
  EXTRA_CHANNEL_BRL,
  GROUPS_ADDON_BRL,
  PLAN_KEYS,
  PLANS,
  type GatedModule,
  type PlanKey,
} from "../../../../convex/lib/plans";
import { PLAN_SUPPORT } from "./pricingCopy";
import { formatCount, formatMoney } from "@/lib/format";

export type CompareRow = {
  label: string;
  /** Uma célula por plano, na ordem de `PLAN_KEYS`. */
  cells: string[];
};

const brl0 = (v: number) => formatMoney(v, "BRL", { fractionDigits: 0 });
const brl2 = (v: number) => formatMoney(v, "BRL", { fractionDigits: 2 });

const includedLabel = () => t`Incluído`;
const notIncludedLabel = () => t`Não incluído`;

const perPlan = (fn: (k: PlanKey) => string) => PLAN_KEYS.map(fn);
const moduleCell = (m: GatedModule) => perPlan((k) => (PLANS[k].modules.includes(m) ? includedLabel() : notIncludedLabel()));

export function compareRows(): CompareRow[] {
  const e = PLANS.empresa;
  const precoEmpresa = brl0(e.monthlyBrl);
  const precoUnidade = brl0(e.perUnitBrl ?? 0);
  const contagemEmpresa = formatCount(e.aiAttendances);
  const contagemUnidade = formatCount(e.aiAttendancesPerUnit ?? 0);
  const precoExtra = brl0(EXTRA_CHANNEL_BRL);
  const precoAddon = brl0(GROUPS_ADDON_BRL);
  return [
    {
      label: t`Preço mensal`,
      cells: perPlan((k) =>
        k === "empresa"
          ? t`a partir de ${precoEmpresa} + ${precoUnidade} por unidade`
          : brl0(PLANS[k].monthlyBrl),
      ),
    },
    {
      label: t`No anual (por mês)`,
      cells: perPlan((k) => (k === "empresa" ? t`Contrato anual ou trimestral` : brl0(annualMonthlyBrl(k) ?? 0))),
    },
    { label: t`Usuários`, cells: perPlan(() => t`Ilimitados`) },
    {
      label: t`Pessoas atendidas pela IA por mês`,
      cells: perPlan((k) =>
        k === "empresa"
          ? t`${contagemEmpresa} + ${contagemUnidade} por unidade`
          : formatCount(PLANS[k].aiAttendances),
      ),
    },
    {
      label: t`Canais incluídos`,
      cells: perPlan((k) => {
        const c = PLANS[k].channels;
        return c === "perUnit" ? t`1 por unidade` : String(c);
      }),
    },
    {
      label: t`Canais extras (${precoExtra}/mês cada)`,
      cells: perPlan((k) => {
        const max = PLANS[k].maxExtraChannels;
        return max === null ? t`sem teto` : t`até ${max}`;
      }),
    },
    { label: t`Envios de campanha por mês`, cells: perPlan((k) => formatCount(PLANS[k].campaignSends)) },
    {
      label: t`Excedente (opcional, com teto)`,
      cells: perPlan((k) => {
        const precoExcedente = brl2(overageUnitCents(k, false) / 100);
        return t`${precoExcedente} por pessoa`;
      }),
    },
    {
      label: t`Excedente com chave de IA própria`,
      cells: perPlan((k) => {
        const c = PLANS[k].overageByoBrlCents;
        return c === null ? t`Não disponível` : brl2(c / 100);
      }),
    },
    {
      label: t`Atendente, Copiloto, áudio, imagem, follow-up, pedido de ajuda à equipe, avisos no celular`,
      cells: perPlan(() => includedLabel()),
    },
    {
      label: t`Painel da equipe: quem tem cliente esperando, tempo de resposta e ficha de cada pessoa`,
      cells: perPlan(() => includedLabel()),
    },
    {
      label: t`Grupos de WhatsApp`,
      cells: perPlan((k) => {
        if (PLANS[k].modules.includes("groups")) return includedLabel();
        const max = PLANS[k].groupsAddonMax;
        return max === undefined ? notIncludedLabel() : t`Add-on de ${precoAddon}/mês (até ${max} grupos com IA)`;
      }),
    },
    { label: t`Departamentos e filas`, cells: moduleCell("departments") },
    { label: t`Tradução automática`, cells: moduleCell("translation") },
    { label: t`API, webhooks e MCP`, cells: moduleCell("api") },
    { label: t`Relatórios por período e por campanha, com páginas e cartões montados por você`, cells: moduleCell("central") },
    { label: t`Várias unidades, com resultado e gasto em anúncios de cada uma`, cells: moduleCell("units") },
    { label: t`Exportação dos dados`, cells: perPlan(() => t`Sempre liberada`) },
    { label: t`Suporte`, cells: perPlan((k) => PLAN_SUPPORT[k]) },
  ];
}
