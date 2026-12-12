import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { errorResult, successResult } from "../utils.js";
import { resolveUploadInput, uploadOptionsFromEnv, UploadInputError } from "../upload.js";

export function registerFileTools(server: McpServer, client: HnbCrmClient) {
  const uploadOptions = uploadOptionsFromEnv(process.env);

  server.tool(
    "crm_upload_file",
    "Upload a file to the CRM and get its fileId, e.g. to send it with crm_send_message (attachments: [fileId]). Pass EITHER an absolute local `path` (when HNBCRM_UPLOAD_DIR is set the file must be inside it) OR `base64` with a `name`. Limit: 16 MB by default (HNBCRM_MAX_UPLOAD_BYTES). The file content is never logged nor echoed back. Returns { fileId, name, mimeType, size }. Uploading does not send anything to anyone.",
    {
      path: z.string().optional().describe("Absolute path of a local file"),
      base64: z.string().optional().describe("File bytes in base64 (a data: URL prefix is accepted)"),
      name: z.string().max(200).optional().describe("File name with extension (required with base64; default: the path's file name)"),
      mimeType: z.string().max(120).optional().describe("MIME type (default: guessed from the extension)"),
      fileType: z
        .enum(["message_attachment", "lead_document", "contact_photo", "other"])
        .optional()
        .describe("What the file is for (default message_attachment)"),
      leadId: z.string().optional().describe("Attach the file to this lead"),
      contactId: z.string().optional().describe("Attach the file to this contact"),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => {
      try {
        const file = await resolveUploadInput(args, uploadOptions);
        const { uploadUrl } = await client.post("/api/v1/files/upload-url", {});
        const { storageId } = await client.uploadBytes(uploadUrl, file.bytes, file.mimeType);
        const saved = await client.post("/api/v1/files", {
          storageId,
          name: file.name,
          mimeType: file.mimeType,
          size: file.bytes.length,
          fileType: args.fileType ?? "message_attachment",
          ...(args.leadId ? { leadId: args.leadId } : {}),
          ...(args.contactId ? { contactId: args.contactId } : {}),
        });
        return successResult({ fileId: saved.fileId, name: file.name, mimeType: file.mimeType, size: file.bytes.length });
      } catch (error) {
        if (error instanceof UploadInputError) return errorResult(new Error(error.message));
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_get_file_url",
    "Get a temporary download URL for a file stored in the CRM (a message attachment, lead document, contact photo...). Files from other organizations or outside your portfolio are a 404. Returns { fileId, url }.",
    {
      fileId: z.string().describe("File ID (e.g. a message attachment id or crm_upload_file's fileId)"),
    },
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      return successResult(await client.get("/api/v1/files/url", { fileId: args.fileId }));
    }
  );
}
