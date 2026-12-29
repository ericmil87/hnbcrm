import { i18n } from "@/i18n";
import { resolveLabels, type OrgLabels, type ResolvedLabels } from "../../convex/lib/orgLabels";

/** O recorte da organização (de `getUserOrganizations`) de onde saem as palavras da conta. */
export type OrgLabelsSource = {
  settings?: { labels?: OrgLabels };
  onboardingMeta?: { industry?: string };
};

/**
 * As palavras da conta no idioma da tela. Sem organização (ainda carregando) = padrão geral.
 * Ler dentro de componentes e funções, nunca no nível do módulo (o idioma ainda não está ativo).
 */
export function orgLabels(
  org: OrgLabelsSource | null | undefined,
  locale: string = i18n.locale,
): ResolvedLabels {
  return resolveLabels({ labels: org?.settings?.labels, industry: org?.onboardingMeta?.industry, locale });
}
