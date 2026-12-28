/**
 * File Storage
 *
 * Convex file storage with upload URLs, metadata management, and access control.
 */

import { v } from "convex/values";
import {
  computeStorageUsageFromFiles,
  deleteFileRow,
  insertFileRow,
} from "./lib/storageUsage";
import { internal } from "./_generated/api";
import { mutation, query, internalAction, internalMutation, internalQuery, MutationCtx, QueryCtx } from "./_generated/server";
import { requireAuth, requirePermission } from "./lib/auth";
import { validateFileUpload } from "./lib/fileValidation";
import { IMAGE_HEADER_BYTES, readImageSize, sanitizeImageSize } from "./lib/imageSize";
import { checkUploadQuota } from "./lib/fileQuotas";
import { deleteBlobIfUnreferenced, deleteOrphanBlob } from "./lib/fileRefs";
import { Doc, Id } from "./_generated/dataModel";
import { ConvexError } from "convex/values";
import {
  canSeeConversationDoc,
  canSeeConversationId,
  canSeeContactId,
  canSeeLeadDoc,
  canAccessLead,
  loadMemberScope,
  CONTACT_NOT_FOUND,
  LEAD_NOT_FOUND,
  MESSAGE_NOT_FOUND,
} from "./lib/memberScopeDb";
import { CATALOG_FILE_NOT_DELETABLE, catalogFileVerdict, isCatalogFile } from "./lib/catalogFileAccess";
import { permissionsValidator } from "./schema";
import { hasPermission, seesNoCustomerWork, type Permissions } from "./lib/permissions";
import { OTHERS_RECORD_DENIED, RECORD_EDIT_DENIED, isLeadOfMember, recordEditVerdict } from "./lib/recordAccess";

/**
 * Carteira por responsável: o membro restrito vê o arquivo?
 *  - anexo de mensagem (`messageId`): só se vê a conversa da mensagem;
 *  - enviado por ele mesmo (`uploadedBy`, ex.: anexo no composer antes de a mensagem existir,
 *    mídia de campanha/publicação que ele subiu): vê;
 *  - documento do lead (`leadId`): só com o lead na carteira dele (`canSeeLeadDoc`);
 *  - foto de membro da equipe (`teamMemberId`): vê (não é dado de cliente);
 *  - qualquer outro (foto de contato/grupo/conta, arquivo de importação, mídia recebida ainda
 *    sem mensagem, flyer da agenda): não vê (fail-closed).
 * Quem vê tudo: `true` sem leitura. Foto ou anexo de item do catálogo: só quem vê o item (`lib/catalogFileAccess.ts`).
 */
async function scopeAllowsFile(ctx: QueryCtx, member: Doc<"teamMembers">, file: Doc<"files">): Promise<boolean> {
  const ofCatalog = await catalogFileVerdict(ctx, member, file);
  if (ofCatalog !== null) return ofCatalog;
  const scope = await loadMemberScope(ctx, member);
  // Anexo de chamado de suporte: servido só por `support.getTicket` (quem vê o chamado) e pelo
  // painel do suporte; nunca pelas rotas genéricas de arquivo (nem para quem vê a org toda).
  if (file.fileType === "support_attachment") return false;
  // Sem Inbox e sem Leads (perfil "Só agenda"): anexo de conversa e documento de lead não abrem.
  const ofCustomer = file.messageId !== undefined || file.leadId !== undefined || file.fileType === "message_attachment" || file.fileType === "lead_document";
  if (ofCustomer && file.uploadedBy !== member._id && seesNoCustomerWork(member)) return false;
  if (scope.all) return true;
  if (file.messageId) {
    const message = await ctx.db.get(file.messageId);
    if (!message || message.organizationId !== file.organizationId) return false;
    const conversation = await ctx.db.get(message.conversationId);
    if (!conversation) return false;
    return await canSeeConversationDoc(ctx, scope, conversation);
  }
  if (file.uploadedBy !== undefined && file.uploadedBy === scope.memberId) return true;
  if (file.leadId) {
    const lead = await ctx.db.get(file.leadId);
    return !!lead && lead.organizationId === file.organizationId && (await canSeeLeadDoc(ctx, scope, lead));
  }
  if (file.fileType === "member_avatar" && file.teamMemberId) return true;
  return false;
}

/**
 * Generate upload URL for file storage
 *
 * Client flow:
 * 1. Call this to get presigned URL
 * 2. POST file to URL
 * 3. Extract storageId from response
 * 4. Call saveFile() with metadata
 */
export const generateUploadUrl = mutation({
  args: {
    organizationId: v.id("organizations"),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    // Auth: Requires at least edit_own permission for leads
    await requirePermission(ctx, args.organizationId, "leads", "edit_own");

    // Generate upload URL
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Save file metadata after upload
 *
 * Call this after uploading file to storage URL
 */
export const saveFile = mutation({
  args: {
    organizationId: v.id("organizations"),
    storageId: v.string(),
    name: v.string(),
    mimeType: v.string(),
    size: v.number(),
    fileType: v.union(
      v.literal("message_attachment"),
      v.literal("contact_photo"),
      v.literal("member_avatar"),
      v.literal("lead_document"),
      v.literal("import_file"),
      v.literal("other")
    ),
    // Relations (optional, at most one should be set)
    messageId: v.optional(v.id("messages")),
    contactId: v.optional(v.id("contacts")),
    leadId: v.optional(v.id("leads")),
    teamMemberId: v.optional(v.id("teamMembers")),
    metadata: v.optional(v.record(v.string(), v.any())),
    // Dimensões da imagem medidas pelo navegador (a mutation não lê o blob).
    // Opcionais (cliente antigo não manda) e só gravadas se forem inteiros em
    // 1..20000 num `image/*`; fora disso são ignoradas, sem erro.
    width: v.optional(v.number()),
    height: v.optional(v.number()),
  },
  returns: v.id("files"),
  handler: async (ctx, args) => {
    // Auth
    const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");

    // Carteira por responsável: o vínculo (lead, mensagem, contato) tem de estar na carteira do
    // membro restrito, senão ele grudaria um arquivo num registro de outra carteira. Quem vê tudo
    // segue sem leitura a mais.
    const scope = await loadMemberScope(ctx, userMember);
    if (!scope.all) {
      if (args.leadId) {
        const lead = await ctx.db.get(args.leadId);
        if (!lead || lead.organizationId !== args.organizationId || !(await canSeeLeadDoc(ctx, scope, lead))) {
          throw new ConvexError(LEAD_NOT_FOUND);
        }
      }
      if (args.messageId) {
        const message = await ctx.db.get(args.messageId);
        if (
          !message ||
          message.organizationId !== args.organizationId ||
          !(await canSeeConversationId(ctx, scope, message.conversationId))
        ) {
          throw new ConvexError(MESSAGE_NOT_FOUND);
        }
      }
      if (args.contactId && !(await canSeeContactId(ctx, scope, args.contactId))) {
        throw new ConvexError(CONTACT_NOT_FOUND);
      }
      // Um blob que já tem linha em `files` não é um upload novo: registrá-lo de novo daria ao
      // membro restrito (como `uploadedBy`) a URL do arquivo de outra carteira.
      const reused = await ctx.db
        .query("files")
        .withIndex("by_storage_id", (q) => q.eq("storageId", args.storageId))
        .first();
      if (reused) throw new ConvexError("Arquivo inválido. Envie o arquivo novamente.");
    }

    // Validate file
    validateFileUpload({
      mimeType: args.mimeType,
      size: args.size,
      name: args.name,
    });

    // Check quota
    await checkUploadQuota(ctx, {
      organizationId: args.organizationId,
      fileSize: args.size,
    });

    // Insert file record
    const fileId = await insertFileRow(ctx, {
      organizationId: args.organizationId,
      storageId: args.storageId,
      name: args.name,
      mimeType: args.mimeType,
      size: args.size,
      fileType: args.fileType,
      messageId: args.messageId,
      contactId: args.contactId,
      leadId: args.leadId,
      teamMemberId: args.teamMemberId,
      uploadedBy: userMember._id,
      metadata: args.metadata,
      ...sanitizeImageSize(args.mimeType, args.width, args.height),
      createdAt: Date.now(),
    });

    // Audit log
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "file",
      entityId: fileId,
      action: "create",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: {
        after: {
          name: args.name,
          size: args.size,
          fileType: args.fileType,
        },
      },
      description: `Arquivo enviado: ${args.name}`,
      severity: "low",
      createdAt: Date.now(),
    });

    return fileId;
  },
});

/**
 * Get file download URL
 *
 * Returns null if file not found or access denied
 */
export const getFileUrl = query({
  args: {
    fileId: v.id("files"),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.fileId);
    if (!file) return null;

    // Auth: User must be in the same organization
    let member: Doc<"teamMembers">;
    try {
      member = await requireAuth(ctx, file.organizationId);
    } catch {
      return null;
    }
    // Carteira por responsável: fora da carteira = mesmo `null` de outra org.
    if (!(await scopeAllowsFile(ctx, member, file))) return null;

    // Get URL from storage
    const url = await ctx.storage.getUrl(file.storageId);
    return url;
  },
});

/**
 * Delete file and its metadata
 */
export const deleteFile = mutation({
  args: {
    fileId: v.id("files"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.fileId);
    if (!file) {
      throw new Error("Arquivo não encontrado");
    }

    // Auth: Requires edit permission
    const userMember = await requirePermission(ctx, file.organizationId, "leads", "edit_own");
    // Carteira por responsável: arquivo que ele não vê = o mesmo "não encontrado".
    if (!(await scopeAllowsFile(ctx, userMember, file))) {
      throw new Error("Arquivo não encontrado");
    }

    if (isCatalogFile(file)) throw new ConvexError(CATALOG_FILE_NOT_DELETABLE);

    // Delete from storage — só quando nenhuma outra linha de `files` compartilha
    // o blob (mensagem encaminhada duplica a linha, não o blob).
    await deleteBlobIfUnreferenced(ctx, file);

    // Delete metadata
    await deleteFileRow(ctx, file);

    // Audit log
    await ctx.db.insert("auditLogs", {
      organizationId: file.organizationId,
      entityType: "file",
      entityId: args.fileId,
      action: "delete",
      actorId: userMember._id,
      actorType: userMember.type === "ai" ? "ai" : "human",
      changes: {
        before: {
          name: file.name,
          size: file.size,
          fileType: file.fileType,
        },
      },
      description: `Arquivo removido: ${file.name}`,
      severity: "medium",
      createdAt: Date.now(),
    });

    return null;
  },
});

/**
 * Get lead documents (join leadDocuments with files)
 */
export const getLeadDocuments = query({
  args: {
    leadId: v.id("leads"),
  },
  returns: v.array(
    v.object({
      documentId: v.id("leadDocuments"),
      fileId: v.id("files"),
      title: v.optional(v.string()),
      category: v.optional(v.union(
        v.literal("contract"),
        v.literal("proposal"),
        v.literal("invoice"),
        v.literal("other")
      )),
      name: v.string(),
      mimeType: v.string(),
      size: v.number(),
      url: v.union(v.string(), v.null()),
      uploadedBy: v.id("teamMembers"),
      createdAt: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    // Get lead to verify org
    const lead = await ctx.db.get(args.leadId);
    if (!lead) return [];

    // Auth
    const me = await requireAuth(ctx, lead.organizationId);
    // Carteira por responsável: fora da carteira = o mesmo `[]` do lead inexistente.
    if (seesNoCustomerWork(me) || !(await canAccessLead(ctx, me, lead))) return [];

    // Get lead documents
    const documents = await ctx.db
      .query("leadDocuments")
      .withIndex("by_lead", (q) => q.eq("leadId", args.leadId))
      .collect();

    // Fetch files and generate URLs
    const results = await Promise.all(
      documents.map(async (doc) => {
        const file = await ctx.db.get(doc.fileId);
        if (!file) return null;

        const url = await ctx.storage.getUrl(file.storageId);

        return {
          documentId: doc._id,
          fileId: file._id,
          title: doc.title,
          category: doc.category,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          url,
          uploadedBy: doc.uploadedBy,
          createdAt: doc.createdAt,
        };
      })
    );

    return results.filter((r) => r !== null) as any;
  },
});

/**
 * Get file metadata by ID
 */
export const getFile = query({
  args: {
    fileId: v.id("files"),
  },
  returns: v.union(
    v.object({
      _id: v.id("files"),
      organizationId: v.id("organizations"),
      name: v.string(),
      mimeType: v.string(),
      size: v.number(),
      fileType: v.union(
        v.literal("message_attachment"),
        v.literal("contact_photo"),
        v.literal("member_avatar"),
        v.literal("lead_document"),
        v.literal("import_file"),
        v.literal("other"),
        v.literal("support_attachment")
      ),
      uploadedBy: v.optional(v.id("teamMembers")),
      createdAt: v.number(),
      url: v.union(v.string(), v.null()),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.fileId);
    if (!file) return null;

    // Auth
    let member: Doc<"teamMembers">;
    try {
      member = await requireAuth(ctx, file.organizationId);
    } catch {
      return null;
    }
    // Carteira por responsável: fora da carteira = mesmo `null` de outra org.
    if (!(await scopeAllowsFile(ctx, member, file))) return null;

    const url = await ctx.storage.getUrl(file.storageId);

    return {
      _id: file._id,
      organizationId: file.organizationId,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      fileType: file.fileType,
      uploadedBy: file.uploadedBy,
      createdAt: file.createdAt,
      url,
    };
  },
});

// ============================================================================
// Internal Functions (for HTTP API)
// ============================================================================

export const internalGenerateUploadUrl = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
  },
  returns: v.string(),
  handler: async (ctx, _args) => {
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * `POST /api/v1/files` (frente N): o tamanho e o tipo que valem são os do BLOB (`_storage`), não os declarados.
 * Recusado (limite, tipo não aceito) = o blob solto é apagado pela porta `lib/fileRefs.ts` e a rota responde 400.
 * Mutation separada de `internalSaveFile` porque a recusa NÃO pode desfazer a remoção do blob.
 */
export const internalInspectUploadedBlob = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    storageId: v.string(),
    name: v.string(),
    declaredMimeType: v.string(),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), size: v.number(), mimeType: v.string(), adjusted: v.boolean() }),
    v.object({ ok: v.literal(false), status: v.union(v.literal(400), v.literal(404)), error: v.string() })
  ),
  handler: async (ctx, args) => {
    const id = ctx.db.system.normalizeId("_storage", args.storageId);
    const blob = id ? await ctx.db.system.get(id) : null;
    if (!blob) return { ok: false as const, status: 404 as const, error: "Uploaded file not found (storageId)" };
    // Blob que já é arquivo (de qualquer org) não é "recém-enviado": quem decide é `internalSaveFile`.
    const mimeType = blob.contentType && blob.contentType.trim() ? blob.contentType.trim() : args.declaredMimeType;
    try {
      validateFileUpload({ mimeType, size: blob.size, name: args.name });
    } catch (e) {
      await deleteOrphanBlob(ctx, args.storageId);
      return { ok: false as const, status: 400 as const, error: e instanceof Error ? e.message : "Invalid file" };
    }
    return { ok: true as const, size: blob.size, mimeType, adjusted: mimeType !== args.declaredMimeType };
  },
});

export const internalSaveFile = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    storageId: v.string(),
    name: v.string(),
    mimeType: v.string(),
    size: v.number(),
    fileType: v.union(
      v.literal("message_attachment"),
      v.literal("contact_photo"),
      v.literal("member_avatar"),
      v.literal("lead_document"),
      v.literal("import_file"),
      v.literal("other")
    ),
    messageId: v.optional(v.id("messages")),
    contactId: v.optional(v.id("contacts")),
    leadId: v.optional(v.id("leads")),
    metadata: v.optional(v.record(v.string(), v.any())),
  },
  returns: v.id("files"),
  handler: async (ctx, args) => {
    // Carteira por responsável (mesmas regras do `saveFile` público): o vínculo precisa estar na
    // carteira do membro da chave. IA, admin, gerente e módulo desligado: sem leitura a mais.
    const actor = await ctx.db.get(args.teamMemberId);
    if (!actor || actor.organizationId !== args.organizationId) throw new Error("Team member not found");
    // Vínculos SEMPRE da org da chave (também para quem vê tudo): arquivo não se pendura em lead/contato/mensagem alheio.
    if (args.leadId) {
      const lead = await ctx.db.get(args.leadId);
      if (!lead || lead.organizationId !== args.organizationId) throw new ConvexError(LEAD_NOT_FOUND);
    }
    if (args.contactId) {
      const contact = await ctx.db.get(args.contactId);
      if (!contact || contact.organizationId !== args.organizationId) throw new ConvexError(CONTACT_NOT_FOUND);
    }
    if (args.messageId) {
      const message = await ctx.db.get(args.messageId);
      if (!message || message.organizationId !== args.organizationId) throw new ConvexError(MESSAGE_NOT_FOUND);
    }
    const scope = await loadMemberScope(ctx, actor);
    if (!scope.all) {
      if (args.leadId) {
        const lead = await ctx.db.get(args.leadId);
        if (!lead || lead.organizationId !== args.organizationId || !(await canSeeLeadDoc(ctx, scope, lead))) {
          throw new ConvexError(LEAD_NOT_FOUND);
        }
      }
      if (args.messageId) {
        const message = await ctx.db.get(args.messageId);
        if (
          !message ||
          message.organizationId !== args.organizationId ||
          !(await canSeeConversationId(ctx, scope, message.conversationId))
        ) {
          throw new ConvexError(MESSAGE_NOT_FOUND);
        }
      }
      if (args.contactId && !(await canSeeContactId(ctx, scope, args.contactId))) {
        throw new ConvexError(CONTACT_NOT_FOUND);
      }
      const reused = await ctx.db
        .query("files")
        .withIndex("by_storage_id", (q) => q.eq("storageId", args.storageId))
        .first();
      if (reused) throw new ConvexError("Arquivo inválido. Envie o arquivo novamente.");
    }

    // Validate file
    validateFileUpload({
      mimeType: args.mimeType,
      size: args.size,
      name: args.name,
    });

    // Check quota
    await checkUploadQuota(ctx, {
      organizationId: args.organizationId,
      fileSize: args.size,
    });

    // Insert file record
    const fileId = await insertFileRow(ctx, {
      organizationId: args.organizationId,
      storageId: args.storageId,
      name: args.name,
      mimeType: args.mimeType,
      size: args.size,
      fileType: args.fileType,
      messageId: args.messageId,
      contactId: args.contactId,
      leadId: args.leadId,
      uploadedBy: args.teamMemberId,
      metadata: args.metadata,
      createdAt: Date.now(),
    });

    // Audit log
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "file",
      entityId: fileId,
      action: "create",
      actorId: args.teamMemberId,
      actorType: "ai", // API calls are typically from AI agents
      changes: {
        after: {
          name: args.name,
          size: args.size,
          fileType: args.fileType,
        },
      },
      description: `Arquivo enviado via API: ${args.name}`,
      severity: "low",
      createdAt: Date.now(),
    });

    return fileId;
  },
});

export const internalGetFileUrl = internalQuery({
  args: {
    fileId: v.id("files"),
    organizationId: v.id("organizations"),
    // Carteira por responsável: o membro da chave de API. Ausente = sem escopo (uso do sistema).
    actorMemberId: v.optional(v.id("teamMembers")),
    // `GET /files/url` (frente N): só estes tipos; outro tipo = o mesmo `null` (404) de arquivo inexistente.
    onlyTypes: v.optional(v.array(v.string())),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.fileId);
    if (!file || file.organizationId !== args.organizationId) {
      return null;
    }
    if (args.onlyTypes && !args.onlyTypes.includes(file.fileType)) return null;
    if (args.actorMemberId) {
      const actor = await ctx.db.get(args.actorMemberId);
      if (!actor || actor.organizationId !== args.organizationId) return null;
      // Fora da carteira = mesmo `null` de outra org (como o `getFileUrl` público).
      if (!(await scopeAllowsFile(ctx, actor, file))) return null;
    }

    const url = await ctx.storage.getUrl(file.storageId);
    return url;
  },
});

export const internalDeleteFile = internalMutation({
  args: {
    fileId: v.id("files"),
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.fileId);
    if (!file || file.organizationId !== args.organizationId) {
      throw new Error("Arquivo não encontrado");
    }
    // Carteira por responsável (como o `deleteFile` público): arquivo que ele não vê = "não encontrado".
    const actor = await ctx.db.get(args.teamMemberId);
    if (!actor || actor.organizationId !== args.organizationId) throw new Error("Arquivo não encontrado");
    if (!(await scopeAllowsFile(ctx, actor, file))) {
      throw new Error("Arquivo não encontrado");
    }

    if (isCatalogFile(file)) throw new ConvexError(CATALOG_FILE_NOT_DELETABLE);

    // Delete from storage — ver `lib/fileRefs.ts`: blob compartilhado fica
    await deleteBlobIfUnreferenced(ctx, file);

    // Delete metadata
    await deleteFileRow(ctx, file);

    // Audit log
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "file",
      entityId: args.fileId,
      action: "delete",
      actorId: args.teamMemberId,
      actorType: "ai",
      changes: {
        before: {
          name: file.name,
          size: file.size,
          fileType: file.fileType,
        },
      },
      description: `Arquivo removido via API: ${file.name}`,
      severity: "medium",
      createdAt: Date.now(),
    });

    return null;
  },
});

/** Tipos que a REST deixa apagar: os que ela deixa subir e ler (`POST /files`, `GET /files/url`). */
export const API_DELETABLE_FILE_TYPES = ["message_attachment", "lead_document", "contact_photo"] as const;
export const FILE_IN_SENT_MESSAGE =
  "Este arquivo já foi usado numa mensagem da conversa e não pode ser apagado pela API (a mensagem ficaria sem o anexo).";
/** Quantos vínculos `leadDocuments` do lead são lidos para soltar o do arquivo apagado. */
const LEAD_DOCUMENTS_SCAN_CAP = 200;

/**
 * `POST /api/v1/files/delete` (E2E-3, defeito 2): apaga um arquivo que a API subiu. Fora do contrato = o mesmo
 * "não encontrado" (outra org, fora da carteira, tipo que a API não sobe, anexo sem `inbox: view_own`); anexo já
 * ligado a uma mensagem = 409; lead de outro membro com só `edit_own` = 403 ("próprio × de todos",
 * `lib/recordAccess.ts`). O blob sai pela porta única `lib/fileRefs.ts` (blob compartilhado fica). Apagar de novo = 404.
 */
export const internalDeleteFileForApi = internalMutation({
  args: {
    fileId: v.id("files"),
    organizationId: v.id("organizations"),
    teamMemberId: v.id("teamMembers"),
    permissions: permissionsValidator,
    apiKeyId: v.optional(v.id("apiKeys")),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), fileId: v.id("files"), name: v.string(), fileType: v.string() }),
    v.object({
      ok: v.literal(false),
      status: v.union(v.literal(403), v.literal(404), v.literal(409)),
      error: v.string(),
      code: v.optional(v.string()),
    })
  ),
  handler: async (ctx, args) => {
    const notFound = { ok: false as const, status: 404 as const, error: "File not found" };
    const permissions = args.permissions as Permissions;
    const file = await ctx.db.get(args.fileId);
    if (!file || file.organizationId !== args.organizationId) return notFound;
    if (!(API_DELETABLE_FILE_TYPES as readonly string[]).includes(file.fileType)) return notFound;
    if (file.fileType === "message_attachment" && !hasPermission(permissions, "inbox", "view_own")) return notFound;
    const actor = await ctx.db.get(args.teamMemberId);
    if (!actor || actor.organizationId !== args.organizationId) return notFound;
    if (!(await scopeAllowsFile(ctx, actor, file))) return notFound;

    let lead: Doc<"leads"> | null = null;
    if (file.leadId) {
      lead = await ctx.db.get(file.leadId);
      if (!lead || lead.organizationId !== args.organizationId) return notFound;
      const verdict = recordEditVerdict({
        member: actor,
        permissions,
        category: "leads",
        isOwn: isLeadOfMember(lead, actor._id),
      });
      if (!verdict.ok) {
        return { ok: false as const, status: 403 as const, error: verdict.reason === "others" ? OTHERS_RECORD_DENIED : RECORD_EDIT_DENIED };
      }
    }
    // Anexo que já está numa mensagem (enviada ou recebida): apagar quebraria a conversa.
    if (file.messageId) {
      return { ok: false as const, status: 409 as const, error: FILE_IN_SENT_MESSAGE, code: "file_in_message" };
    }

    await deleteBlobIfUnreferenced(ctx, file);
    await deleteFileRow(ctx, file);
    if (lead) {
      const leadId = lead._id;
      const docs = await ctx.db
        .query("leadDocuments")
        .withIndex("by_lead", (q) => q.eq("leadId", leadId))
        .take(LEAD_DOCUMENTS_SCAN_CAP);
      for (const doc of docs) if (doc.fileId === file._id) await ctx.db.delete(doc._id);
    }

    const now = Date.now();
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "file",
      entityId: args.fileId,
      action: "delete",
      actorId: actor._id,
      actorType: actor.type === "ai" ? "ai" : "human",
      changes: { before: { name: file.name, size: file.size, fileType: file.fileType } },
      description: `Arquivo removido via API: ${file.name}`,
      metadata: { via: "api", ...(args.apiKeyId ? { apiKeyId: args.apiKeyId } : {}) },
      severity: "medium",
      createdAt: now,
    });
    return { ok: true as const, fileId: args.fileId, name: file.name, fileType: file.fileType };
  },
});

// ===== Contador agregado de armazenamento (perf Convex I/O, onda 2) =====

// Cada org da página faz `.collect()` de TODAS as suas linhas de `files` na
// MESMA mutation — página pequena para não estourar o limite de leitura. Org
// grande (dezenas de milhares de arquivos): rode com `organizationId`, uma por vez.
const REBUILD_ORGS_PER_PAGE = 5;

const rebuildRowValidator = v.object({
  organizationId: v.id("organizations"),
  before: v.union(v.null(), v.object({ bytes: v.number(), count: v.number() })),
  actual: v.object({ bytes: v.number(), count: v.number() }),
  changed: v.boolean(),
});

async function rebuildOrgUsage(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  dryRun: boolean
) {
  const row = await ctx.db
    .query("orgStorageUsage")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .unique();
  const actual = await computeStorageUsageFromFiles(ctx, organizationId);
  const before = row ? { bytes: row.bytes, count: row.count } : null;
  const changed = !before || before.bytes !== actual.bytes || before.count !== actual.count;
  if (!dryRun && changed) {
    if (row) await ctx.db.patch(row._id, { ...actual, updatedAt: Date.now() });
    else await ctx.db.insert("orgStorageUsage", { organizationId, ...actual, updatedAt: Date.now() });
  }
  return { organizationId, before, actual, changed };
}

/**
 * Recalcula `orgStorageUsage` a partir de `files` (soma de `size` + nº de
 * linhas). Não é obrigatório: sem linha, a 1ª checagem de quota inicializa
 * sozinha. Serve para corrigir divergência e para pré-aquecer o contador.
 *
 * `organizationId` → só aquela org (use assim para org grande: a varredura
 * soma as linhas de `files` de cada org da página numa transação só). Sem ele,
 * varre `organizations` em páginas de REBUILD_ORGS_PER_PAGE (5): dryRun devolve
 * UMA página (e o cursor); o real grava e se reagenda.
 *
 *   npx convex run files:internalRebuildStorageUsage '{"dryRun":true}'
 *   npx convex run files:internalRebuildStorageUsage '{"organizationId":"<id>","dryRun":false}'
 */
export const internalRebuildStorageUsage = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    dryRun: v.boolean(),
    orgs: v.array(rebuildRowValidator),
    changedCount: v.number(),
    continueCursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    if (args.organizationId) {
      const r = await rebuildOrgUsage(ctx, args.organizationId, dryRun);
      return { dryRun, orgs: [r], changedCount: r.changed ? 1 : 0, continueCursor: null, isDone: true };
    }
    const page = await ctx.db
      .query("organizations")
      .paginate({ numItems: REBUILD_ORGS_PER_PAGE, cursor: args.cursor ?? null });
    const orgs = [];
    for (const org of page.page) orgs.push(await rebuildOrgUsage(ctx, org._id, dryRun));
    if (!dryRun && !page.isDone) {
      await ctx.scheduler.runAfter(0, internal.files.internalRebuildStorageUsage, {
        dryRun: false,
        cursor: page.continueCursor,
      });
    }
    return {
      dryRun,
      orgs,
      changedCount: orgs.filter((o) => o.changed).length,
      continueCursor: page.isDone ? null : page.continueCursor,
      isDone: page.isDone,
    };
  },
});

// ── Backfill de dimensões de imagem (`files.width`/`height`) ────────────────
//
// Imagens de mensagem gravadas antes de `lib/imageSize.ts` não têm dimensões e
// a bolha delas ainda cresce quando a imagem carrega. Esta op lê só o COMEÇO
// de cada blob (pedido com `Range` e leitura cortada em `IMAGE_HEADER_BYTES`,
// então custa pouco mesmo se o servidor ignorar o `Range`) e grava o par.
// Idempotente e aditiva: quem já tem dimensões é pulado; formato não lido fica
// como está (a UI cai no comportamento sem dimensões).
//
//   npx convex run files:internalBackfillImageDimensions '{}'                 # dryRun, 1 página
//   npx convex run files:internalBackfillImageDimensions '{"dryRun":false}'   # grava e se reagenda

const DIMENSIONS_PAGE_DEFAULT = 40;
const DIMENSIONS_PAGE_MAX = 100;

export const internalListImagesWithoutDimensions = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), pageSize: v.number() },
  returns: v.object({
    scanned: v.number(),
    candidates: v.array(
      v.object({ fileId: v.id("files"), mimeType: v.string(), url: v.union(v.string(), v.null()) })
    ),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("files")
      .paginate({ numItems: args.pageSize, cursor: args.cursor });
    const candidates = [];
    for (const file of page.page) {
      if (file.fileType !== "message_attachment") continue;
      if (!file.mimeType.toLowerCase().startsWith("image/")) continue;
      if (file.width && file.height) continue;
      candidates.push({
        fileId: file._id,
        mimeType: file.mimeType,
        url: await ctx.storage.getUrl(file.storageId),
      });
    }
    return {
      scanned: page.page.length,
      candidates,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

export const internalPatchImageDimensions = internalMutation({
  args: {
    rows: v.array(v.object({ fileId: v.id("files"), width: v.number(), height: v.number() })),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    let patched = 0;
    for (const row of args.rows) {
      const file = await ctx.db.get(row.fileId);
      if (!file || (file.width && file.height)) continue;
      const size = sanitizeImageSize(file.mimeType, row.width, row.height);
      if (!("width" in size)) continue;
      await ctx.db.patch(row.fileId, size);
      patched++;
    }
    return patched;
  },
});

/** Lê no máximo `max` bytes do começo de uma URL do storage; `null` em falha. */
async function fetchHead(url: string, max: number): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, {
      headers: { Range: `bytes=0-${max - 1}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    if (!res.body) return new Uint8Array(await res.arrayBuffer()).subarray(0, max);
    const reader = res.body.getReader();
    const out = new Uint8Array(max);
    let size = 0;
    while (size < max) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.byteLength > max - size ? value.subarray(0, max - size) : value;
      out.set(part, size);
      size += part.byteLength;
    }
    await reader.cancel().catch(() => {});
    return out.subarray(0, size);
  } catch {
    return null;
  }
}

export const internalBackfillImageDimensions = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    candidates: v.number(),
    measured: v.number(),
    unreadable: v.number(),
    patched: v.number(),
    continueCursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    const requested = Number.isFinite(args.pageSize) ? Math.floor(args.pageSize!) : DIMENSIONS_PAGE_DEFAULT;
    const pageSize = Math.min(DIMENSIONS_PAGE_MAX, Math.max(1, requested));
    const page: {
      scanned: number;
      candidates: Array<{ fileId: Id<"files">; mimeType: string; url: string | null }>;
      continueCursor: string;
      isDone: boolean;
    } = await ctx.runQuery(internal.files.internalListImagesWithoutDimensions, {
      cursor: args.cursor ?? null,
      pageSize,
    });

    const rows: Array<{ fileId: Id<"files">; width: number; height: number }> = [];
    let unreadable = 0;
    for (const candidate of page.candidates) {
      const head = candidate.url ? await fetchHead(candidate.url, IMAGE_HEADER_BYTES) : null;
      const size = readImageSize(head);
      if (size) rows.push({ fileId: candidate.fileId, ...size });
      else unreadable++;
    }

    let patched = 0;
    if (!dryRun) {
      if (rows.length > 0) {
        patched = await ctx.runMutation(internal.files.internalPatchImageDimensions, { rows });
      }
      if (!page.isDone) {
        await ctx.scheduler.runAfter(0, internal.files.internalBackfillImageDimensions, {
          dryRun: false,
          cursor: page.continueCursor,
          pageSize,
        });
      }
    }
    return {
      dryRun,
      scanned: page.scanned,
      candidates: page.candidates.length,
      measured: rows.length,
      unreadable,
      patched,
      continueCursor: page.isDone ? null : page.continueCursor,
      isDone: page.isDone,
    };
  },
});
