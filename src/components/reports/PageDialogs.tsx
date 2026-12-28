/** Criar, renomear e excluir página própria. Montados só abertos: quem não os usa não paga nada por eles. */
import { useState, type FormEvent } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { convexErrorOr } from "@/lib/errors";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { MAX_PAGE_TITLE } from "../../../convex/lib/dashboardLayout";

/** Página própria: da conta ou só da pessoa. */
export interface OwnPage {
  pageKey: string;
  title: string;
  shared: boolean;
}

interface FormProps {
  title: string;
  initialName?: string;
  submitLabel: string;
  failure: string;
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
  children?: React.ReactNode;
}

/** O nome e o erro do servidor (cota, nome vazio), que aparece aqui e não fecha a janela. */
function NameForm({ title, initialName = "", submitLabel, failure, onSubmit, onClose, children }: FormProps) {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name.trim());
    } catch (cause) {
      setError(convexErrorOr(cause, failure));
      setBusy(false);
      return;
    }
    onClose();
  };
  return (
    <Modal open onClose={onClose} title={title}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Input id="pagina-nome" label={t`Nome`} value={name} maxLength={MAX_PAGE_TITLE} autoFocus autoComplete="off" className="min-h-11" onChange={(e) => setName(e.target.value)} />
        {children}
        {error && (
          <p role="alert" className="text-sm text-semantic-error">
            {error}
          </p>
        )}
        <div className="flex gap-2 pt-2">
          <Button type="button" variant="secondary" className="min-h-11 flex-1" onClick={onClose}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button type="submit" className="min-h-11 flex-1" loading={busy} disabled={!name.trim()}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export interface CreatePageDialogProps {
  organizationId: Id<"organizations">;
  /** Quem administra a conta pode criar página para todos. */
  canShare: boolean;
  onCreated: (pageKey: string) => void;
  onClose: () => void;
}

export function CreatePageDialog({ organizationId, canShare, onCreated, onClose }: CreatePageDialogProps) {
  const createPage = useMutation(api.dashboardLayouts.createPage);
  const [visibility, setVisibility] = useState<"member" | "org">("member");
  return (
    <NameForm
      title={t`Nova página`}
      submitLabel={t`Criar página`}
      failure={t`Não foi possível criar a página.`}
      onClose={onClose}
      onSubmit={async (title) => {
        const { pageKey } = await createPage({ organizationId, title, visibility });
        toast.success(t`Página criada`);
        onCreated(pageKey);
      }}
    >
      {canShare ? (
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-text-secondary">
            <Trans>Quem vê</Trans>
          </p>
          <SegmentedControl
            ariaLabel={t`Quem vê`}
            value={visibility}
            onValueChange={(v) => setVisibility(v === "org" ? "org" : "member")}
            options={[
              { value: "member", label: t`Só eu` },
              { value: "org", label: t`Quem pode ver relatórios` },
            ]}
          />
          <p className="mt-1.5 text-sm text-text-muted">
            {visibility === "org" ? t`Aparece para toda pessoa da conta que vê Relatórios. Só quem administra pode renomear ou excluir.` : t`Ninguém mais da conta vê esta página.`}
          </p>
        </div>
      ) : (
        <p className="text-sm text-text-muted">
          <Trans>Só você vê esta página.</Trans>
        </p>
      )}
    </NameForm>
  );
}

export interface OwnPageDialogProps {
  organizationId: Id<"organizations">;
  page: OwnPage;
  onClose: () => void;
}

export function RenamePageDialog({ organizationId, page, onClose }: OwnPageDialogProps) {
  const renamePage = useMutation(api.dashboardLayouts.renamePage);
  return (
    <NameForm
      title={t`Renomear página`}
      initialName={page.title}
      submitLabel={t`Salvar`}
      failure={t`Não foi possível renomear a página.`}
      onClose={onClose}
      onSubmit={async (title) => {
        await renamePage({ organizationId, pageKey: page.pageKey, title });
        toast.success(t`Página renomeada`);
      }}
    />
  );
}

export function DeletePageDialog({ organizationId, page, onClose, onDeleted }: OwnPageDialogProps & { onDeleted: () => void }) {
  const deletePage = useMutation(api.dashboardLayouts.deletePage);
  const name = page.title;
  const remove = async () => {
    try {
      await deletePage({ organizationId, pageKey: page.pageKey });
    } catch (cause) {
      toast.error(convexErrorOr(cause, t`Não foi possível excluir a página.`));
      return;
    }
    toast.success(t`Página excluída`);
    onDeleted();
  };
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      onConfirm={() => void remove()}
      title={t`Excluir a página?`}
      description={
        page.shared
          ? t`"${name}" some para toda pessoa da conta que vê Relatórios, com os cartões e os ajustes que cada uma fez nela. Os leads e as vendas não mudam. Não dá para desfazer.`
          : t`"${name}" some com os cartões que estão nela. Só você vê esta página. Os leads e as vendas não mudam. Não dá para desfazer.`
      }
      confirmLabel={t`Excluir página`}
      variant="danger"
    />
  );
}
