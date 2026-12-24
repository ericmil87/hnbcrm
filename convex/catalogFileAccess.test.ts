// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Arquivo de item do catálogo fora do catálogo (`lib/catalogFileAccess.ts`): quem vê o item lê e usa; quem não vê recebe a
 * resposta de um arquivo que não existe. As tentativas de fora por `files.*`, mensagem e lead estão em `catalogLeakHunt*`.
 */
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CATALOG_FILE_NOT_DELETABLE } from "./lib/catalogFileAccess";
import { manualAvatarFields, takePhotoFile } from "./lib/contactAvatarOps";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { DAY, NOW, refusal, scenario, useLeakHuntClock, type Person, type Scenario } from "./catalogLeakHuntSetup.test";

useLeakHuntClock();

/** A Paula passa a mexer em campanha e publicação, sem virar gestão. */
async function letPaulaCampaign(s: Scenario) {
  await s.t.run(async (ctx) => {
    const paula = (await ctx.db.get(s.people.paula.memberId))!;
    await ctx.db.patch(paula._id, { permissions: { ...DEFAULT_PERMISSIONS.agent, ...paula.permissions, campaigns: "full" } as never });
  });
}

/** Número conectado pela ponte, com uma sala acompanhada. */
const bridge = (s: Scenario) =>
  s.t.run(async (ctx) => {
    const at = { createdAt: NOW, updatedAt: NOW };
    const channelConfigId = await ctx.db.insert("channelConfigs", {
      organizationId: s.organizationId, channel: "whatsapp", provider: "bridge", displayName: "Ponte", bridgeBaseUrl: "https://ponte.exemplo.test", bridgeInstanceId: "i1", bridgeSessionState: "connected", bridgeGroupsEnabled: true, status: "active", ...at,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, channel: "whatsapp", channelConfigId, kind: "group", externalChatId: "120363111@g.us", status: "active", messageCount: 0, ...at,
    });
    const groupChatId = await ctx.db.insert("groupChats", {
      organizationId: s.organizationId, channelConfigId, conversationId, jid: "120363111@g.us", subject: "Clientes", monitored: true, monitoredSince: NOW, ...at,
    });
    await ctx.db.patch(conversationId, { groupChatId });
    return { channelConfigId, groupChatId };
  });

describe("quem vê o item", () => {
  test.each(["ana", "gil", "bia"] as const)("%s lê a foto e o anexo pelo id, e não os apaga por fora da ficha", async (who) => {
    const s = await scenario();
    for (const { fileId, url } of [s.photo, s.attachment]) {
      expect(await s.as(who).query(api.files.getFile, { fileId })).toMatchObject({ _id: fileId, url });
      expect(await s.as(who).query(api.files.getFileUrl, { fileId })).toBe(url);
      expect(await refusal(s.as(who).mutation(api.files.deleteFile, { fileId }))).toBe(CATALOG_FILE_NOT_DELETABLE);
    }
    await s.untouched();
  });

  test("a Bia põe o anexo dela na mensagem e no lead", async () => {
    const s = await scenario();
    await s.as("bia").mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "segue", contentType: "file", attachments: [s.attachment.fileId] });
    await s.as("bia").mutation(api.leads.addLeadDocument, { leadId: s.leadId, fileId: s.attachment.fileId });
    expect(await s.as("bia").query(api.files.getLeadDocuments, { leadId: s.leadId })).toHaveLength(1);
  });
});

describe("arquivo de item usado fora é uma cópia", () => {
  type File = { fileId: Id<"files">; url: string };
  /** Cópia: outra linha, mesmo arquivo guardado, sem a marca do catálogo. */
  async function copyOf(s: Scenario, original: File, fileId: Id<"files"> | undefined, fileType: string) {
    expect(fileId).toBeDefined();
    expect(fileId).not.toBe(original.fileId);
    await s.t.run(async (ctx) => {
      const [copy, source] = [(await ctx.db.get(fileId!))!, (await ctx.db.get(original.fileId))!];
      expect(copy).toMatchObject({ storageId: source.storageId, name: source.name, fileType });
      expect(copy.metadata).toBeUndefined();
    });
    return fileId!;
  }
  const served = (s: Scenario, fileId: Id<"files">) =>
    s.t.run(async (ctx) => {
      const file = await ctx.db.get(fileId);
      return file ? await ctx.storage.getUrl(file.storageId as Id<"_storage">) : null;
    });
  /** O item continua com a linha E com o arquivo guardado. */
  async function itemKeeps(s: Scenario, original: File) {
    await s.untouched();
    expect(await served(s, original.fileId)).toBe(original.url);
  }
  const send = async (s: Scenario, original: File) => {
    const messageId = await s.as("bia").mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "segue", contentType: "file", attachments: [original.fileId] });
    return (await s.t.run((ctx) => ctx.db.get(messageId)))!.attachments![0];
  };

  test("documento do lead: remover o documento deixa a foto no item", async () => {
    const s = await scenario();
    const documentId = await s.as("bia").mutation(api.leads.addLeadDocument, { leadId: s.leadId, fileId: s.photo.fileId });
    const doc = await s.t.run((ctx) => ctx.db.get(documentId));
    const copy = await copyOf(s, s.photo, doc!.fileId, "lead_document");
    await s.as("ana").mutation(api.leads.removeLeadDocument, { documentId });
    expect(await s.t.run((ctx) => ctx.db.get(copy))).toBeNull();
    await itemKeeps(s, s.photo);
  });

  test("mensagem: excluir o lead deixa o PDF no item", async () => {
    const s = await scenario();
    const copy = await copyOf(s, s.attachment, await send(s, s.attachment), "message_attachment");
    await s.as("ana").mutation(api.leads.deleteLead, { leadId: s.leadId });
    await s.drain();
    expect(await s.t.run((ctx) => ctx.db.get(copy))).toBeNull();
    await itemKeeps(s, s.attachment);
  });

  test("excluir o item deixa o anexo na mensagem enviada", async () => {
    const s = await scenario();
    const copy = await send(s, s.attachment);
    await s.as("bia").mutation(api.catalog.removeProduct, { organizationId: s.organizationId, productId: s.secretId });
    await s.drain();
    expect(await s.t.run((ctx) => ctx.db.get(s.attachment.fileId))).toBeNull();
    expect(await served(s, copy)).toBe(s.attachment.url);
    expect(await s.as("caio").query(api.files.getFileUrl, { fileId: copy })).toBe(s.attachment.url);
  });

  test("foto do contato: trocar, remover ou excluir o contato deixa a foto no item", async () => {
    const s = await scenario();
    const contact = () => s.t.run((ctx) => ctx.db.get(s.contactId));
    await s.as("bia").mutation(api.contacts.updateContactPhoto, { contactId: s.contactId, photoFileId: s.photo.fileId });
    expect((await contact())!.avatarUrl).toBe(s.photo.url);
    const copy = await copyOf(s, s.photo, (await contact())!.photoFileId, "contact_photo");
    await s.as("bia").mutation(api.contacts.updateContactPhoto, { contactId: s.contactId });
    expect(await s.t.run((ctx) => ctx.db.get(copy))).toBeNull();
    await itemKeeps(s, s.photo);

    const created = await s.as("bia").mutation(api.contacts.createContact, { organizationId: s.organizationId, firstName: "Novo", photoFileId: s.photo.fileId });
    await copyOf(s, s.photo, (await s.t.run((ctx) => ctx.db.get(created)))!.photoFileId, "contact_photo");
    await s.as("ana").mutation(api.contacts.deleteContact, { contactId: created });
    await itemKeeps(s, s.photo);

    await s.as("bia").mutation(api.contacts.updateContact, { contactId: s.contactId, photoFileId: s.photo.fileId });
    expect((await contact())!.photoFileId, "a edição do contato não grava foto").toBeUndefined();
    await itemKeeps(s, s.photo);
  });

  test("foto de membro: a troca deixa a foto no item", async () => {
    const s = await scenario();
    const teamMemberId = s.people.bia.memberId;
    await s.as("bia").mutation(api.teamMembers.updateMemberAvatar, { teamMemberId, avatarFileId: s.photo.fileId });
    await copyOf(s, s.photo, (await s.t.run((ctx) => ctx.db.get(teamMemberId)))!.avatarFileId, "member_avatar");
    await s.as("bia").mutation(api.teamMembers.updateMemberAvatar, { teamMemberId });
    await itemKeeps(s, s.photo);
  });

  test("arquivo comum: a mensagem usa a própria linha, sem cópia", async () => {
    const s = await scenario();
    const fileId = await s.t.run(async (ctx): Promise<Id<"files">> => ctx.db.insert("files", {
      organizationId: s.organizationId, storageId: await ctx.storage.store(new Blob(["x"])), name: "contrato.pdf", mimeType: "application/pdf", size: 1,
      fileType: "message_attachment", uploadedBy: s.people.bia.memberId, createdAt: NOW,
    }));
    expect(await send(s, { fileId, url: "" })).toBe(fileId);
  });

  test("foto comum do contato custa UMA leitura do arquivo", async () => {
    const s = await scenario({ catalog: false });
    await s.t.run(async (ctx) => {
      const fileId = await ctx.db.insert("files", {
        organizationId: s.organizationId, storageId: await ctx.storage.store(new Blob(["x"])), name: "rosto.png", mimeType: "image/png", size: 1,
        fileType: "contact_photo", uploadedBy: s.people.bia.memberId, createdAt: NOW,
      });
      const ana = (await ctx.db.get(s.people.ana.memberId))!;
      const read: string[] = [];
      const db = new Proxy(ctx.db, {
        get: (target, name) => {
          const value = Reflect.get(target, name) as unknown;
          if (name === "get") return (id: Id<"files">) => (read.push(id), target.get(id));
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const counted = { ...ctx, storage: ctx.storage, db } as typeof ctx;
      const photoFile = await counted.db.get(fileId);
      const photoFileId = await takePhotoFile(counted, ana, photoFile, fileId, "contact_photo");
      expect((await manualAvatarFields(counted, { organizationId: s.organizationId, photoFileId, photoFile })).avatarUrl).toBeTruthy();
      expect(photoFileId).toBe(fileId);
      expect(read).toEqual([fileId]);
    });
  });
});

describe("arquivo ainda solto", () => {
  test("só quem enviou lê, nem a gestão", async () => {
    const s = await scenario();
    const read = (who: Person) => s.as(who).query(api.files.getFileUrl, { fileId: s.loosePhoto.fileId });
    expect(await read("bia")).toBe(s.loosePhoto.url);
    for (const who of ["ana", "caio", "paula", "nadia"] as const) expect(await read(who)).toBeNull();
  });
});

test("item que deixou de existir e módulo desligado: ninguém lê o arquivo", async () => {
  const s = await scenario();
  await s.t.run((ctx) => ctx.db.delete(s.secretId));
  expect(await s.as("ana").query(api.files.getFile, { fileId: s.photo.fileId })).toBeNull();
  await s.close();
  const off = await scenario({ catalog: false });
  expect(await off.as("ana").query(api.files.getFile, { fileId: off.photo.fileId })).toBeNull();
});

test("arquivo comum continua como era: quem vê a organização inteira lê e apaga", async () => {
  const s = await scenario();
  const fileId = await s.t.run(async (ctx) => ctx.db.insert("files", {
    organizationId: s.organizationId, storageId: await ctx.storage.store(new Blob(["x"])), name: "contrato.pdf", mimeType: "application/pdf", size: 1,
    fileType: "other", uploadedBy: s.people.bia.memberId, createdAt: NOW,
  }));
  expect(await s.as("caio").query(api.files.getFile, { fileId })).toMatchObject({ name: "contrato.pdf" });
  await s.as("caio").mutation(api.files.deleteFile, { fileId });
  expect(await s.t.run((ctx) => ctx.db.get(fileId))).toBeNull();
});

describe("o anexo do segredo fora da conversa", () => {
  test("campanha: a Paula é recusada, a Ana não", async () => {
    const s = await scenario();
    await letPaulaCampaign(s);
    const { channelConfigId } = await bridge(s);
    const create = (who: Person) => s.as(who).mutation(api.campaigns.createCampaign, {
      organizationId: s.organizationId, name: "Promo", channelConfigId, audience: { source: "manual" },
      content: { kind: "text", contentType: "file", variants: [{ text: "Oi", attachmentFileIds: [s.attachment.fileId] }] } as never,
    });
    expect(await refusal(create("paula"))).toMatch(/Anexo/);
    const campaign = (await create("ana"), await s.t.run((ctx) => ctx.db.query("campaigns").first()));
    expect(campaign!.content.variants[0].attachmentFileIds).toHaveLength(1);
    expect(campaign!.content.variants[0].attachmentFileIds).not.toContain(s.attachment.fileId);
  });

  test("publicação em grupo: a Paula é recusada, a Ana não", async () => {
    const s = await scenario();
    await letPaulaCampaign(s);
    const { groupChatId } = await bridge(s);
    const create = (who: Person) => s.as(who).mutation(api.groupPosts.create, {
      organizationId: s.organizationId, name: "Bom dia", groupChatIds: [groupChatId],
      schedule: { timezone: "America/Sao_Paulo", times: ["12:00"], days: [1, 2, 3, 4, 5, 6, 7], endAt: NOW + 3 * DAY },
      content: { kind: "library", library: { order: "sequential", items: [{ text: "Oi", attachmentFileIds: [s.attachment.fileId] }] } },
    });
    expect(await refusal(create("paula"))).toMatch(/Anexo/);
    await create("ana");
    const items = (await s.t.run((ctx) => ctx.db.query("groupPosts").first()))!.content.library!.items;
    expect(items[0].attachmentFileIds).toHaveLength(1);
    expect(items[0].attachmentFileIds).not.toContain(s.attachment.fileId);
  });

  test("foto de contato: o endereço da foto do segredo não vira avatar", async () => {
    const s = await scenario();
    const photo = (who: Person) => s.as(who).mutation(api.contacts.updateContactPhoto, { contactId: s.contactId, photoFileId: s.photo.fileId });
    expect(await refusal(photo("caio"))).toMatch(/Anexo/);
    expect((await s.t.run((ctx) => ctx.db.get(s.contactId)))!.avatarUrl).toBeUndefined();
  });

  test("importação de contatos: anexo de item não é arquivo de origem", async () => {
    const s = await scenario();
    const fileId = await s.t.run(async (ctx): Promise<Id<"files">> => ctx.db.insert("files", {
      organizationId: s.organizationId, storageId: await ctx.storage.store(new Blob(["nome\nSigiloso"])), name: "donos.csv", mimeType: "text/csv", size: 13,
      fileType: "other", uploadedBy: s.people.bia.memberId, metadata: { kind: "catalog_attachment", productId: s.secretId }, createdAt: NOW,
    }));
    const start = s.as("paula").mutation(api.imports.createImportJob, { organizationId: s.organizationId, entity: "contacts", fileId, fileName: "donos.csv", duplicateStrategy: "skip" });
    expect(await refusal(start)).toBe("Arquivo não encontrado nesta organização");
  });
});
