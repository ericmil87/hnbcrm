import type { SupportAuthorType, SupportCategory, SupportStatus } from "../../../convex/lib/supportTickets";

/** Formas estruturais (sem `Id<>`): as peças de apresentação não dependem de `api.support.*`. */
export interface SupportFileView {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  url: string | null;
}

export interface SupportMessageView {
  _id: string;
  authorType: SupportAuthorType;
  authorName: string;
  body: string;
  createdAt: number;
  isMine: boolean;
  files: SupportFileView[];
  /** Nota interna do suporte (só o painel /admin recebe): visual próprio, o cliente nunca vê. */
  internal?: boolean;
}

export interface SupportTicketView {
  _id: string;
  number: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  blockingWork: boolean;
  lastMessageAt: number;
  lastMessagePreview: string;
  unreadByCustomer: number;
  isMine: boolean;
  createdByName: string;
}
