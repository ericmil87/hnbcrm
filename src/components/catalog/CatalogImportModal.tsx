import { formatLocale } from "@/i18n/formatLocale";
import { tServer } from "@/i18n/serverText";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { toast } from "sonner";
import { Download, FileSpreadsheet, Undo2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { DIFF_FIELD_LABELS, DIFF_FIELDS, UPDATE_FIELDS, UPDATE_FIELD_LABELS, type UpdateField } from "../../../convex/lib/catalogImportDiff";
import { xlsxFileToCsv } from "@/components/campaigns/campaignUtils";
import { downloadFromUrl, saveBlob } from "@/components/settings/ImportWizard";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { FileDropZone } from "@/components/ui/FileDropZone";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { runBulk, type BulkTotals } from "@/lib/catalogBulk";
import type { CatalogRow } from "@/lib/catalogFilters";
import {
  applyPreset,
  describeSettings,
  detectPreset,
  IMPORT_PRESETS,
  loadImportSettings,
  saveImportSettings,
  type ImportSettings,
  type PresetId,
} from "@/lib/catalogImportPresets";
import {
  missingProducts,
  missingWarning,
  describeRun,
  mappedHeaders,
  planImport,
  recognizedColumnsHint,
  runImport,
  serverOptions,
  waitForJob,
  type ImportLineError,
  type ImportOptions,
  type ImportPlan,
  type ImportTotals,
  type MissingAction,
  type RunLike,
} from "@/lib/catalogImportRun";
import { mutationErrorMessage } from "@/lib/errors";
import { catalogVocab, labelsOf, type CatalogVocab } from "@/lib/catalogItemLabel";
import { formatCount, formatDateTime, formatMoney } from "@/lib/format";

export interface CatalogImportModalProps {
  organizationId: Id<"organizations">;
  currency?: string;
  /** Abre a lista de produtos escondidos (os criados pela importação entram escondidos). */
  onViewHidden?: () => void;
  onClose: () => void;
}

type ReadyPlan = Extract<ImportPlan, { ok: true }>;
type Phase =
  | { step: "pick" }
  | { step: "working"; label: string }
  | { step: "preview"; plan: ReadyPlan; preview: ImportTotals }
  | {
      step: "done";
      runId: Id<"catalogImportRuns">;
      result: ImportTotals;
      invalid: ImportLineError[];
      missingChanged: number;
      /** Fora da planilha, sem mudança por erro. */
      missingErrors: BulkTotals["errors"];
      backup?: { jobId: Id<"exportJobs">; fileName: string };
    };

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ERRORS_SHOWN = 30;
const PRICE_EXAMPLES = 8;
const ALERT_EXAMPLES = 8;
const MISSING_EXAMPLES = 5;
const LOAD_SIZE = 200;
const UNDO_MAX_CALLS = 500;

/** No celular a janela ocupa a tela inteira; no desktop segue o diálogo. */
const MODAL_CLASS = "max-sm:h-full max-sm:max-h-full max-sm:rounded-none max-sm:pt-[env(safe-area-inset-top)] sm:max-w-2xl";

const storage = () => (typeof window === "undefined" ? null : window.localStorage);

/** O que a pessoa pode fazer aqui (de `catalog.getViewerAccess`). */
type Access = { canEditAll: boolean; canExport: boolean; seesManagement: boolean };

export function CatalogImportModal(props: CatalogImportModalProps) {
  const access = useQuery(api.catalog.getViewerAccess, { organizationId: props.organizationId });
  const vocab = catalogVocab(labelsOf(access));
  const { many } = vocab;
  if (access?.canImport) return <ImportFlow {...props} access={access} vocab={vocab} />;
  return (
    <Modal open onClose={props.onClose} title={t`Importar ${many}`} className={MODAL_CLASS}>
      {access === undefined ? (
        <div role="status" className="flex justify-center py-8">
          <Spinner size="lg" />
        </div>
      ) : (
        <p className="text-sm text-text-secondary">
          <Trans>Você não tem permissão para importar {many}. Peça a quem gerencia a equipe.</Trans>
        </p>
      )}
    </Modal>
  );
}

/** Planilha → modo e opções → conferência sem gravar → (cópia de segurança) → gravação em lotes → desfazer. */
function ImportFlow({ organizationId, currency = "BRL", onViewHidden, onClose, access, vocab }: CatalogImportModalProps & { access: Access; vocab: CatalogVocab }) {
  const { many } = vocab;
  const { canEditAll, canExport } = access;
  const convex = useConvex();
  const importProducts = useMutation(api.catalog.importProducts);
  const bulkUpdate = useMutation(api.catalog.bulkUpdateProducts);
  const createExport = useMutation(api.catalogExport.createExport);
  const startRun = useMutation(api.catalogImportRuns.startRun);
  const finishRun = useMutation(api.catalogImportRuns.finishRun);
  const undoRun = useMutation(api.catalogImportRuns.undoRun);
  const runs = useQuery(api.catalogImportRuns.listRuns, { organizationId });

  const fieldDefs = useQuery(api.catalogFields.listFieldDefs, { organizationId });
  // A lista atual serve para achar o que não está na planilha; quem só importa os próprios compara só com os seus.
  const allRows = usePaginatedQuery(api.catalog.listProductRows, canEditAll ? { organizationId } : "skip", { initialNumItems: LOAD_SIZE });
  const ownRows = usePaginatedQuery(api.catalog.listItems, canEditAll ? "skip" : { organizationId, view: "mine" }, { initialNumItems: LOAD_SIZE });
  const list = canEditAll ? allRows : ownRows;
  const { status, loadMore } = list;
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(LOAD_SIZE);
  }, [status, loadMore]);
  const rows = list.results as CatalogRow[];
  const listComplete = status === "Exhausted";

  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [settings, setSettings] = useState<ImportSettings>(() => loadImportSettings(storage(), organizationId));
  const [advanced, setAdvanced] = useState(false);
  const [backupChoice, setBackup] = useState(true);
  // A cópia é uma exportação: quem não exporta importa sem ela (o desfazer continua valendo).
  const backup = canExport && backupChoice;
  const [confirmAlerts, setConfirmAlerts] = useState(false);
  const [phase, setPhase] = useState<Phase>({ step: "pick" });
  const [backupUrl, setBackupUrl] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<Id<"catalogImportRuns"> | null>(null);
  const [toUndo, setToUndo] = useState<Id<"catalogImportRuns"> | null>(null);
  const [triedUndo, setTriedUndo] = useState<ReadonlySet<string>>(() => new Set());
  const fileName = useRef<string>("");

  const { options, missing } = settings;
  const money = (cents: number) => formatMoney(cents / 100, currency, { fractionDigits: 2 });

  const analyze = async (source: string, chosen: ImportOptions) => {
    setPhase({ step: "working", label: t`Lendo o arquivo…` });
    setConfirmAlerts(false);
    try {
      const fieldDefs = await convex.query(api.catalogFields.listFieldDefs, { organizationId });
      const plan = planImport(source, chosen, fieldDefs);
      if (!plan.ok) {
        toast.error(plan.message);
        setPhase({ step: "pick" });
        return;
      }
      const preview = await runImport(
        plan.items,
        (products) => importProducts({ organizationId, products, dryRun: true, options: serverOptions(chosen) }),
        (done) => {
          const total = plan.items.length;
          setPhase({ step: "working", label: t`Conferindo ${done} de ${total}…` });
        },
      );
      setPhase({ step: "preview", plan, preview });
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível ler o arquivo.`));
      setPhase({ step: "pick" });
    }
  };

  const check = async (next: File | null) => {
    setFile(next);
    if (!next) {
      setText(null);
      setPhase({ step: "pick" });
      return;
    }
    if (next.size > MAX_FILE_BYTES) return;
    fileName.current = next.name;
    setPhase({ step: "working", label: t`Lendo o arquivo…` });
    try {
      const source = /\.xlsx?$/i.test(next.name) ? await xlsxFileToCsv(next) : await next.text();
      setText(source);
      await analyze(source, options);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível ler o arquivo.`));
      setPhase({ step: "pick" });
    }
  };

  /** Mudar uma escolha que altera a leitura ou a conferência refaz a conferência. */
  const changeSettings = (next: ImportSettings) => {
    setSettings(next);
    saveImportSettings(storage(), organizationId, next);
    const reread =
      next.options.emptyCells !== options.emptyCells ||
      next.options.duplicates !== options.duplicates ||
      next.options.creation !== options.creation ||
      next.options.priceAlertPercent !== options.priceAlertPercent ||
      next.options.updateFields.join() !== options.updateFields.join();
    if (reread && text !== null && phase.step === "preview") void analyze(text, next.options);
  };

  const apply = async (plan: ReadyPlan, preview: ImportTotals) => {
    let backupInfo: { jobId: Id<"exportJobs">; fileName: string } | undefined;
    try {
      if (backup) {
        setPhase({ step: "working", label: t`Guardando uma cópia…` });
        const jobId = await createExport({ organizationId, format: "csv" });
        const job = await waitForJob(async () => {
          const jobs = (await convex.query(api.catalogExport.listExports, { organizationId })) as Array<{
            _id: Id<"exportJobs">;
            status: "queued" | "running" | "completed" | "failed" | "expired";
            error?: string;
            resultFileName?: string;
          }>;
          return jobs.find((item) => item._id === jobId);
        });
        backupInfo = { jobId, fileName: job.resultFileName ?? "produtos-antes.csv" };
        const url = await convex.query(api.catalogExport.downloadUrl, { organizationId, jobId });
        setBackupUrl(url);
      }
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível guardar a cópia. Nada foi importado.`));
      setPhase({ step: "preview", plan, preview });
      return;
    }
    setPhase({ step: "working", label: t`Importando…` });
    let runId: Id<"catalogImportRuns"> | null = null;
    try {
      runId = await startRun({ organizationId, fileName: fileName.current || undefined });
      const rid = runId;
      const result = await runImport(
        plan.items,
        (products) => importProducts({ organizationId, products, dryRun: false, options: serverOptions(options), runId: rid }),
        (done) => {
          const total = plan.items.length;
          setPhase({ step: "working", label: t`Importando ${done} de ${total}…` });
        },
      );
      let missingChanged = 0;
      let missingErrors: BulkTotals["errors"] = [];
      if (missing !== "none") {
        // Quem acabou de ser criado já está no arquivo, então nunca entra aqui.
        const ids = missingProducts(rows, plan.fileCodes, missing).map((row) => row._id);
        const change = missing === "hide" ? ({ kind: "visible", visible: false } as const) : ({ kind: "availability", availability: "unavailable" } as const);
        const done = await runBulk(
          ids as Id<"catalogItems">[],
          (productIds) => bulkUpdate({ organizationId, productIds, change, runId: rid }),
          (n) => {
            const total = ids.length;
            setPhase({ step: "working", label: t`Ajustando o que está fora da planilha… ${n} de ${total}` });
          },
        );
        missingChanged = done.updated;
        missingErrors = done.errors;
      }
      await finishRun({ organizationId, runId: rid, created: result.created, updated: result.updated, missingChanged });
      toast.success(t`Importação concluída`);
      setPhase({ step: "done", runId: rid, result, invalid: [...plan.errors, ...result.errors], missingChanged, missingErrors, backup: backupInfo });
    } catch (e) {
      // Os lotes já gravados ficam (e podem ser desfeitos pela lista de importações); reimportar o mesmo arquivo não duplica.
      toast.error(mutationErrorMessage(e, t`Não foi possível terminar. Importe o mesmo arquivo de novo para completar, ou desfaça a importação.`));
      setPhase({ step: "pick" });
      setFile(null);
      setText(null);
    }
  };

  /** Desfaz uma importação em lotes até acabar. */
  const undo = async (runId: Id<"catalogImportRuns">) => {
    setUndoing(runId);
    try {
      let reverted = 0;
      let skipped = 0;
      let step: Awaited<ReturnType<typeof undoRun>> | undefined;
      for (let i = 0; i < UNDO_MAX_CALLS; i++) {
        step = await undoRun({ organizationId, runId });
        reverted += step.reverted;
        skipped += step.skipped;
        if (step.done) break;
      }
      // Parou no teto de chamadas com a rodada ainda pela metade: não é "desfeita".
      if (step?.status === "undoing") {
        toast.error(t`Não foi possível desfazer. Tente de novo: o que já voltou não se repete.`);
        return;
      }
      const back = formatCount(reverted);
      const kept = formatCount(skipped);
      const items = vocab.of(reverted);
      setTriedUndo((current) => new Set(current).add(runId));
      if (step?.partial) {
        toast.warning(t`Desfeita em parte: ${back} ${items} voltaram. Veja o que faltou em Importações recentes.`);
      } else {
        toast.success(
          skipped > 0
            ? t`Importação desfeita. Voltaram: ${back} ${items}. Com edição posterior, sem mudança: ${kept}.`
            : t`Importação desfeita. Voltaram: ${back} ${items}.`,
        );
      }
      setPhase((current) => (current.step === "done" && current.runId === runId ? { step: "pick" } : current));
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível desfazer. Tente de novo: o que já voltou não se repete.`));
    } finally {
      setUndoing(null);
    }
  };

  const downloadTemplate = async () => {
    try {
      const { buildCatalogTemplateXlsx } = await import("../../../convex/lib/catalogExportFile");
      // Os campos do ramo lidos na hora: o modelo nunca sai sem uma coluna só porque a lista ainda carregava.
      const defs = await convex.query(api.catalogFields.listFieldDefs, { organizationId });
      saveBlob(
        new Blob([buildCatalogTemplateXlsx(defs, { canEditAll }) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
        "hnbcrm-produtos-modelo.xlsx",
      );
    } catch {
      toast.error(t`Não foi possível gerar a planilha modelo.`);
    }
  };

  const busy = phase.step === "working" || undoing !== null;
  const createdCount = phase.step === "done" ? formatCount(phase.result.created) : "";
  const createdItems = phase.step === "done" ? vocab.of(phase.result.created) : "";
  const presetId = detectPreset(settings);
  const recognized = recognizedColumnsHint(canEditAll, (fieldDefs ?? []).map((def) => def.label));

  const optionsForm = (
    <ImportSettingsForm
      settings={settings}
      presetId={presetId}
      advanced={advanced}
      onAdvanced={setAdvanced}
      backup={backup}
      onBackup={setBackup}
      canExport={canExport}
      canEditAll={canEditAll}
      onChange={changeSettings}
      disabled={busy}
    />
  );

  return (
    <Modal open onClose={busy ? () => undefined : onClose} title={t`Importar ${many}`} className={MODAL_CLASS}>
      <div className="space-y-4">
        {phase.step === "pick" && (
          <>
            <p className="text-sm text-text-secondary">
              <Trans>Envie um arquivo CSV ou Excel com ao menos as colunas <strong>nome</strong> e <strong>preco</strong>. A planilha exportada pelo
              próprio catálogo volta sem ajustes.</Trans>
            </p>
            <p className="text-xs text-text-muted">
              <Trans>Também são reconhecidas: {recognized}. As demais são ignoradas.</Trans>
            </p>
            {!canEditAll && (
              <p className="rounded-card border border-border bg-surface-sunken p-3 text-sm text-text-primary">
                <Trans>A planilha cria e atualiza só o que está em seu nome: linhas de outra pessoa ou da empresa aparecem como erro.</Trans>
              </p>
            )}
            <div className="flex justify-start">
              <Button variant="secondary" size="sm" onClick={() => void downloadTemplate()}>
                <Trans><FileSpreadsheet size={16} aria-hidden="true" />
                Baixar planilha modelo</Trans>
              </Button>
            </div>
            {optionsForm}
            <FileDropZone file={file} onFileChange={(f) => void check(f)} accept=".csv,.xlsx,.xls" maxSizeBytes={MAX_FILE_BYTES} />
            <RecentRuns
              runs={runs}
              undoing={undoing}
              canFinish={canEditAll && access.seesManagement}
              tried={triedUndo}
              onUndo={setToUndo}
            />
          </>
        )}
        {phase.step === "working" && (
          <div role="status" className="flex flex-col items-center gap-3 py-8">
            <Spinner size="lg" />
            <p className="text-sm text-text-secondary tabular-nums">{undoing ? t`Desfazendo a importação…` : phase.label}</p>
          </div>
        )}
        {undoing !== null && phase.step !== "working" && (
          <div role="status" className="flex flex-col items-center gap-3 py-8">
            <Spinner size="lg" />
            <p className="text-sm text-text-secondary"><Trans>Desfazendo a importação…</Trans></p>
          </div>
        )}
        {phase.step === "preview" && undoing === null && (
          <Preview
            vocab={vocab}
            phase={phase}
            settings={settings}
            rows={rows}
            listComplete={listComplete}
            canEditAll={canEditAll}
            optionsForm={optionsForm}
            money={money}
            confirmAlerts={confirmAlerts}
            onConfirmAlerts={setConfirmAlerts}
            onChangeFile={() => void check(null)}
            onApply={() => void apply(phase.plan, phase.preview)}
          />
        )}
        {phase.step === "done" && undoing === null && (
          <>
            <Totals
              items={[
                [t`Criações`, phase.result.created],
                [t`Atualizações`, phase.result.updated],
                [t`Sem mudança`, phase.result.unchanged],
                ...(phase.result.skipped > 0 ? ([[t`Sem alterar`, phase.result.skipped]] as [string, number][]) : []),
                ...(phase.result.notCreated > 0 ? ([[t`Fora da criação`, phase.result.notCreated]] as [string, number][]) : []),
                ...(missing !== "none" ? ([[missing === "hide" ? t`Ocultações (fora da planilha)` : t`Indisponíveis (fora da planilha)`, phase.missingChanged]] as [string, number][]) : []),
                [t`Com erro`, phase.invalid.length + phase.missingErrors.length],
              ]}
            />
            {options.creation === "hidden" && phase.result.created > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface-sunken p-3">
                <p className="text-sm text-text-secondary">
                  <Trans>Fora do atendimento por enquanto: {createdCount} {createdItems}. O atendente só oferece depois que você mostrar.</Trans>
                </p>
                {onViewHidden && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      onViewHidden();
                      onClose();
                    }}
                  >
                    <Trans>Ver o que está oculto</Trans>
                  </Button>
                )}
              </div>
            )}
            <ErrorList errors={phase.invalid} />
            <MissingErrorList errors={phase.missingErrors} />
            {phase.backup && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface-sunken p-3">
                <p className="text-sm text-text-secondary"><Trans>A cópia de antes da importação fica guardada por 7 dias.</Trans></p>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!backupUrl}
                  onClick={() =>
                    backupUrl &&
                    toast.promise(downloadFromUrl(backupUrl, phase.backup!.fileName), {
                      loading: t`Baixando…`,
                      success: t`Cópia baixada`,
                      error: t`Não foi possível baixar a cópia.`,
                    })
                  }
                >
                  <Trans><Download size={16} aria-hidden="true" />
                  Baixar a cópia</Trans>
                </Button>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setToUndo(phase.runId)}>
                <Trans><Undo2 size={16} aria-hidden="true" />
                Desfazer esta importação</Trans>
              </Button>
              <Button onClick={onClose}><Trans>Concluir</Trans></Button>
            </div>
          </>
        )}
      </div>
      <ConfirmDialog
        open={toUndo !== null}
        onClose={() => setToUndo(null)}
        onConfirm={() => {
          const id = toUndo;
          setToUndo(null);
          if (id) void undo(id);
        }}
        title={t`Desfazer a importação`}
        description={t`O que ela criou será removido e o que ela alterou volta ao que era. O que você editou depois da importação fica como está.`}
        confirmLabel={t`Desfazer`}
        variant="danger"
      />
    </Modal>
  );
}

function ImportSettingsForm({
  settings,
  presetId,
  advanced,
  onAdvanced,
  backup,
  onBackup,
  canExport,
  canEditAll,
  onChange,
  disabled,
}: {
  settings: ImportSettings;
  presetId: PresetId | null;
  advanced: boolean;
  onAdvanced: (open: boolean) => void;
  backup: boolean;
  onBackup: (on: boolean) => void;
  canExport: boolean;
  canEditAll: boolean;
  onChange: (next: ImportSettings) => void;
  disabled: boolean;
}) {
  const { options, missing } = settings;
  const setOptions = (over: Partial<ImportOptions>) => onChange({ ...settings, options: { ...options, ...over } });
  const preset = IMPORT_PRESETS.find((item) => item.id === presetId);
  const toggleField = (field: UpdateField, on: boolean) =>
    setOptions({ updateFields: UPDATE_FIELDS.filter((item) => (item === field ? on : options.updateFields.includes(item))) });
  const percentText = options.priceAlertPercent === 0 ? "" : String(options.priceAlertPercent).replace(".", ",");

  return (
    <fieldset className="space-y-3 rounded-card border border-border bg-surface-sunken p-3" disabled={disabled}>
      <legend className="px-1 text-[13px] font-medium text-text-secondary"><Trans>Como importar</Trans></legend>
      <Select
        label={t`Modo`}
        value={presetId ?? "personalizado"}
        onValueChange={(v) => v !== "personalizado" && onChange(applyPreset(v as PresetId, settings))}
        options={[...IMPORT_PRESETS.map((item) => ({ value: item.id, label: item.label })), { value: "personalizado", label: t`Personalizado`, disabled: true }]}
        hint={preset?.description ?? t`Combinação própria das opções abaixo.`}
      />
      <ul className="space-y-0.5 text-xs text-text-muted">
        {describeSettings(settings).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <Button variant="ghost" size="sm" aria-expanded={advanced} onClick={() => onAdvanced(!advanced)}>
        {advanced ? t`Ocultar opções` : t`Personalizar opções`}
      </Button>
      {advanced && (
        <div className="space-y-3 border-t border-border pt-3">
          <Select
            label={t`O que já existe (mesmo código)`}
            value={options.duplicates}
            onValueChange={(v) => setOptions({ duplicates: v as ImportOptions["duplicates"] })}
            options={[
              { value: "update", label: t`Atualizar com os dados da planilha` },
              { value: "skip", label: t`Não mexer: só criar o que é novo` },
            ]}
          />
          {options.duplicates === "update" && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-medium text-text-secondary"><Trans>Campos que a importação pode alterar</Trans></p>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setOptions({ updateFields: [...UPDATE_FIELDS] })}>
                    <Trans>Marcar todos</Trans>
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setOptions({ updateFields: [] })}>
                    <Trans>Desmarcar todos</Trans>
                  </Button>
                </div>
              </div>
              <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                {UPDATE_FIELDS.filter((field) => canEditAll || field !== "owner").map((field) => (
                  <Checkbox
                    key={field}
                    containerClassName="coarse:min-h-11 items-center"
                    label={tServer(UPDATE_FIELD_LABELS[field])}
                    checked={options.updateFields.includes(field)}
                    onChange={(e) => toggleField(field, e.target.checked)}
                  />
                ))}
              </div>
              <p className="text-xs text-text-muted"><Trans>O que ficar desmarcado continua como está no que já existe.</Trans></p>
            </div>
          )}
          <Select
            label={t`O que é novo`}
            value={options.creation}
            onValueChange={(v) => setOptions({ creation: v as ImportOptions["creation"] })}
            options={[
              { value: "hidden", label: t`Criar fora do atendimento (até você revisar)` },
              { value: "create", label: t`Criar como a planilha diz (coluna Visível)` },
              { value: "skip", label: t`Não criar` },
            ]}
          />
          <Select
            label={t`Célula vazia na planilha`}
            value={options.emptyCells}
            onValueChange={(v) => setOptions({ emptyCells: v as ImportOptions["emptyCells"] })}
            options={[
              { value: "keep", label: t`Manter o que já está no sistema` },
              { value: "clear", label: t`Apagar o que está no sistema` },
            ]}
            hint={t`Vale para marca, categoria, descrição, preço original, apelidos, etiquetas, variações e atributos. Nome, preço, disponibilidade, visibilidade e fotos nunca são apagados por célula vazia.`}
          />
          <Select
            label={t`O que não está na planilha`}
            value={missing}
            onValueChange={(v) => onChange({ ...settings, missing: v as MissingAction })}
            options={[
              { value: "none", label: t`Não mexer` },
              { value: "hide", label: t`Esconder do atendimento` },
              { value: "unavailable", label: t`Marcar como indisponível` },
            ]}
            hint={t`Nunca exclui nada.`}
          />
          <Input
            label={t`Avisar quando um preço mudar mais de (%)`}
            inputMode="decimal"
            placeholder={t`Sem aviso`}
            value={percentText}
            onChange={(e) => {
              const value = Number(e.target.value.replace(",", ".").replace("%", "").trim());
              setOptions({ priceAlertPercent: e.target.value.trim() === "" ? 0 : Number.isFinite(value) && value >= 0 ? Math.min(value, 100_000) : options.priceAlertPercent });
            }}
          />
        </div>
      )}
      {canExport ? (
        <Checkbox
          containerClassName="coarse:min-h-11 items-center"
          label={t`Guardar uma cópia antes de gravar`}
          description={t`Fica no histórico de exportações por 7 dias. Além disso, a importação pode ser desfeita depois.`}
          checked={backup}
          onChange={(e) => onBackup(e.target.checked)}
        />
      ) : (
        <p className="text-xs text-text-muted"><Trans>A importação pode ser desfeita depois pela lista de importações recentes.</Trans></p>
      )}
    </fieldset>
  );
}

function RecentRuns({
  runs,
  undoing,
  canFinish,
  tried,
  onUndo,
}: {
  runs: Array<RunLike & { _id: Id<"catalogImportRuns">; fileName?: string; created: number; updated: number; missingChanged: number; createdAt: number }> | undefined;
  undoing: Id<"catalogImportRuns"> | null;
  canFinish: boolean;
  tried: ReadonlySet<string>;
  onUndo: (id: Id<"catalogImportRuns">) => void;
}) {
  if (!runs || runs.length === 0) return null;
  return (
    <div className="space-y-2">
      <p className="text-[13px] font-medium text-text-secondary"><Trans>Importações recentes</Trans></p>
      <ul className="divide-y divide-border rounded-card border border-border">
        {runs.slice(0, 5).map((run) => {
          const created = formatCount(run.created);
          const updated = formatCount(run.updated);
          const outside = formatCount(run.missingChanged);
          const view = describeRun(run, { canFinish, tried: tried.has(run._id) });
          return (
            <li key={run._id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="min-w-0 flex-1 basis-48 text-sm">
                <p className="truncate font-medium text-text-primary">{run.fileName ?? t`Planilha`}</p>
                <p className="text-xs text-text-muted tabular-nums">
                  {formatDateTime(run.createdAt)} · <Trans>Criações: {created}</Trans> · <Trans>Atualizações: {updated}</Trans>
                  {run.missingChanged > 0 ? ` · ${t`${outside} fora da planilha`}` : ""} · {view.label}
                </p>
                {view.note && <p className="mt-1 text-xs text-semantic-warning">{view.note}</p>}
              </div>
              {view.action && (
                <Button size="sm" variant="secondary" disabled={undoing !== null} onClick={() => onUndo(run._id)}>
                  <Undo2 size={16} aria-hidden="true" />
                  {view.action === "finish" ? <Trans>Concluir o desfazer</Trans> : <Trans>Desfazer</Trans>}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Preview({
  vocab,
  phase,
  settings,
  rows,
  listComplete,
  canEditAll,
  optionsForm,
  money,
  confirmAlerts,
  onConfirmAlerts,
  onChangeFile,
  onApply,
}: {
  vocab: CatalogVocab;
  phase: Extract<Phase, { step: "preview" }>;
  settings: ImportSettings;
  rows: CatalogRow[];
  listComplete: boolean;
  canEditAll: boolean;
  optionsForm: React.ReactNode;
  money: (cents: number) => string;
  confirmAlerts: boolean;
  onConfirmAlerts: (on: boolean) => void;
  onChangeFile: () => void;
  onApply: () => void;
}) {
  const { plan, preview } = phase;
  const { options, missing } = settings;
  const outside = missingProducts(rows, plan.fileCodes, missing);
  const warning = missingWarning(rows.length, outside.length, !canEditAll, vocab.labels);
  const recognized = mappedHeaders(plan.mapping, canEditAll).join(", ");
  const changed = DIFF_FIELDS.filter((field) => (preview.diff.fields[field] ?? 0) > 0);
  const alerts = preview.diff.priceAlertCount;
  const nothing = preview.created + preview.updated === 0 && outside.length === 0;
  const waitingList = missing !== "none" && !listComplete;
  const needsConfirm = alerts > 0 && !confirmAlerts;
  const createdCount = formatCount(preview.created);
  const createdItems = vocab.of(preview.created);
  const outsideItems = vocab.of(outside.length);
  const ignored = plan.mapping.ignored.join(", ");
  const alertCount = formatCount(alerts);
  const alertLimit = options.priceAlertPercent.toLocaleString(formatLocale());
  const moreAlerts = formatCount(Math.max(0, alerts - ALERT_EXAMPLES));
  const priceCount = formatCount(preview.diff.priceChangeCount);
  const morePrices = formatCount(Math.max(0, preview.diff.priceChangeCount - PRICE_EXAMPLES));
  const outsideCount = formatCount(outside.length);
  const moreOutside = formatCount(Math.max(0, outside.length - MISSING_EXAMPLES));

  return (
    <>
      <Totals
        items={[
          [t`Linhas no arquivo`, plan.total],
          [t`A criar`, preview.created],
          [t`A atualizar`, preview.updated],
          [t`Sem mudança`, preview.unchanged],
          ...(options.duplicates === "skip" ? ([[t`Ficam como estão`, preview.skipped]] as [string, number][]) : []),
          ...(options.creation === "skip" ? ([[t`Fora da criação`, preview.notCreated]] as [string, number][]) : []),
          [t`Com erro`, plan.errors.length + preview.errors.length],
        ]}
      />
      {options.creation === "hidden" && preview.created > 0 && (
        <p className="text-xs text-text-secondary">
          <Trans>Vão entrar fora do atendimento: {createdCount} {createdItems}. O atendente só oferece depois que você mostrar.</Trans>
        </p>
      )}
      <p className="text-xs text-text-secondary"><Trans>Colunas reconhecidas: {recognized}</Trans></p>
      {!canEditAll && (
        <p className="text-xs text-text-secondary">
          <Trans>Só o que está em seu nome é criado e atualizado. Linhas de outra pessoa ou da empresa ficam de fora.</Trans>
        </p>
      )}
      {plan.mapping.ignored.length > 0 && <p className="text-xs text-text-muted"><Trans>Colunas ignoradas: {ignored}</Trans></p>}

      {changed.length > 0 && (
        <div className="rounded-card border border-border bg-surface-sunken p-3">
          <p className="text-sm font-medium text-text-primary"><Trans>O que muda com a atualização</Trans></p>
          <p className="mt-1 text-xs text-text-secondary tabular-nums">
            {changed.map((field) => `${tServer(DIFF_FIELD_LABELS[field])} (${formatCount(preview.diff.fields[field])})`).join(" · ")}
          </p>
        </div>
      )}

      {alerts > 0 && (
        <div role="alert" className="space-y-2 rounded-card border border-semantic-error/40 bg-semantic-error/5 p-3">
          <p className="text-sm font-medium text-text-primary tabular-nums">
            {alerts === 1 ? t`${alertCount} preço muda mais de ${alertLimit}%` : t`${alertCount} preços mudam mais de ${alertLimit}%`}
          </p>
          <ul className={PRICE_LIST_CLASS}>
            {preview.diff.priceAlerts.slice(0, ALERT_EXAMPLES).map((c) => (
              <li key={c.code} className={PRICE_CARD_CLASS}>
                <span className="block break-words text-text-primary">{c.name}</span>
                {money(c.beforeCents)} → {money(c.afterCents)} ({c.percent.toLocaleString(formatLocale())}%)
              </li>
            ))}
          </ul>
          {alerts > ALERT_EXAMPLES && <p className="text-xs text-text-muted"><Trans>E mais {moreAlerts}.</Trans></p>}
          <Checkbox
            containerClassName="coarse:min-h-11 items-center"
            label={t`Conferi esses reajustes e quero continuar`}
            description={t`Um preço fora do normal costuma ser erro de vírgula na planilha.`}
            checked={confirmAlerts}
            onChange={(e) => onConfirmAlerts(e.target.checked)}
          />
        </div>
      )}

      {preview.diff.priceChangeCount > 0 && alerts < preview.diff.priceChangeCount && (
        <div className="rounded-card border border-semantic-warning/30 bg-semantic-warning/5 p-3">
          <p className="text-sm font-medium text-text-primary tabular-nums">
            {preview.diff.priceChangeCount === 1 ? t`${priceCount} preço muda` : t`${priceCount} preços mudam`}
          </p>
          <ul className={`mt-1 ${PRICE_LIST_CLASS}`}>
            {preview.diff.priceChanges.slice(0, PRICE_EXAMPLES).map((c) => (
              <li key={c.code} className={PRICE_CARD_CLASS}>
                <span className="block break-words text-text-primary">{c.name}</span>
                {money(c.beforeCents)} → {money(c.afterCents)}
              </li>
            ))}
          </ul>
          {preview.diff.priceChangeCount > PRICE_EXAMPLES && (
            <p className="mt-1 text-xs text-text-muted"><Trans>E mais {morePrices}.</Trans></p>
          )}
        </div>
      )}

      {missing !== "none" && (
        <div className="rounded-card border border-border bg-surface-sunken p-3">
          <p className="text-sm font-medium text-text-primary tabular-nums">
            {!listComplete
              ? t`Carregando a lista…`
              : !canEditAll
                ? missing === "hide"
                  ? t`Em seu nome e fora da planilha: ${outsideCount} ${outsideItems}. Vão sair do atendimento.`
                  : t`Em seu nome e fora da planilha: ${outsideCount} ${outsideItems}. Vão ficar como indisponíveis.`
                : missing === "hide"
                  ? t`Fora da planilha: ${outsideCount} ${outsideItems}. Vão sair do atendimento.`
                  : t`Fora da planilha: ${outsideCount} ${outsideItems}. Vão ficar como indisponíveis.`}
          </p>
          {outside.length > 0 && (
            <p className="mt-1 text-xs text-text-secondary">
              {outside.slice(0, MISSING_EXAMPLES).map((row) => row.name).join(", ")}
              {outside.length > MISSING_EXAMPLES ? ` ${t`e mais ${moreOutside}`}` : ""}
            </p>
          )}
          {warning && (
            <p role="alert" className="mt-2 text-xs text-semantic-warning">
              {warning}
            </p>
          )}
        </div>
      )}

      <ErrorList errors={[...plan.errors, ...preview.errors]} />
      {optionsForm}
      <p className="text-sm text-text-secondary"><Trans>Nada foi gravado ainda. As linhas com erro ficam de fora.</Trans></p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onChangeFile}>
          <Trans>Trocar arquivo</Trans>
        </Button>
        <Button disabled={nothing || waitingList || needsConfirm} onClick={onApply}>
          <Trans>Importar</Trans>
        </Button>
      </div>
    </>
  );
}

const PRICE_LIST_CLASS = "grid gap-2 text-xs text-text-secondary tabular-nums sm:grid-cols-2";
const PRICE_CARD_CLASS = "rounded-field border border-border bg-surface-raised p-2";

function Totals({ items }: { items: [string, number][] }) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-card border border-border bg-surface-sunken p-3">
          <dt className="text-xs text-text-muted">{label}</dt>
          <dd className="text-lg font-semibold tabular-nums text-text-primary">{formatCount(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function LineNumber({ line }: { line: number }) {
  return <Trans>Linha {line}</Trans>;
}

/** O que "ocultar o que está fora da planilha" não conseguiu mudar: são itens do catálogo, sem linha no arquivo. */
function MissingErrorList({ errors }: { errors: BulkTotals["errors"] }) {
  if (errors.length === 0) return null;
  const more = errors.length - MAX_ERRORS_SHOWN;
  return (
    <div className="rounded-card border border-semantic-warning/30 bg-semantic-warning/5 p-3">
      <p className="mb-2 text-sm text-text-primary"><Trans>Fora da planilha e não alterados:</Trans></p>
      <ul className="space-y-1 text-xs text-text-secondary">
        {errors.slice(0, MAX_ERRORS_SHOWN).map((e) => (
          <li key={e.itemId} className="rounded-field border border-border bg-surface-raised p-2">
            <span className="block break-words text-text-primary">{e.name || t`sem nome`}</span>
            {tServer(e.message)}
          </li>
        ))}
      </ul>
      {more > 0 && <p className="mt-2 text-xs text-text-muted"><Trans>E mais {more}.</Trans></p>}
    </div>
  );
}

function ErrorList({ errors }: { errors: ImportLineError[] }) {
  if (errors.length === 0) return null;
  const more = errors.length - MAX_ERRORS_SHOWN;
  return (
    <div className="rounded-card border border-semantic-warning/30 bg-semantic-warning/5 p-3">
      <ul className="space-y-1 text-xs text-text-secondary">
        {errors.slice(0, MAX_ERRORS_SHOWN).map((e) => (
          <li key={`${e.line}:${e.message}`} className="rounded-field border border-border bg-surface-raised p-2">
            <span className="block break-words text-text-primary">
              <span className="tabular-nums"><LineNumber line={e.line} /></span> · {e.name || t`sem nome`}
            </span>
            {e.message}
          </li>
        ))}
      </ul>
      {errors.length > MAX_ERRORS_SHOWN && <p className="mt-2 text-xs text-text-muted"><Trans>E mais {more}.</Trans></p>}
    </div>
  );
}
