import { useEffect, useRef, useState } from "react";
import { useConvex, useMutation } from "convex/react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { OutOfCrmIcon } from "@/components/privateContacts/outOfCrmIcon";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import { Select, type SelectOption } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { mutationErrorMessage } from "@/lib/errors";
import {
  collectPhones,
  mergePhonePreviews,
  phoneChunks,
  phoneIgnoreModel,
  phoneIgnoreTitle,
  phoneResultClean,
  phoneResultLines,
  rowsOutOfCrm,
  summarizePhoneResults,
  type PhoneIgnoreDialogModel,
  type PhoneIgnoreResult,
  type PhonesPreview,
} from "@/lib/phoneIgnoreUi";
import type { TriageRow } from "@/lib/phoneContactsTriage";
import { PRIVATE_CONTACTS_COPY as COPY } from "@/lib/privateContactsUi";
import { formatCount } from "@/lib/format";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

export interface PhoneOutOfCrmResultView {
  lines: string[];
  clean: boolean;
}

interface ViewProps {
  open: boolean;
  onClose: () => void;
  numbers: readonly SelectOption[];
  channelId: string;
  onChannelChange: (id: string) => void;
  /** Contatos escolhidos (com telefone) para o título antes da prévia. */
  contacts: number;
  /** `undefined` = sem número escolhido ou lendo. */
  model: PhoneIgnoreDialogModel | undefined;
  cutNotice?: string | null;
  onConfirm: () => void;
  busy?: boolean;
  progress?: string | null;
  result: PhoneOutOfCrmResultView | null;
  /** Muda a cada leitura nova da prévia: o aceite volta desmarcado. */
  bodyKey?: string | number;
}

/**
 * "Fora do CRM" na triagem do .vcf (apresentacional): escolha do WhatsApp, prévia somada do lote, avisos,
 * um aceite ("Entendi que não dá para desfazer"), progresso e resumo. Folha inferior no celular (`Modal`).
 */
export function PhoneOutOfCrmDialogView(props: ViewProps) {
  const { open, onClose, busy, result, model, contacts } = props;
  const title = result ? t`Resultado` : model?.title ?? phoneIgnoreTitle(contacts);
  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} title={title}>
      <Body key={props.bodyKey} {...props} />
    </Modal>
  );
}

function Body({ onClose, numbers, channelId, onChannelChange, model, cutNotice, onConfirm, busy, progress, result }: ViewProps) {
  const [ack, setAck] = useState(false);
  if (result) {
    return (
      <>
        <div role="status" className="space-y-3">
          <p className="flex items-center gap-2 text-sm font-medium text-text-primary">
            {result.clean ? (
              <CheckCircle2 size={18} aria-hidden className="text-semantic-success" />
            ) : (
              <AlertTriangle size={18} aria-hidden className="text-semantic-warning" />
            )}
            {result.clean ? t`Contatos tirados do CRM` : t`Terminou com avisos`}
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-text-secondary">
            {result.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <p className="text-sm text-text-secondary"><Trans>Eles ficam como “Fora do CRM” na lista e não entram na importação.</Trans></p>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" onClick={onClose} className="w-full sm:w-auto">
            <Trans>Concluir</Trans>
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="space-y-4">
        {numbers.length > 1 ? (
          <Select
            label={t`WhatsApp da conta`}
            hint={t`Os contatos saem do CRM só neste número.`}
            value={channelId}
            onValueChange={onChannelChange}
            options={[...numbers]}
            placeholder={t`Escolha o número`}
            disabled={busy}
          />
        ) : numbers.length === 1 ? (
          <p className="text-sm text-text-primary">
            <span className="text-text-muted"><Trans>WhatsApp da conta: </Trans></span>
            {numbers[0].label}
          </p>
        ) : (
          <p role="status" className="text-sm text-text-muted">
            <Trans>Nenhum WhatsApp ativo disponível para você.</Trans>
          </p>
        )}

        {channelId && !model && (
          <div role="status" aria-busy="true" className="space-y-2">
            <span className="sr-only">{COPY.dialogLoading}</span>
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        )}
        {!channelId && numbers.length > 1 && <p className="text-sm text-text-secondary"><Trans>Escolha o número para ver o que será apagado.</Trans></p>}

        {model?.message && (
          <p role="status" className="text-sm leading-relaxed text-text-secondary">
            {model.message}
          </p>
        )}
        {model && model.bullets.length > 0 && (
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-text-secondary">
            {model.bullets.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        )}
        {model && model.warnings.length > 0 && (
          <ul className="space-y-2" aria-label={t`Avisos`}>
            {model.warnings.map((w) => (
              <li
                key={w}
                className="flex items-start gap-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm text-text-primary"
              >
                <AlertTriangle size={16} aria-hidden className="mt-0.5 shrink-0 text-semantic-warning" />
                <span className="min-w-0">{w}</span>
              </li>
            ))}
          </ul>
        )}
        {model && (model.skipped.length > 0 || cutNotice) && (
          <div className="rounded-card border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
            <p className="font-medium text-text-primary"><Trans>Ficam de fora</Trans></p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {model.skipped.map((t) => (
                <li key={t}>{t}</li>
              ))}
              {cutNotice && <li>{cutNotice}</li>}
            </ul>
          </div>
        )}
        {model?.canConfirm && (
          <Checkbox
            id="phone-ignore-ack"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            label={COPY.ackLabel}
            containerClassName="min-h-11 items-center"
            disabled={busy}
          />
        )}
      </div>
      {progress && (
        <p role="status" className="mt-3 text-sm text-text-secondary tabular-nums">
          {progress}
        </p>
      )}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={onClose} disabled={busy} className="w-full sm:w-auto">
          {!model || model.canConfirm ? COPY.cancelLabel : COPY.understood}
        </Button>
        {model?.canConfirm && (
          <Button type="button" variant="danger" onClick={onConfirm} disabled={!ack} loading={busy} className="w-full sm:w-auto">
            <OutOfCrmIcon size={16} aria-hidden />
            {model.confirmLabel}
          </Button>
        )}
      </div>
    </>
  );
}

const PREVIEW_PARALLEL = 3;

interface Props {
  organizationId: Id<"organizations">;
  open: boolean;
  /** Linhas escolhidas na triagem. Só são lidas na abertura (cópia congelada). */
  rows: readonly TriageRow[];
  numbers: readonly SelectOption[];
  channelId: string;
  onChannelChange: (id: string) => void;
  onClose: () => void;
  /** Chaves das linhas que ficaram fora do CRM (tirado agora ou já estava): saem da importação. */
  onApplied: (keys: string[]) => void;
}

/**
 * Container: `previewIgnoreByPhones` (em pedaços de 25, somados) alimenta UMA confirmação e
 * `setChatsIgnoredByPhones` roda em sequência sobre a lista congelada, com progresso e resumo.
 */
export function PhoneOutOfCrmDialog({ organizationId, open, rows, numbers, channelId, onChannelChange, onClose, onApplied }: Props) {
  const convex = useConvex();
  const convexRef = useRef(convex);
  convexRef.current = convex;
  const setByPhones = useMutation(api.ignoredChats.setChatsIgnoredByPhones);
  const [frozen, setFrozen] = useState<{ rows: TriageRow[]; phones: string[]; cut: number } | null>(null);
  const [preview, setPreview] = useState<PhonesPreview | null | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<PhoneOutOfCrmResultView | null>(null);
  const runningRef = useRef(false);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  useEffect(() => {
    if (open) {
      setFrozen((f) => {
        if (f) return f;
        const withPhones = rowsRef.current.filter((r) => r.phones.length > 0);
        const { phones, cut } = collectPhones(withPhones);
        return { rows: withPhones, phones, cut };
      });
    } else if (!runningRef.current) {
      setFrozen(null);
      setPreview(undefined);
      setResult(null);
    }
  }, [open]);

  const phones = frozen?.phones;
  useEffect(() => {
    if (!phones || !channelId || runningRef.current || result) return;
    let cancelled = false;
    setPreview(undefined);
    void (async () => {
      const chunks = phoneChunks(phones);
      const parts: (PhonesPreview | null)[] = [];
      for (let i = 0; i < chunks.length; i += PREVIEW_PARALLEL) {
        const got = await Promise.all(
          chunks.slice(i, i + PREVIEW_PARALLEL).map((c) =>
            convexRef.current
              .query(api.ignoredChats.previewIgnoreByPhones, {
                organizationId,
                channelConfigId: channelId as Id<"channelConfigs">,
                phones: c,
              })
              .catch(() => null),
          ),
        );
        if (cancelled) return;
        parts.push(...got);
        // Recusa ou falha já decide o diálogo: não gasta o resto.
        if (got.some((p) => p === null || !p.allowed)) break;
      }
      if (!cancelled) {
        setPreview(mergePhonePreviews(parts));
        setVersion((v) => v + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
    // `result` fora das dependências de propósito: depois de terminar não se lê de novo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phones, channelId, organizationId]);

  const contacts = frozen?.rows.length ?? 0;
  const model = channelId && preview !== undefined ? phoneIgnoreModel(preview, contacts) : undefined;

  const confirm = async () => {
    if (!frozen || !channelId || runningRef.current) return;
    const chunks = phoneChunks(frozen.phones);
    runningRef.current = true;
    setBusy(true);
    const results: PhoneIgnoreResult[] = [];
    let failedMessage: string | null = null;
    for (const c of chunks) {
      const tirados = formatCount(Math.min(results.length + c.length, frozen.phones.length));
      const totalTelefones = formatCount(frozen.phones.length);
      setProgress(t`Tirando ${tirados} de ${totalTelefones}…`);
      try {
        const res = await setByPhones({ organizationId, channelConfigId: channelId as Id<"channelConfigs">, phones: c, ack: true });
        results.push(...res);
      } catch (error) {
        failedMessage = mutationErrorMessage(error, t`Não foi possível tirar os contatos do CRM.`);
        break;
      }
    }
    const summary = summarizePhoneResults(results, frozen.phones.length - results.length);
    const keys = rowsOutOfCrm(frozen.rows, frozen.phones, results);
    if (failedMessage) toast.error(failedMessage);
    runningRef.current = false;
    setBusy(false);
    setProgress(null);
    setResult({ lines: phoneResultLines(summary), clean: phoneResultClean(summary) });
    if (keys.length > 0) onApplied(keys);
  };

  const primeiros = frozen ? formatCount(frozen.phones.length) : "";
  const proximos = frozen ? formatCount(frozen.cut) : "";

  return (
    <PhoneOutOfCrmDialogView
      open={open}
      onClose={onClose}
      numbers={numbers}
      channelId={channelId}
      onChannelChange={onChannelChange}
      contacts={contacts}
      model={model}
      cutNotice={
        frozen && frozen.cut > 0
          ? t`Só os primeiros ${primeiros} telefones entram agora. ${proximos} ficam para uma próxima vez.`
          : null
      }
      onConfirm={() => void confirm()}
      busy={busy}
      progress={progress}
      result={result}
      bodyKey={version}
    />
  );
}
