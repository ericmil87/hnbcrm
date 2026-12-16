import { describe, expect, it } from "vitest";
import {
  ADMIN_SEES_OPTIONS,
  MAX_BULK_IGNORE,
  PRIVATE_CONTACTS_COPY,
  WHO_CAN_OPTIONS,
  bulkCutText,
  bulkIgnoreModel,
  bulkIgnoreResultText,
  bulkIgnoreSummary,
  canOfferIgnore,
  canSubmitPhone,
  capBulkIgnore,
  contactsCountText,
  ignoreDialogModel,
  ignoreDialogTitle,
  ignoreWarnings,
  isPersonalPanelVisible,
  messagesBullet,
  personalPanelOffWithRows,
  showCarteiraHint,
  settingsAccess,
  sinceText,
  ignoredRowTitle,
  summaryRowModels,
  summaryTotalLine,
  totalIgnored,
  turnOffNeedsNotice,
  type IgnorePreview,
  type IgnoredSummaryRow,
} from "./privateContactsUi";
import { findBannedTerm } from "./vocab";

const preview = (over: Partial<IgnorePreview> = {}): IgnorePreview => ({
  allowed: true,
  alreadyIgnored: false,
  channelLabel: "WhatsApp ····5729",
  phoneLast4: "••• 4321",
  messageCount: 214,
  conversationsToDelete: 1,
  leadWillBeDeleted: false,
  contactWillBeDeleted: false,
  openDeal: null,
  aiHandled: false,
  campaignOrAdOrigin: false,
  conversationOnOtherNumber: false,
  mixedHistoryPossible: false,
  ...over,
});

describe("canOfferIgnore", () => {
  const ok = { moduleOn: true, channel: "whatsapp", isGroup: false, canReply: true };
  it.each([
    ["tudo certo", ok, true],
    ["módulo desligado", { ...ok, moduleOn: false }, false],
    ["grupo", { ...ok, isGroup: true }, false],
    ["Instagram", { ...ok, channel: "instagram" }, true],
    ["Messenger", { ...ok, channel: "messenger" }, true],
    ["Instagram em grupo", { ...ok, channel: "instagram", isGroup: true }, false],
    ["canal sem suporte", { ...ok, channel: "email" }, false],
    ["sem canal", { ...ok, channel: undefined }, false],
    ["sem inbox:reply", { ...ok, canReply: false }, false],
  ])("%s", (_name, args, expected) => {
    expect(canOfferIgnore(args)).toBe(expected);
  });
});

describe("isPersonalPanelVisible / personalPanelOffWithRows", () => {
  it("visível com o módulo ligado ou com linhas", () => {
    expect(isPersonalPanelVisible(true, false)).toBe(true);
    expect(isPersonalPanelVisible(false, true)).toBe(true);
    expect(isPersonalPanelVisible(false, false)).toBe(false);
  });
  it("avisa quando desligado com linhas", () => {
    const group = { channelConfigId: "c1", label: "x", isOwner: true, rows: [{ _id: "r1", phone: "5581999991234", setAt: 1 }] };
    expect(personalPanelOffWithRows(false, [group])).toBe(true);
    expect(personalPanelOffWithRows(true, [group])).toBe(false);
    expect(personalPanelOffWithRows(false, [{ ...group, rows: [] }])).toBe(false);
  });
});

describe("ignoreDialogTitle", () => {
  it("usa o nome, o final do telefone ou o genérico", () => {
    expect(ignoreDialogTitle("Marina")).toBe("Tirar Marina do CRM?");
    expect(ignoreDialogTitle("  ", "••• 4321")).toBe("Tirar o contato ••• 4321 do CRM?");
    expect(ignoreDialogTitle(null)).toBe("Tirar este contato do CRM?");
  });
});

describe("messagesBullet", () => {
  it.each([
    [214, 1, "Cerca de 214 mensagens e arquivos desta conversa serão apagados do CRM."],
    [1, 1, "Cerca de 1 mensagem e arquivos desta conversa serão apagados do CRM."],
    [1500, 2, "Cerca de 1.500 mensagens e arquivos de 2 conversas serão apagados do CRM."],
    [0, 0, PRIVATE_CONTACTS_COPY.oneNumberNothingToDelete],
  ])("%s mensagens em %s conversas", (n, c, text) => {
    expect(messagesBullet(n, c)).toBe(text);
  });
});

describe("ignoreWarnings", () => {
  it("nada quando nada é verdade", () => {
    expect(ignoreWarnings(preview())).toEqual([]);
  });
  it("cada aviso só quando verdadeiro, em ordem fixa", () => {
    const all = ignoreWarnings(
      preview({
        openDeal: { stageName: "Proposta enviada" },
        aiHandled: true,
        campaignOrAdOrigin: true,
        mixedHistoryPossible: true,
        conversationOnOtherNumber: true,
        leadWillBeDeleted: true,
        contactWillBeDeleted: true,
      })
    );
    expect(all).toHaveLength(7);
    expect(all[0]).toBe("Este contato tem um negócio em “Proposta enviada”. Ele sai do funil.");
    expect(all[1]).toBe("A IA estava atendendo esta conversa.");
    expect(all[2]).toBe("Este contato veio de campanha ou anúncio.");
    expect(all[3]).toMatch(/^Sem a Carteira por responsável/);
    expect(all[4]).toMatch(/^A conversa deste contato está hoje em outro número/);
  });
  it.each([
    ["aiHandled", { aiHandled: true }, "A IA estava atendendo esta conversa."],
    ["campaignOrAdOrigin", { campaignOrAdOrigin: true }, "Este contato veio de campanha ou anúncio."],
  ])("%s sozinho", (_n, over, text) => {
    expect(ignoreWarnings(preview(over))).toEqual([text]);
  });
});

describe("Instagram e Messenger", () => {
  const meta = (over: Partial<IgnorePreview> = {}) =>
    preview({ kind: "instagram", channelLabel: "Instagram", phoneLast4: "", ...over });
  it("título sem telefone nem '•••'", () => {
    const m = ignoreDialogModel(meta(), null);
    expect(m.title).toBe("Tirar este contato do CRM?");
    expect(JSON.stringify(m)).not.toContain("•••");
    expect(ignoreDialogModel(meta(), "Marina").title).toBe("Tirar Marina do CRM?");
  });
  it("linhas próprias do canal, sem a do WhatsApp do celular", () => {
    const m = ignoreDialogModel(meta(), "Marina");
    const text = m.bullets.join(" | ");
    expect(text).toContain("neste canal (Instagram) não entram mais aqui");
    expect(text).toContain("reconhecida pela conta dela neste canal");
    expect(text).toContain("No aplicativo do Instagram nada muda.");
    expect(text).not.toContain("No WhatsApp do seu celular");
    expect(ignoreDialogModel(meta({ kind: "messenger", channelLabel: "Messenger" }), null).bullets.join(" ")).toContain("No Messenger nada muda.");
  });
  it("já está fora: texto do canal", () => {
    expect(ignoreDialogModel(meta({ alreadyIgnored: true }), null).message).toBe("Este contato já está fora do CRM neste canal.");
  });
  it("WhatsApp (e prévia antiga sem kind) mantém o texto de sempre", () => {
    expect(ignoreDialogModel(preview({ kind: "whatsapp" }), "Marina").bullets).toContain("No WhatsApp do seu celular nada muda.");
    expect(ignoreDialogModel(preview(), "Marina").bullets).toContain("No WhatsApp do seu celular nada muda.");
  });
  it("lote misto fala dos aplicativos; só WhatsApp mantém a frase antiga", () => {
    const mixed = bulkIgnoreModel(bulkIgnoreSummary([preview(), meta()]));
    expect(mixed.bullets).toContain("Nos aplicativos do WhatsApp, do Instagram e do Messenger nada muda.");
    expect(bulkIgnoreModel(bulkIgnoreSummary([preview()])).bullets).toContain("No WhatsApp do seu celular nada muda.");
  });
  it("linha da lista pessoal e resumo do admin", () => {
    expect(ignoredRowTitle({ phone: "", displayLabel: "Contato do Instagram", kind: "instagram" })).toBe("Contato do Instagram");
    expect(ignoredRowTitle({ phone: "", kind: "messenger" })).toBe("Contato do Messenger");
    expect(ignoredRowTitle({ phone: "5581999991234", kind: "whatsapp" })).not.toBe("");
    const [row] = summaryRowModels([{ channelConfigId: "m", label: "Instagram", ownerNames: [], count: 2, kind: "instagram", last4: [] }], "countAndLast4");
    expect(row.note).toBe("Reconhecidos pela conta da pessoa no canal, sem telefone.");
    expect(row.last4).toEqual([]);
  });
});

describe("ajuda", () => {
  it("diz o que faz, que não desfaz e o que não dá para garantir", () => {
    const all = [...PRIVATE_CONTACTS_COPY.helpWhat, PRIVATE_CONTACTS_COPY.helpUndo, ...PRIVATE_CONTACTS_COPY.helpLimits].join(" ");
    for (const needle of ["Telegram", "e-mails", "webhooks", "Copiloto", "campanhas", "follow-up", "Carteira por responsável desligada", "WhatsApp do seu celular", "identidade dele"]) {
      expect(all).toContain(needle);
    }
    expect(PRIVATE_CONTACTS_COPY.helpUndo).toContain("o que foi apagado não volta");
  });
});

describe("ignoreDialogModel", () => {
  it("carregando", () => {
    const m = ignoreDialogModel(undefined, "Marina");
    expect(m.state).toBe("loading");
    expect(m.canConfirm).toBe(false);
  });
  it("null = não foi possível carregar", () => {
    const m = ignoreDialogModel(null, "Marina");
    expect(m).toMatchObject({ state: "unavailable", message: "Não foi possível carregar.", canConfirm: false });
  });
  it("recusado: só o motivo, sem contagens", () => {
    const m = ignoreDialogModel(preview({ allowed: false, refusal: "Você não pode tirar contatos do CRM neste número.", messageCount: 99 }), "Marina");
    expect(m).toMatchObject({ state: "refused", message: "Você não pode tirar contatos do CRM neste número.", canConfirm: false });
    expect(m.bullets).toEqual([]);
    expect(m.warnings).toEqual([]);
  });
  it("recusado sem texto cai no genérico", () => {
    expect(ignoreDialogModel(preview({ allowed: false }), "Marina").message).toBe("Não foi possível carregar.");
  });
  it("já fora do CRM", () => {
    const m = ignoreDialogModel(preview({ alreadyIgnored: true }), "Marina");
    expect(m).toMatchObject({ state: "already", message: PRIVATE_CONTACTS_COPY.alreadyIgnored, canConfirm: false });
  });
  it("pronto: três linhas e avisos", () => {
    const m = ignoreDialogModel(preview({ openDeal: { stageName: "Visita" } }), "Marina");
    expect(m.state).toBe("ready");
    expect(m.title).toBe("Tirar Marina do CRM?");
    expect(m.canConfirm).toBe(true);
    expect(m.bullets).toEqual([
      "Cerca de 214 mensagens e arquivos desta conversa serão apagados do CRM.",
      "Novas mensagens deste contato neste número (WhatsApp ····5729) não entram mais aqui.",
      "No WhatsApp do seu celular nada muda.",
      "O que já foi enviado para fora do CRM (avisos no Telegram, e-mails, integrações) não volta.",
    ]);
    expect(m.warnings).toEqual(["Este contato tem um negócio em “Visita”. Ele sai do funil."]);
  });
  it("sem conversa ainda (adicionar número): explica que não há o que apagar", () => {
    const m = ignoreDialogModel(preview({ conversationsToDelete: 0, messageCount: 0 }), null);
    expect(m.title).toBe("Tirar o contato ••• 4321 do CRM?");
    expect(m.bullets[0]).toBe(PRIVATE_CONTACTS_COPY.oneNumberNothingToDelete);
  });
});

describe("bulkIgnoreSummary / bulkIgnoreModel", () => {
  const refused = preview({ allowed: false, refusal: "Você não pode tirar contatos do CRM neste número." });
  const previews = [
    preview({ messageCount: 100, openDeal: { stageName: "A" } }),
    preview({ messageCount: 50, aiHandled: true, campaignOrAdOrigin: true }),
    preview({ alreadyIgnored: true }),
    refused,
    refused,
    null,
  ];
  it("soma só o que dá para aplicar e agrupa as recusas", () => {
    const s = bulkIgnoreSummary(previews);
    expect(s).toMatchObject({
      total: 6,
      eligible: 2,
      alreadyIgnored: 1,
      unavailable: 1,
      messageCount: 150,
      conversationsToDelete: 2,
      openDeals: 1,
      aiHandled: 1,
      campaignOrAdOrigin: 1,
    });
    expect(s.refusals).toEqual([{ text: "Você não pode tirar contatos do CRM neste número.", count: 2 }]);
  });
  it("modelo: um aceite, avisos e quem fica de fora", () => {
    const m = bulkIgnoreModel(bulkIgnoreSummary(previews));
    expect(m.title).toBe("Tirar 2 contatos do CRM?");
    expect(m.confirmLabel).toBe("Tirar 2 do CRM");
    expect(m.canConfirm).toBe(true);
    expect(m.bullets[0]).toBe("2 conversas serão apagadas do CRM, com cerca de 150 mensagens e os arquivos delas.");
    expect(m.warnings).toEqual([
      "1 contato tem negócio aberto. Ele sai do funil.",
      "A IA estava atendendo 1 conversa.",
      "1 contato veio de campanha ou anúncio.",
    ]);
    expect(m.skipped).toEqual([
      "2 conversas: Você não pode tirar contatos do CRM neste número.",
      "1 conversa já está fora do CRM neste número.",
      "1 conversa não pôde ser verificada.",
    ]);
  });
  it("nada elegível: sem botão destrutivo", () => {
    const m = bulkIgnoreModel(bulkIgnoreSummary([refused, null]));
    expect(m.canConfirm).toBe(false);
    expect(m.bullets).toEqual([]);
    expect(m.title).toBe(PRIVATE_CONTACTS_COPY.bulkTitle);
  });
  it("uma conversa só usa o rótulo simples", () => {
    expect(bulkIgnoreModel(bulkIgnoreSummary([preview()])).confirmLabel).toBe("Tirar do CRM");
  });
});

describe("bulkIgnoreResultText / capBulkIgnore", () => {
  it.each([
    [3, 0, "3 contatos tirados do CRM"],
    [1, 0, "1 contato tirado do CRM"],
    [2, 1, "2 contatos tirados do CRM. 1 não deu certo."],
    [1, 2, "1 contato tirado do CRM. 2 não deram certo."],
    [0, 1, "Não foi possível tirar o contato do CRM."],
    [0, 3, "Não foi possível tirar os 3 contatos do CRM."],
  ])("%s ok, %s falhas", (ok, failed, text) => {
    expect(bulkIgnoreResultText(ok, failed)).toBe(text);
  });
  it("corta no teto", () => {
    const ids = Array.from({ length: MAX_BULK_IGNORE + 7 }, (_, i) => i);
    const { ids: kept, cut } = capBulkIgnore(ids);
    expect(kept).toHaveLength(MAX_BULK_IGNORE);
    expect(cut).toBe(7);
    expect(capBulkIgnore([1, 2])).toEqual({ ids: [1, 2], cut: 0 });
    expect(bulkCutText(0)).toBeNull();
    expect(bulkCutText(1)).toBe("Só as 50 primeiras conversas da seleção entram neste lote. 1 fica para depois.");
    expect(bulkCutText(7)).toMatch(/7 ficam para depois/);
  });
});

describe("resumo do administrador", () => {
  const rows: IgnoredSummaryRow[] = [
    { channelConfigId: "a", label: "WhatsApp ····5729", ownerNames: ["Ana"], count: 12, last4: ["••• 1111", "••• 2222"] },
    { channelConfigId: "b", label: "Comercial", ownerNames: [], count: 1, last4: ["••• 8810"] },
    { channelConfigId: "c", label: "Vazio", ownerNames: ["Bruno", "Caio"], count: 0, last4: [] },
  ];
  it("totais e plural", () => {
    expect(totalIgnored(rows)).toBe(13);
    expect(contactsCountText(1)).toBe("1 contato");
    expect(contactsCountText(1200)).toBe("1.200 contatos");
    expect(summaryTotalLine(rows)).toBe("Hoje: 13 contatos fora do CRM em 2 números.");
    expect(summaryTotalLine([rows[1]])).toBe("Hoje: 1 contato fora do CRM em 1 número.");
    expect(summaryTotalLine([])).toBe(PRIVATE_CONTACTS_COPY.summaryEmpty);
  });
  it("com finais", () => {
    const m = summaryRowModels(rows, "countAndLast4");
    expect(m[0]).toEqual({ key: "a", note: null, heading: "Ana · WhatsApp ····5729", count: "12 contatos", last4: ["••• 1111", "••• 2222"] });
    expect(m[1].heading).toBe("Comercial");
    expect(m[2].heading).toBe("Bruno, Caio · Vazio");
  });
  it("só a quantidade: nunca repassa os finais, mesmo que venham", () => {
    const m = summaryRowModels(rows, "countOnly");
    expect(m.every((r) => r.last4.length === 0)).toBe(true);
  });
  it("dica da Carteira: só desligada e com 2+ números", () => {
    expect(showCarteiraHint(false, 2)).toBe(true);
    expect(showCarteiraHint(false, 1)).toBe(false);
    expect(showCarteiraHint(true, 3)).toBe(false);
  });
  it("aviso ao desligar só com contatos fora", () => {
    expect(turnOffNeedsNotice(0)).toBe(false);
    expect(turnOffNeedsNotice(3)).toBe(true);
  });
});

describe("lista pessoal", () => {
  it("data e telefone mínimo", () => {
    expect(sinceText(new Date(2026, 11, 15, 12).getTime())).toBe("desde 15/12/2026");
    expect(canSubmitPhone("(81) 9")).toBe(false);
    expect(canSubmitPhone("(81) 99999-1234")).toBe(true);
  });
});

describe("opções e vocabulário", () => {
  it("as três políticas e as duas visões, com o recomendado marcado", () => {
    expect(WHO_CAN_OPTIONS.map((o) => o.value)).toEqual(["owner", "anyAgent", "managers"]);
    expect(WHO_CAN_OPTIONS[0].hint).toBe("Recomendado");
    expect(ADMIN_SEES_OPTIONS.map((o) => o.value)).toEqual(["countAndLast4", "countOnly"]);
  });
  it("nenhum texto usa termo banido pelo vocabulário", () => {
    const texts: string[] = [
      ...Object.values(PRIVATE_CONTACTS_COPY).flat(),
      ...WHO_CAN_OPTIONS.flatMap((o) => [o.title, o.hint ?? ""]),
      ...ADMIN_SEES_OPTIONS.map((o) => o.title),
      ...ignoreWarnings(
        preview({
          openDeal: { stageName: "x" },
          aiHandled: true,
          campaignOrAdOrigin: true,
          mixedHistoryPossible: true,
          conversationOnOtherNumber: true,
          leadWillBeDeleted: true,
          contactWillBeDeleted: true,
        })
      ),
    ];
    for (const t of texts) expect(findBannedTerm(t), t).toBeNull();
  });
});

describe("settingsAccess", () => {
  it.each([
    ["com settings:view vê tudo", { canView: true, secao: "channels", personalVisible: false }, "full"],
    ["sem view abre só a lista pessoal", { canView: false, secao: "private-contacts", personalVisible: true }, "personalOnly"],
    ["sem view, outra seção", { canView: false, secao: "channels", personalVisible: true }, "denied"],
    ["sem view, sem seção", { canView: false, secao: null, personalVisible: true }, "denied"],
    ["sem view, painel invisível (módulo desligado, sem contatos)", { canView: false, secao: "private-contacts", personalVisible: false }, "denied"],
  ])("%s", (_n, args, expected) => {
    expect(settingsAccess(args)).toBe(expected);
  });
});
