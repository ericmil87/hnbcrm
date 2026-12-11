import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { SUPPORT_LIMITS } from "../../../../convex/lib/supportTickets";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Spinner } from "@/components/ui/Spinner";
import { mutationErrorMessage } from "@/lib/errors";

export interface CannedReply {
  _id: string;
  title: string;
  body: string;
  updatedAt: number;
}

interface Draft {
  id: string | null;
  title: string;
  body: string;
}

interface CannedRepliesViewProps {
  open: boolean;
  onClose: () => void;
  /** `undefined` while loading. */
  replies: ReadonlyArray<CannedReply> | undefined;
  onSave: (draft: { id: string | null; title: string; body: string }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

/** List, create, edit and delete of the platform's canned replies (no Convex). */
export function CannedRepliesView({ open, onClose, replies, onSave, onDelete }: CannedRepliesViewProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [toDelete, setToDelete] = useState<CannedReply | null>(null);
  const [saving, setSaving] = useState(false);

  const close = () => {
    setDraft(null);
    setToDelete(null);
    onClose();
  };
  const valid = draft !== null && draft.title.trim() !== "" && draft.body.trim() !== "";

  const save = async () => {
    if (!draft || !valid) return;
    setSaving(true);
    try {
      await onSave({ id: draft.id, title: draft.title, body: draft.body });
      setDraft(null);
    } catch {
      // the container already showed the error; keep the form open
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal open={open} onClose={close} title="Respostas prontas">
        {draft ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Input label="Título" value={draft.title} maxLength={SUPPORT_LIMITS.cannedTitleMax} onChange={(e) => setDraft({ ...draft, title: e.target.value })} autoFocus />
            <Textarea label="Texto" value={draft.body} maxLength={SUPPORT_LIMITS.cannedBodyMax} autoGrow rows={5} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="secondary" onClick={() => setDraft(null)}>
                Cancelar
              </Button>
              <Button type="submit" loading={saving} disabled={!valid}>
                Salvar resposta
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            {replies === undefined ? (
              <div className="flex justify-center py-6">
                <Spinner />
              </div>
            ) : replies.length === 0 ? (
              <p className="text-sm text-text-secondary">Nenhuma resposta pronta ainda. Crie a primeira para responder mais rápido.</p>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {replies.map((r) => (
                  <li key={r._id} className="flex items-start gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text-primary">{r.title}</p>
                      <p className="line-clamp-2 text-caption text-text-muted">{r.body}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Editar ${r.title}`}
                      onClick={() => setDraft({ id: r._id, title: r.title, body: r.body })}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-surface-overlay hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                    >
                      <Pencil size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Excluir ${r.title}`}
                      onClick={() => setToDelete(r)}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-semantic-error/10 hover:text-semantic-error focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setDraft({ id: null, title: "", body: "" })}>
              <Plus size={16} aria-hidden="true" />
              Nova resposta pronta
            </Button>
          </div>
        )}
      </Modal>
      <ConfirmDialog
        open={toDelete !== null}
        onClose={() => setToDelete(null)}
        title="Excluir resposta pronta?"
        description={toDelete ? `"${toDelete.title}" deixa de aparecer na lista de respostas prontas.` : undefined}
        confirmLabel="Excluir"
        variant="danger"
        onConfirm={() => {
          const target = toDelete;
          setToDelete(null);
          if (target) void onDelete(target._id).catch(() => undefined);
        }}
      />
    </>
  );
}

/** Container: queries only while open. The picker in the ticket page shares the same query. */
export function CannedRepliesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const replies = useQuery(api.supportAdmin.listCannedReplies, open ? {} : "skip");
  const save = useMutation(api.supportAdmin.saveCannedReply);
  const remove = useMutation(api.supportAdmin.deleteCannedReply);
  return (
    <CannedRepliesView
      open={open}
      onClose={onClose}
      replies={replies}
      onSave={async ({ id, title, body }) => {
        try {
          await save({ ...(id ? { cannedReplyId: id as Id<"supportCannedReplies"> } : {}), title, body });
          toast.success(id ? "Resposta pronta atualizada" : "Resposta pronta criada");
        } catch (e) {
          toast.error(mutationErrorMessage(e, "Não foi possível salvar a resposta pronta."));
          throw e;
        }
      }}
      onDelete={async (id) => {
        try {
          await remove({ cannedReplyId: id as Id<"supportCannedReplies"> });
          toast.success("Resposta pronta excluída");
        } catch (e) {
          toast.error(mutationErrorMessage(e, "Não foi possível excluir a resposta pronta."));
          throw e;
        }
      }}
    />
  );
}
