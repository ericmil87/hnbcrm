import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { MemoryRouter } from "react-router";
import { TermsPage } from "./TermsPage";
import { PrivacyPage } from "./PrivacyPage";

function text(ui: React.ReactElement): string {
  const { container } = render(
    <HelmetProvider>
      <MemoryRouter>{ui}</MemoryRouter>
    </HelmetProvider>,
  );
  return container.textContent ?? "";
}

describe("TermsPage", () => {
  const t = text(<TermsPage />);

  it("sem beta gratuito nem licença MIT", () => {
    expect(t).not.toContain("Beta Aberto");
    expect(t).not.toContain("Beta");
    expect(t).not.toContain("licença MIT");
    expect(t).not.toContain("código aberto");
  });

  it("traz as cláusulas obrigatórias", () => {
    for (const needle of [
      "INOVAWAY LTDA",
      "CNPJ 18.652.375/0001-00",
      "contato@hnbcrm.com",
      "8 de dezembro de 2026",
      "cláusula 8.3",
      "a cobrança é feita na hora",
      "o teste termina e o plano pago começa naquele momento",
      "renovada automaticamente",
      "não recebe nem armazena",
      "Quando disponível, avisamos por e-mail",
      "diferença proporcional aos dias",
      "menor que R$ 5,00",
      "R$ 79 por mês cada",
      "R$ 99 por mês",
      "aceite pagar a fatura todo mês",
      "voltar do cartão para a fatura",
      "não podem ser desativados",
      "Não há renovação automática nem débito",
      "Atendimento IA",
      "O excedente só é cobrado se você o ligar",
      "30 dias do plano Profissional",
      "um teste por pessoa",
      "20 primeiros novos pagantes",
      "IPCA",
      "aviso de 30 dias",
      "modo só leitura",
      "Nunca apagamos dados",
      "continuam sendo gravadas",
      "sem multa",
      "sem devolução",
      "a partir da próxima renovação",
      "pelo painel",
      "fim do período já pago",
      "Reembolso de 7 dias",
      "reembolso é automático",
      "quando houver um único pagamento",
      "depois de uma troca de plano",
      "devolvemos o primeiro pagamento",
      "renovações não são reembolsáveis",
      "suboperadores",
      "Canal WhatsApp não oficial",
      "aceite ativo",
      "também por WhatsApp",
      "nunca como excedente",
      "Mudanças não materiais",
      "ao clicar em aceitar",
      "comporta até 2 canais extras",
      "foro",
    ]) {
      expect(t, needle).toContain(needle);
    }
  });

  it("sem cobrança no último dia do teste nem carência", () => {
    expect(t).not.toContain("último dia do teste");
    expect(t).not.toContain("carência");
  });

  it("franquias vêm do catálogo", () => {
    expect(t).toMatch(/Essencial: R\$\s*197 por mês, 1 canal, 300 atendimentos IA/);
    expect(t).toMatch(/Empresa: a partir de R\$\s*1\.490 mais R\$\s*390 por unidade/);
  });

  it("identifica o fornecedor completo (sem \"em atualização\")", () => {
    expect(t).toContain("Rua do Apolo, 161");
    expect(t).not.toContain("em atualização");
  });
});

describe("PrivacyPage", () => {
  const t = text(<PrivacyPage />);
  it("pagamento, contato comercial, retenção e encarregado", () => {
    for (const needle of ["Asaas", "legítimo interesse", "90 dias", "Encarregado", "privacidade@hnbcrm.com"]) {
      expect(t, needle).toContain(needle);
    }
  });
});

describe("páginas legais em português", () => {
  it("não mostram o aviso de tradução de cortesia", () => {
    expect(text(<TermsPage />)).not.toContain("tradução de cortesia");
    expect(text(<PrivacyPage />)).not.toContain("tradução de cortesia");
  });
});
