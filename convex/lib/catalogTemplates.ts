// Modelos do catálogo por ramo: só dado. Aplicar é `applyTemplate` (catalogFields.ts), que nunca apaga nada.
// A `key` de cada campo é estável: é por ela que reaplicar não duplica. Não renomeie.
import type { CatalogAvailability, CatalogFieldType, CatalogTemplate } from "./catalogTypes";
import type { SegmentKey } from "./onboardingTemplates";

export type TemplateField = {
  key: string;
  label: string;
  type: CatalogFieldType;
  options?: string[];
  unit?: string;
  filterable: boolean;
  aiVisible: boolean;
  required: boolean;
};

export type CatalogTemplateModel = {
  template: CatalogTemplate;
  name: string;
  itemLabels: { singular: string; plural: string };
  /** Rótulos dos estados de disponibilidade no ramo (para a tela; o servidor ainda não usa). */
  availabilityLabels: Record<CatalogAvailability, string>;
  enablesShop: boolean;
  fields: TemplateField[];
};

function field(
  key: string,
  label: string,
  type: CatalogFieldType,
  extra: { options?: string[]; unit?: string; filterable?: boolean } = {},
): TemplateField {
  return { key, label, type, filterable: false, aiVisible: true, required: false, ...extra };
}

const filterable = { filterable: true };
const money = { unit: "R$", filterable: true };

const availability = (
  available: string,
  unavailable: string,
  onRequest: string,
): Record<CatalogAvailability, string> => ({
  available,
  reserved: "Reservado",
  unavailable,
  on_request: onRequest,
});

const DEFAULT_AVAILABILITY = availability("Disponível", "Indisponível", "Sob consulta");

export const CATALOG_TEMPLATES: Record<CatalogTemplate, CatalogTemplateModel> = {
  imobiliaria: {
    template: "imobiliaria",
    name: "Imobiliária",
    itemLabels: { singular: "Imóvel", plural: "Imóveis" },
    availabilityLabels: availability("Disponível", "Vendido ou alugado", "Sob consulta"),
    enablesShop: false,
    fields: [
      field("finalidade", "Finalidade", "select", { options: ["Venda", "Aluguel"], ...filterable }),
      field("tipo", "Tipo", "select", {
        options: ["Apartamento", "Casa", "Terreno", "Comercial", "Outro"],
        ...filterable,
      }),
      field("bairro", "Bairro", "text", filterable),
      field("cidade", "Cidade", "text", filterable),
      field("quartos", "Quartos", "number", filterable),
      field("suites", "Suítes", "number", filterable),
      field("vagas", "Vagas", "number", filterable),
      field("area", "Área", "number", { unit: "m²", ...filterable }),
      field("condominio", "Condomínio", "number", money),
      field("iptu", "IPTU", "number", money),
      field("aceita_financiamento", "Aceita financiamento", "boolean", filterable),
    ],
  },
  clinica: {
    template: "clinica",
    name: "Clínica e saúde",
    itemLabels: { singular: "Procedimento", plural: "Procedimentos" },
    availabilityLabels: DEFAULT_AVAILABILITY,
    enablesShop: false,
    fields: [
      field("duracao", "Duração", "number", { unit: "min", ...filterable }),
      field("profissional", "Profissional", "text", filterable),
      field("preparo", "Preparo", "text"),
      // Texto: o sinal é ora percentual, ora valor fixo ("30%", "R$ 50").
      field("sinal", "Sinal exigido", "text"),
      field("sessoes", "Sessões do pacote", "number", filterable),
    ],
  },
  hospedagem: {
    template: "hospedagem",
    name: "Hospedagem",
    itemLabels: { singular: "Acomodação", plural: "Acomodações" },
    availabilityLabels: DEFAULT_AVAILABILITY,
    enablesShop: false,
    fields: [
      field("unidade", "Unidade ou hotel", "text", filterable),
      field("capacidade", "Capacidade", "number", { unit: "pessoas", ...filterable }),
      field("cafe_incluso", "Café incluso", "boolean", filterable),
      field("aceita_pet", "Aceita pet", "boolean", filterable),
      field("politica_cancelamento", "Política de cancelamento", "text"),
    ],
  },
  servicos: {
    template: "servicos",
    name: "Serviços",
    itemLabels: { singular: "Serviço", plural: "Serviços" },
    availabilityLabels: DEFAULT_AVAILABILITY,
    enablesShop: false,
    fields: [
      field("prazo_entrega", "Prazo de entrega", "text"),
      field("formato", "Formato", "select", { options: ["Remoto", "Presencial", "Híbrido"], ...filterable }),
      field("inclui", "O que inclui", "text"),
    ],
  },
  loja: {
    template: "loja",
    name: "Loja",
    itemLabels: { singular: "Produto", plural: "Produtos" },
    availabilityLabels: availability("Em estoque", "Esgotado", "Sob encomenda"),
    enablesShop: true,
    fields: [],
  },
  outro: {
    template: "outro",
    name: "Outro",
    // Igual ao padrão neutro: `applyTemplate` não grava, para não travar o nome de um modelo aplicado depois.
    itemLabels: { singular: "Item", plural: "Itens" },
    availabilityLabels: DEFAULT_AVAILABILITY,
    enablesShop: false,
    fields: [],
  },
};

/** Sugestão de modelo a partir do ramo escolhido no onboarding. */
export const TEMPLATE_BY_SEGMENT: Record<SegmentKey, CatalogTemplate> = {
  imobiliaria: "imobiliaria",
  saude: "clinica",
  servicos: "servicos",
  saas: "servicos",
  ecommerce: "loja",
  educacao: "outro",
  outro: "outro",
};
