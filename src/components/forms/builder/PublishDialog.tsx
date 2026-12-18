import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { cn } from "@/lib/utils";
import { Copy, Check, ExternalLink, Globe, Code2 } from "lucide-react";
import { toast } from "sonner";
import { EmbedConfigPanel } from "./EmbedConfigPanel";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface PublishDialogProps {
  open: boolean;
  onClose: () => void;
  form: {
    _id: string;
    name: string;
    slug: string;
    status: string;
  };
  onPublish: () => Promise<void>;
  onUnpublish: () => Promise<void>;
}

type DialogTab = "status" | "embed";

function CopyField({
  label,
  value,
  icon: Icon,
  isCode,
}: {
  label: string;
  value: string;
  icon: React.ElementType;
  isCode?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(t`Link copiado!`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t`Não foi possível copiar`);
    }
  }

  return (
    <div>
      <div className="flex items-center gap-2 mb-1.5">
        <Icon size={14} className="text-text-muted" aria-hidden="true" />
        <span className="text-[13px] font-medium text-text-secondary">{label}</span>
      </div>
      <div className="flex items-stretch gap-2">
        <div
          className={cn(
            "flex-1 min-w-0 px-3 py-2 rounded-lg border border-border-strong bg-surface-sunken",
            "text-sm text-text-secondary overflow-x-auto",
            isCode && "font-mono text-[12px]"
          )}
        >
          <span className="block whitespace-nowrap">{value}</span>
        </div>
        <button
          onClick={handleCopy}
          aria-label={t`Copiar ${label}`}
          className={cn(
            "flex-shrink-0 min-w-[44px] min-h-[44px] px-3 rounded-lg border transition-all duration-150",
            "flex items-center justify-center",
            "focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 focus:ring-offset-surface-overlay",
            copied
              ? "border-semantic-success bg-semantic-success/10 text-semantic-success"
              : "border-border-strong bg-surface-raised text-text-secondary hover:border-brand-500 hover:text-brand-500"
          )}
        >
          {copied ? (
            <Check size={16} aria-hidden="true" />
          ) : (
            <Copy size={16} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

/**
 * Derive the Convex HTTP site URL from the Convex cloud URL.
 */
function getSiteUrl(): string {
  const convexUrl = (import.meta.env.VITE_CONVEX_URL as string) ?? "";
  return convexUrl.replace(".cloud", ".site");
}

export function PublishDialog({
  open,
  onClose,
  form,
  onPublish,
  onUnpublish,
}: PublishDialogProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<DialogTab>("status");

  const isPublished = form.status === "published";
  const publicUrl = `${window.location.origin}/f/${form.slug}`;
  const siteUrl = getSiteUrl();

  const statusVariant =
    form.status === "published"
      ? "success"
      : form.status === "archived"
        ? "warning"
        : "default";

  const statusLabel =
    form.status === "published"
      ? t`Publicado`
      : form.status === "archived"
        ? t`Arquivado`
        : t`Rascunho`;

  async function handlePublish() {
    setIsLoading(true);
    try {
      await onPublish();
      toast.success(t`Formulário publicado com sucesso!`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t`Não foi possível publicar o formulário.`;
      toast.error(message);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleUnpublish() {
    setIsLoading(true);
    try {
      await onUnpublish();
      toast.success(t`Formulário despublicado`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t`Não foi possível despublicar o formulário.`;
      toast.error(message);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t`Publicar Formulário`}>
      <div className="space-y-5">
        {/* Status card */}
        <div className="flex items-center justify-between py-3 px-4 rounded-lg bg-surface-sunken border border-border">
          <div className="min-w-0 mr-3">
            <p className="text-sm font-semibold text-text-primary truncate">{form.name}</p>
            <p className="text-[12px] text-text-muted mt-0.5 font-mono truncate">
              /f/{form.slug}
            </p>
          </div>
          <Badge variant={statusVariant}>{statusLabel}</Badge>
        </div>

        {/* Tab switcher — only show when published */}
        {isPublished && (
          <div className="flex gap-1 border-b border-border">
            <button
              onClick={() => setActiveTab("status")}
              className={cn(
                "px-4 py-2 text-sm font-medium transition-all duration-150 border-b-2 -mb-px",
                "focus:outline-none",
                activeTab === "status"
                  ? "border-brand-500 text-brand-400"
                  : "border-transparent text-text-secondary hover:text-text-primary"
              )}
            >
              <Trans>Status</Trans>
            </button>
            <button
              onClick={() => setActiveTab("embed")}
              className={cn(
                "px-4 py-2 text-sm font-medium transition-all duration-150 border-b-2 -mb-px",
                "focus:outline-none",
                activeTab === "embed"
                  ? "border-brand-500 text-brand-400"
                  : "border-transparent text-text-secondary hover:text-text-primary"
              )}
            >
              <Trans>Incorporação</Trans>
            </button>
          </div>
        )}

        {/* Draft state */}
        {!isPublished && (
          <div className="space-y-3">
            <div className="flex items-start gap-3 p-4 rounded-lg bg-surface-sunken border border-border">
              <div className="w-2 h-2 rounded-full bg-text-muted mt-1.5 flex-shrink-0" aria-hidden="true" />
              <p className="text-sm text-text-secondary leading-relaxed">
                <Trans>Este formulário está em rascunho. Publique para começar a receber envios — o
                formulário ficará acessível publicamente via link e incorporação (iframe).</Trans>
              </p>
            </div>
            <Button
              variant="primary"
              className="w-full"
              onClick={handlePublish}
              disabled={isLoading}
            >
              <Globe size={16} aria-hidden="true" />
              {isLoading ? t`Publicando...` : t`Publicar`}
            </Button>
          </div>
        )}

        {/* Published — Status tab */}
        {isPublished && activeTab === "status" && (
          <>
            {/* Green status indicator */}
            <div className="flex items-center gap-2.5 px-4 py-3 rounded-lg bg-semantic-success/10 border border-semantic-success/20">
              <div className="w-2 h-2 rounded-full bg-semantic-success flex-shrink-0" aria-hidden="true" />
              <span className="text-sm font-medium text-semantic-success"><Trans>Formulário publicado</Trans></span>
            </div>

            {/* Copy fields */}
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-text-primary">
                <Trans>Link público</Trans>
              </h3>
              <CopyField
                label="URL"
                value={publicUrl}
                icon={ExternalLink}
              />
            </div>

            {/* Open in new tab */}
            <a
              href={publicUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                "flex items-center justify-center gap-2 w-full py-2.5 rounded-full",
                "text-sm font-medium text-text-secondary border border-border",
                "hover:border-border-strong hover:text-text-primary",
                "transition-colors duration-150 min-h-[44px]",
                "focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 focus:ring-offset-surface-overlay"
              )}
            >
              <ExternalLink size={14} aria-hidden="true" />
              <Trans>Abrir formulário</Trans>
            </a>

            {/* Unpublish */}
            <div className="border-t border-border pt-4">
              <Button
                variant="danger"
                className="w-full"
                onClick={handleUnpublish}
                disabled={isLoading}
              >
                {isLoading ? t`Despublicando...` : t`Despublicar`}
              </Button>
            </div>
          </>
        )}

        {/* Published — Embed tab */}
        {isPublished && activeTab === "embed" && (
          <EmbedConfigPanel slug={form.slug} siteUrl={siteUrl} />
        )}
      </div>
    </Modal>
  );
}
