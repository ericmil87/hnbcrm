import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CheckoutModalView, type CheckoutModalViewProps } from "./CheckoutModalView";
import { InvoicesCardView } from "./InvoicesCard";
import { EMPTY_CHECKOUT_FORM, applyPrefill, checkoutSummary, validateCheckoutForm } from "@/lib/checkoutForm";

const form = { ...EMPTY_CHECKOUT_FORM };

function props(over: Partial<CheckoutModalViewProps> = {}): CheckoutModalViewProps {
  return {
    open: true,
    onClose: () => {},
    form,
    onChange: () => {},
    errors: validateCheckoutForm(form),
    showErrors: false,
    summary: checkoutSummary({ plan: form.plan, cycle: form.cycle, groupsAddon: false, now: 1 }),
    summaryLines: [],
    refusal: null,
    summaryFromServer: false,
    summaryLoading: false,
    submitting: false,
    serverError: null,
    notice: null,
    priceNote: null,
    invoiceUrl: null,
    created: false,
    onSubmit: () => {},
    ...over,
  };
}

describe("CheckoutModalView", () => {
  it("planos do catálogo, Empresa com contato e nota do Asaas", () => {
    render(<CheckoutModalView {...props()} />);
    expect(screen.getByLabelText(/Essencial/).closest("label")?.textContent).toMatch(/R\$\s*197\/mês/);
    expect(screen.getByLabelText(/Profissional/).closest("label")?.textContent).toMatch(/R\$\s*497\/mês/);
    expect(screen.getByLabelText(/Escala/).closest("label")?.textContent).toMatch(/R\$\s*997\/mês/);
    expect(screen.queryByLabelText(/Empresa/)).toBeNull();
    expect(screen.getByText("fale com a gente").getAttribute("href")).toBe("mailto:contato@hnbcrm.com");
    expect(screen.getByText(/Pix, boleto ou cartão na página segura do Asaas/)).toBeTruthy();
    expect(screen.getByText(/INOVAWAY LTDA/)).toBeTruthy();
  });

  it("campos pré-preenchidos (editáveis) com máscara no CPF/CNPJ", () => {
    const prefilled = applyPrefill(form, { billingName: "Acme Ltda", billingEmail: "fin@acme.com.br", document: "11222333000181" });
    const onChange = vi.fn();
    render(<CheckoutModalView {...props({ form: prefilled, errors: validateCheckoutForm(prefilled), onChange })} />);
    expect((screen.getByLabelText("Nome ou razão social") as HTMLInputElement).value).toBe("Acme Ltda");
    expect((screen.getByLabelText("CPF ou CNPJ") as HTMLInputElement).value).toBe("11.222.333/0001-81");
    expect((screen.getByLabelText("E-mail financeiro") as HTMLInputElement).value).toBe("fin@acme.com.br");
    fireEvent.change(screen.getByLabelText("Nome ou razão social"), { target: { value: "Outro" } });
    expect(onChange).toHaveBeenCalledWith({ billingName: "Outro" });
  });

  it("add-on Grupos só aparece no Essencial", () => {
    const { rerender } = render(<CheckoutModalView {...props()} />);
    expect(screen.queryByText(/Add-on Grupos/)).toBeNull();
    rerender(<CheckoutModalView {...props({ form: { ...form, plan: "essencial" } })} />);
    expect(screen.getByText(/Add-on Grupos/)).toBeTruthy();
  });

  it("escolher plano e ciclo dispara onChange", () => {
    const onChange = vi.fn();
    render(<CheckoutModalView {...props({ onChange })} />);
    fireEvent.click(screen.getByLabelText(/Escala/));
    expect(onChange).toHaveBeenCalledWith({ plan: "escala" });
    fireEvent.click(screen.getByRole("radio", { name: /Anual/ }));
    expect(onChange).toHaveBeenCalledWith({ cycle: "yearly" });
  });

  it("CPF/CNPJ chega com máscara no onChange", () => {
    const onChange = vi.fn();
    render(<CheckoutModalView {...props({ onChange })} />);
    fireEvent.change(screen.getByLabelText("CPF ou CNPJ"), { target: { value: "52998224725" } });
    expect(onChange).toHaveBeenCalledWith({ document: "529.982.247-25" });
  });

  it("erros só depois da primeira tentativa; erro do servidor em alerta", () => {
    const { rerender } = render(<CheckoutModalView {...props()} />);
    expect(screen.queryByText(/CPF ou CNPJ inválido/)).toBeNull();
    rerender(<CheckoutModalView {...props({ showErrors: true, serverError: "A assinatura online ainda não está disponível." })} />);
    expect(screen.getByText(/CPF ou CNPJ inválido/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("ainda não está disponível");
  });

  it("o valor do resumo vem da prop (servidor), não do catálogo local", () => {
    const fromServer = { monthlyBrl: 345, listMonthlyBrl: 497, chargeBrl: 345, yearly: null, lockApplied: true };
    render(<CheckoutModalView {...props({ summary: fromServer, summaryFromServer: true })} />);
    expect(screen.getByText(/R\$\s*345/)).toBeTruthy();
    expect(screen.getByText("Valor calculado pelo servidor.")).toBeTruthy();
    expect(screen.getByText(/Preço combinado aplicado \(tabela: R\$\s*497/)).toBeTruthy();
  });

  it("linhas do servidor no resumo e recusa trava o envio", () => {
    const { rerender } = render(
      <CheckoutModalView
        {...props({
          summaryFromServer: true,
          summaryLines: [
            { id: "plan", label: "Plano Essencial", amountBrl: 197 },
            { id: "extra_channels", label: "Canais extras", amountBrl: 158 },
          ],
        })}
      />,
    );
    expect(screen.getByText("Canais extras")).toBeTruthy();
    expect(screen.getByText(/R\$\s*158\/mês/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ir para o pagamento" }).hasAttribute("disabled")).toBe(false);
    rerender(<CheckoutModalView {...props({ summary: null, refusal: "Sua conta já tem um plano ativo." })} />);
    expect(screen.getByText("Sua conta já tem um plano ativo.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ir para o pagamento" }).hasAttribute("disabled")).toBe(true);
  });

  it("enquanto consulta o servidor mostra Calculando… e não deixa pagar", () => {
    const { rerender } = render(<CheckoutModalView {...props({ summaryLoading: true })} />);
    expect(screen.getByText("Calculando…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ir para o pagamento" }).hasAttribute("disabled")).toBe(true);
    rerender(<CheckoutModalView {...props({ summaryLoading: false })} />);
    expect(screen.getByRole("button", { name: "Ir para o pagamento" }).hasAttribute("disabled")).toBe(false);
  });

  it("anual mostra o resumo com 2 meses grátis; enviar chama onSubmit", () => {
    const onSubmit = vi.fn();
    render(
      <CheckoutModalView
        {...props({
          form: { ...form, cycle: "yearly" },
          summary: checkoutSummary({ plan: "profissional", cycle: "yearly", groupsAddon: false, now: 1 }),
          onSubmit,
        })}
      />,
    );
    expect(screen.getByText(/paga 10 meses e usa 12 \(2 grátis\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ir para o pagamento" }));
    expect(onSubmit).toHaveBeenCalled();
  });

  it("pagamento em processamento aparece como aviso (status), não como erro", () => {
    render(<CheckoutModalView {...props({ notice: "Recebemos um pagamento e ele está sendo processado; aguarde alguns minutos." })} />);
    expect(screen.getByRole("status").textContent).toContain("está sendo processado");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("fatura criada com preço especial mostra a nota", () => {
    render(<CheckoutModalView {...props({ created: true, invoiceUrl: null, priceNote: "Preço especial da sua conta aplicado nesta fatura." })} />);
    expect(screen.getByText(/Preço especial da sua conta/)).toBeTruthy();
  });

  it("nota fiscal em nome do fornecedor do cadastro", () => {
    render(<CheckoutModalView {...props()} />);
    expect(screen.getByText(/nota fiscal sai em nome da INOVAWAY LTDA/)).toBeTruthy();
  });

  it("depois de criada: link clicável da fatura", () => {
    render(<CheckoutModalView {...props({ created: true, invoiceUrl: "https://www.asaas.com/i/abc" })} />);
    const a = screen.getByRole("link", { name: /Abrir fatura/ });
    expect(a.getAttribute("href")).toBe("https://www.asaas.com/i/abc");
    expect(a.getAttribute("target")).toBe("_blank");
  });
});

describe("InvoicesCardView", () => {
  it("vazio e carregando", () => {
    const { rerender } = render(<InvoicesCardView invoices={[]} />);
    expect(screen.getByText("Nenhuma fatura ainda.")).toBeTruthy();
    rerender(<InvoicesCardView invoices={undefined} />);
    expect(screen.getByText("Carregando…")).toBeTruthy();
  });

  it("lista com status traduzido e links", () => {
    render(
      <InvoicesCardView
        invoices={[
          { id: "1", description: "Plano Profissional", amountCents: 49700, dueDate: Date.UTC(2026, 10, 20, 12), status: "paid", invoiceUrl: "https://a/1", nfseNumber: "123", nfseUrl: "https://a/n" },
          { id: "2", description: "Plano Profissional", amountCents: 49700, dueDate: Date.UTC(2026, 11, 20, 12), status: "overdue", invoiceUrl: null, nfseNumber: null, nfseUrl: null },
        ]}
      />,
    );
    expect(screen.getByText("Paga")).toBeTruthy();
    expect(screen.getByText("Em atraso")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ver fatura" }).getAttribute("href")).toBe("https://a/1");
    expect(screen.getByRole("link", { name: /Nota fiscal 123/ }).getAttribute("href")).toBe("https://a/n");
    expect(screen.getAllByText(/R\$\s*497,00/).length).toBe(2);
  });
});

describe("InvoicesCardView: dia de calendário em UTC", () => {
  const prevTz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "America/Sao_Paulo";
  });
  afterAll(() => {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  });
  it("vencimento 2026-12-09T00:00Z aparece como 09/12/2026 (não 08/12) em São Paulo", () => {
    render(
      <InvoicesCardView
        invoices={[{ id: "1", description: "Plano Essencial", amountCents: 19700, dueDate: Date.UTC(2026, 11, 9), status: "pending", invoiceUrl: null, nfseNumber: null, nfseUrl: null }]}
      />,
    );
    expect(screen.getByText("Vencimento 09/12/2026")).toBeTruthy();
  });
});

describe("CheckoutModalView troca de plano no cartão", () => {
  it("rodapé fala do cartão cadastrado, não de Pix ou boleto", () => {
    const change = { currentPlan: "essencial" as const, currentCycle: "monthly" as const, effectiveAt: null, selectedKind: "upgrade" as const, paymentMethod: "card" as const };
    const { rerender } = render(<CheckoutModalView {...props({ change })} />);
    expect(screen.getByText("A cobrança é feita no cartão cadastrado.")).toBeTruthy();
    expect(screen.queryByText(/Pix, boleto ou cartão/)).toBeNull();
    rerender(<CheckoutModalView {...props({ change: { ...change, paymentMethod: "invoice" } })} />);
    expect(screen.getByText(/Pix, boleto ou cartão/)).toBeTruthy();
  });
});

describe("CheckoutModalView com cartão", () => {
  const cardProps = (over: Partial<CheckoutModalViewProps> = {}) =>
    props({ methods: { card: true, invoice: true }, firstChargeOn: "2026-12-14", inTrial: true, ...over });

  it("flag desligada ou sem methods: modal antigo, sem 'Como pagar'", () => {
    const { rerender } = render(<CheckoutModalView {...props()} />);
    expect(screen.queryByText("Como pagar")).toBeNull();
    expect(screen.getByRole("button", { name: "Ir para o pagamento" })).toBeTruthy();
    rerender(<CheckoutModalView {...props({ methods: { card: false, invoice: true } })} />);
    expect(screen.queryByText("Como pagar")).toBeNull();
    expect(screen.getByText(/Pix, boleto ou cartão na página segura do Asaas/)).toBeTruthy();
  });

  it("cartão pré-selecionado e dominante, com data da 1ª cobrança", () => {
    render(<CheckoutModalView {...cardProps()} />);
    const radio = screen.getByRole("radio", { name: /Cartão de crédito/ }) as HTMLInputElement;
    expect(radio.checked).toBe(true);
    expect(screen.getByText("Recomendado")).toBeTruthy();
    expect(screen.getByText(/Você paga hoje R\$\s*497 e o plano começa agora\. O teste grátis termina quando o pagamento for confirmado\./)).toBeTruthy();
    expect(screen.queryByText(/fim do teste/)).toBeNull();
    expect(screen.queryByText(/Remova o cartão antes/)).toBeNull();
    expect(screen.getByRole("button", { name: "Pagar no cartão" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /Pix ou boleto/ })).toBeNull();
  });

  it("mensal: Pix ou boleto só como link discreto que abre o aceite", () => {
    const onChange = vi.fn();
    const { rerender } = render(<CheckoutModalView {...cardProps({ onChange })} />);
    fireEvent.click(screen.getByRole("button", { name: /Pagar por Pix ou boleto/ }));
    expect(onChange).toHaveBeenCalledWith({ method: "invoice", manualPaymentAck: false });
    const invoiceForm = { ...form, method: "invoice" as const, manualPaymentAck: false };
    rerender(<CheckoutModalView {...cardProps({ form: invoiceForm, onChange })} />);
    expect(screen.getByText("Pix ou boleto no mensal")).toBeTruthy();
    expect(screen.getByText("Pix ou boleto no mensal").closest('[role="status"]')).toBeNull();
    const submit = screen.getByRole("button", { name: "Gerar fatura" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    rerender(<CheckoutModalView {...cardProps({ form: { ...invoiceForm, manualPaymentAck: true }, onChange })} />);
    expect((screen.getByRole("button", { name: "Gerar fatura" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Voltar ao cartão" }));
    expect(onChange).toHaveBeenCalledWith({ method: "card", manualPaymentAck: false });
  });

  it("anual: Pix ou boleto é uma 2ª opção normal, sem aceite", () => {
    const onChange = vi.fn();
    render(<CheckoutModalView {...cardProps({ form: { ...form, cycle: "yearly" }, onChange })} />);
    fireEvent.click(screen.getByRole("radio", { name: /Pix ou boleto · um pagamento por ano/ }));
    expect(onChange).toHaveBeenCalledWith({ method: "invoice" });
    expect(screen.queryByRole("button", { name: /Pagar por Pix ou boleto/ })).toBeNull();
  });

  it("depois de criada no cartão: link do Asaas; outro host não aparece", () => {
    const { rerender } = render(<CheckoutModalView {...cardProps({ created: true, checkoutUrl: "https://www.asaas.com/checkoutSession/show?id=1" })} />);
    expect(screen.getByRole("link", { name: /Abrir página de pagamento/ }).getAttribute("href")).toContain("asaas.com");
    rerender(<CheckoutModalView {...cardProps({ created: true, checkoutUrl: "https://evil.io/x" })} />);
    expect(screen.queryByRole("link", { name: /Abrir página de pagamento/ })).toBeNull();
  });
});

describe("CheckoutModalView: upgrade justo, canais e celular (atrás de props)", () => {
  const change = {
    currentPlan: "essencial" as const,
    currentCycle: "monthly" as const,
    effectiveAt: null,
    selectedKind: "upgrade" as const,
    paymentMethod: "card" as const,
  };
  const quote = {
    kind: "upgrade" as const,
    method: "card" as const,
    timing: "now" as const,
    prorataBrl: 150,
    daysRemaining: 12,
    cycleDays: 30,
    belowMinimum: false,
    nextChargeAt: "2026-12-20",
    newChargeBrl: 497,
    effectiveAt: null,
  };

  it("sem props novas: sem stepper nem celular (modal de hoje)", () => {
    render(<CheckoutModalView {...props()} />);
    expect(screen.queryByRole("group", { name: /Canais/ })).toBeNull();
    expect(screen.queryByLabelText("Celular (WhatsApp)")).toBeNull();
  });

  it("stepper de canais ligado: mais e menos um canal, com rótulos", () => {
    const onChange = vi.fn();
    render(<CheckoutModalView {...props({ features: { channelsStepper: true }, form: { ...form, plan: "essencial", extraChannels: 1 }, onChange })} />);
    expect(screen.getByRole("group", { name: /Canais \(números de WhatsApp, Instagram ou Messenger\)/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mais um canal" }));
    expect(onChange).toHaveBeenCalledWith({ extraChannels: 2, extraTouched: true });
    fireEvent.click(screen.getByRole("button", { name: "Menos um canal" }));
    expect(onChange).toHaveBeenCalledWith({ extraChannels: 0, extraTouched: true });
    expect(screen.getByText(/Grupos com IA \(\+ R\$\s*99\/mês\)/)).toBeTruthy();
  });

  it("stepper trava no teto do plano e no zero", () => {
    const { rerender } = render(<CheckoutModalView {...props({ features: { channelsStepper: true }, form: { ...form, plan: "essencial", extraChannels: 2 } })} />);
    expect((screen.getByRole("button", { name: "Mais um canal" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<CheckoutModalView {...props({ features: { channelsStepper: true }, form: { ...form, plan: "essencial", extraChannels: 0 } })} />);
    expect((screen.getByRole("button", { name: "Menos um canal" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("celular (WhatsApp) com máscara e erro obrigatório no cartão", () => {
    const onChange = vi.fn();
    render(<CheckoutModalView {...props({ methods: { card: true, invoice: true }, showErrors: true, onChange })} />);
    expect(screen.getByText(/Informe o celular com WhatsApp/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Celular (WhatsApp)"), { target: { value: "11912345678" } });
    expect(onChange).toHaveBeenCalledWith({ phone: "(11) 91234-5678" });
  });

  it("troca no cartão com cotação: paga hoje, botão com o valor", () => {
    render(<CheckoutModalView {...props({ change: { ...change, quote }, form: { ...form, plan: "profissional" } })} />);
    expect(screen.getByText(/Você paga hoje R\$\s*150,00, diferença proporcional aos 12 dias que faltam no ciclo/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Confirmar e pagar R\$\s*150,00/ })).toBeTruthy();
  });

  it("recusa do cartão: mensagem com Trocar cartão", () => {
    const onChangeCard = vi.fn();
    render(<CheckoutModalView {...props({ change: { ...change, declined: { amountBrl: 150 }, onChangeCard }, form: { ...form, plan: "profissional" } })} />);
    expect(screen.getByRole("alert").textContent).toMatch(/O cartão recusou a cobrança de R\$\s*150,00/);
    fireEvent.click(screen.getByRole("button", { name: "Trocar cartão" }));
    expect(onChangeCard).toHaveBeenCalled();
  });

  it("link dos Termos de uso em nova aba, com a frase da cobrança", () => {
    const { rerender } = render(<CheckoutModalView {...props()} />);
    const a = screen.getByRole("link", { name: "Termos de uso" });
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("href")).toBe("/termos");
    rerender(<CheckoutModalView {...props({ change: { ...change, selectedKind: "upgrade" as const }, form: { ...form, plan: "profissional" } })} />);
    expect(screen.getByRole("link", { name: "Termos de uso" }).getAttribute("href")).toBe("/termos#troca-de-plano");
    // Sem cobrança hoje (sem cotação): sem a frase da diferença proporcional.
    expect(screen.queryByText(/proporcional aos dias que faltam no ciclo/)).toBeNull();
    const quote = { kind: "upgrade" as const, method: "card" as const, timing: "now" as const, prorataBrl: 150, daysRemaining: 12, cycleDays: 30, belowMinimum: false, nextChargeAt: "2026-12-20", newChargeBrl: 497, effectiveAt: null };
    rerender(<CheckoutModalView {...props({ change: { ...change, quote }, form: { ...form, plan: "profissional" } })} />);
    expect(screen.getAllByText(/proporcional aos dias que faltam no ciclo/).length).toBeGreaterThan(0);
    rerender(<CheckoutModalView {...props({ change: { ...change, quote: { ...quote, belowMinimum: true, prorataBrl: 0 } }, form: { ...form, plan: "profissional" } })} />);
    expect(screen.queryByText(/A diferença é proporcional/)).toBeNull();
  });

  it("dica de plano mais barato só depois de mexer nos canais e nunca aponta para o plano atual", () => {
    const base = { features: { channelsStepper: true }, form: { ...form, plan: "escala" as const, extraChannels: 0 } };
    const { rerender } = render(<CheckoutModalView {...props(base)} />);
    expect(screen.queryByText(/comporta 6 canais/)).toBeNull();
    rerender(<CheckoutModalView {...props({ ...base, form: { ...base.form, extraTouched: true } })} />);
    expect(screen.getByText(/O plano Profissional comporta 6 canais/)).toBeTruthy();
    rerender(<CheckoutModalView {...props({ ...base, form: { ...base.form, extraTouched: true }, change: { ...change, currentPlan: "profissional" as const } })} />);
    expect(screen.queryByText(/O plano Profissional comporta/)).toBeNull();
  });

  it("trocar o plano preserva o total de canais", () => {
    const onChange = vi.fn();
    render(<CheckoutModalView {...props({ features: { channelsStepper: true }, form: { ...form, plan: "essencial", extraChannels: 2, extraTouched: true }, onChange })} />);
    fireEvent.click(screen.getByRole("radio", { name: /Escala/ }));
    expect(onChange).toHaveBeenCalledWith({ plan: "escala", extraChannels: 0 });
  });

  it("assinar: sem mexer no stepper, trocar de plano volta ao incluído; mexendo, preserva o total", () => {
    const onChange = vi.fn();
    const { rerender } = render(<CheckoutModalView {...props({ features: { channelsStepper: true }, form: { ...form, plan: "profissional", extraChannels: 2 }, onChange })} />);
    fireEvent.click(screen.getByRole("radio", { name: /Essencial/ }));
    expect(onChange).toHaveBeenLastCalledWith({ plan: "essencial", extraChannels: 0 });
    rerender(<CheckoutModalView {...props({ features: { channelsStepper: true }, form: { ...form, plan: "profissional", extraChannels: 3, extraTouched: true }, onChange })} />);
    fireEvent.click(screen.getByRole("radio", { name: /Essencial/ }));
    expect(onChange).toHaveBeenLastCalledWith({ plan: "essencial", extraChannels: 2 });
  });

  it("CEP incompleto mostra erro ao sair do campo; sem CEP não reserva espaço", () => {
    const addr = { postalCode: "0131", addressNumber: "", noNumber: false, complement: "", street: "", province: "" };
    render(<CheckoutModalView {...cardProps({ form: { ...form, address: addr } })} />);
    expect(screen.queryByText(/CEP inválido/)).toBeNull();
    fireEvent.blur(screen.getByLabelText("CEP"));
    expect(screen.getByText(/CEP inválido/)).toBeTruthy();
  });

  const cardProps = (over: Partial<CheckoutModalViewProps> = {}) =>
    props({ methods: { card: true, invoice: true }, firstChargeOn: "2026-12-14", inTrial: true, ...over });

  it("endereço de cobrança: só no cartão, com CEP, número, complemento e a linha de uso", () => {
    const onChange = vi.fn();
    const lookup = { cep: "01310100", phase: "done" as const, result: { status: "found" as const, postalCode: "01310100", street: "Avenida Paulista", province: "Bela Vista", city: "São Paulo", state: "SP", cityCode: null } };
    const addr = { postalCode: "01310-100", addressNumber: "", noNumber: false, complement: "", street: "", province: "" };
    const { rerender } = render(<CheckoutModalView {...cardProps({ form: { ...form, address: addr }, addressLookup: lookup, onChange })} />);
    expect(screen.getByText("Endereço de cobrança")).toBeTruthy();
    expect(screen.getByText(/você só digita o cartão/)).toBeTruthy();
    expect(screen.getByText("Avenida Paulista, Bela Vista — São Paulo/SP")).toBeTruthy();
    expect(screen.queryByLabelText("Rua")).toBeNull();
    fireEvent.change(screen.getByLabelText("CEP"), { target: { value: "20040020" } });
    expect(onChange).toHaveBeenCalledWith({ address: { ...addr, postalCode: "20040-020" } });
    fireEvent.click(screen.getByLabelText("Sem número"));
    expect(onChange).toHaveBeenCalledWith({ address: { ...addr, noNumber: true, addressNumber: "" } });
    rerender(<CheckoutModalView {...cardProps({ form: { ...form, method: "invoice" as const, manualPaymentAck: true, address: addr }, addressLookup: lookup })} />);
    expect(screen.queryByText("Endereço de cobrança")).toBeNull();
  });

  it("endereço: rua e bairro abrem quando faltam; CEP inexistente dá erro no campo", () => {
    const addr = { postalCode: "01310-100", addressNumber: "10", noNumber: false, complement: "", street: "", province: "" };
    const partial = { cep: "01310100", phase: "done" as const, result: { status: "found" as const, postalCode: "01310100", street: null, province: null, city: "São Paulo", state: "SP", cityCode: null } };
    const { rerender } = render(<CheckoutModalView {...cardProps({ form: { ...form, address: addr }, addressLookup: partial })} />);
    expect(screen.getByLabelText("Rua")).toBeTruthy();
    expect(screen.getByLabelText("Bairro")).toBeTruthy();
    const missing = { cep: "01310100", phase: "done" as const, result: { status: "not_found" as const } };
    rerender(<CheckoutModalView {...cardProps({ form: { ...form, address: addr }, addressLookup: missing })} />);
    expect(screen.getByText(/Não encontramos esse CEP/)).toBeTruthy();
    expect(screen.queryByLabelText("Rua")).toBeNull();
  });
});
