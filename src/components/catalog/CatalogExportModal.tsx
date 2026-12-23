import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useMemo, useState } from "react";
import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { toast } from "sonner";
import { CheckCircle2, Download } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  CATALOG_COLUMN_KEYS,
  CATALOG_COLUMN_LABELS,
  REQUIRED_COLUMN,
  applyCatalogFilter,
  catalogExportFilterError,
  type CatalogColumnKey,
  type CatalogExportFilter,
  type CatalogExportFormat,
} from "../../../convex/lib/catalogExport";
import { downloadFromUrl } from "@/components/settings/ImportWizard";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { AVAILABILITY_LABELS } from "@/lib/catalogForm";
import { groupsOf, NONE_VALUE, tagGroupsOf, type CatalogRow } from "@/lib/catalogFilters";
import { describeHistoryJob, describeJob, describeListCut, hasActiveExport, priceInputToCents, type HistoryJob } from "@/lib/catalogExportUi";
import { catalogVocab, labelsOf, type CatalogVocab, type ItemLabels } from "@/lib/catalogItemLabel";
import { mutationErrorMessage } from "@/lib/errors";
import { formatCount, formatDateTime } from "@/lib/format";

const LOAD_SIZE = 200;

export interface CatalogExportModalProps {
  organizationId: Id<"organizations">;
  /** Filtro que a tela já tinha; a pessoa pode ajustar. */
  initialFilter?: CatalogExportFilter;
  /** Produtos marcados na tela: viram a primeira opção. */
  selectedIds?: readonly string[];
  onClose: () => void;
}

type Scope = "selecionados" | "filtros";
type Job = HistoryJob & { _id: Id<"exportJobs">; format: "xlsx" | "csv" | "json" };

/** No celular a janela ocupa a tela inteira; no desktop segue o diálogo. */
const MODAL_CLASS = "max-sm:h-full max-sm:max-h-full max-sm:rounded-none max-sm:pt-[env(safe-area-inset-top)] sm:max-w-2xl";

const toText = (cents: number | undefined) => (cents === undefined ? "" : (cents / 100).toFixed(2).replace(".", ","));

export function CatalogExportModal(props: CatalogExportModalProps) {
  const access = useQuery(api.catalog.getViewerAccess, { organizationId: props.organizationId });
  const vocab = catalogVocab(labelsOf(access));
  const { many } = vocab;
  if (access?.canExport) return <ExportFlow {...props} canEditAll={access.canEditAll} vocab={vocab} />;
  return (
    <Modal open onClose={props.onClose} title={t`Exportar ${many}`} className={MODAL_CLASS}>
      {access === undefined ? (
        <div role="status" className="flex justify-center py-8">
          <Spinner size="lg" />
        </div>
      ) : (
        <p className="text-sm text-text-secondary">
          <Trans>Você não tem permissão para exportar {many}. Peça a quem gerencia a equipe.</Trans>
        </p>
      )}
    </Modal>
  );
}

/** Escolhe o que sai (todos, filtros ou seleção), o formato e as colunas; gera e entrega o arquivo. */
function ExportFlow({ organizationId, initialFilter, selectedIds: selectedOnOpen = [], onClose, canEditAll, vocab }: CatalogExportModalProps & { canEditAll: boolean; vocab: CatalogVocab }) {
  const { many } = vocab;
  const convex = useConvex();
  // O que estava marcado quando a janela abriu; mexer na tela por trás não muda o pedido.
  const [selectedIds] = useState<readonly string[]>(() => [...selectedOnOpen]);
  const list = usePaginatedQuery(api.catalog.listProductRows, { organizationId }, { initialNumItems: LOAD_SIZE });
  const { status, loadMore } = list;
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(LOAD_SIZE);
  }, [status, loadMore]);
  const rows = list.results as CatalogRow[];
  const complete = status === "Exhausted";

  const createExport = useMutation(api.catalogExport.createExport);
  const [scope, setScope] = useState<Scope>(selectedIds.length > 0 ? "selecionados" : "filtros");
  const [filter, setFilter] = useState<CatalogExportFilter>(() => {
    const { productIds: _ignored, ...rest } = initialFilter ?? {};
    void _ignored;
    return rest;
  });
  const [minText, setMinText] = useState(() => toText(initialFilter?.minPriceCents));
  const [maxText, setMaxText] = useState(() => toText(initialFilter?.maxPriceCents));
  const [format, setFormat] = useState<CatalogExportFormat>("xlsx");
  const [columns, setColumns] = useState<ReadonlySet<CatalogColumnKey>>(() => new Set(CATALOG_COLUMN_KEYS));
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<Id<"exportJobs"> | null>(null);

  const min = priceInputToCents(minText);
  const max = priceInputToCents(maxText);
  const effective: CatalogExportFilter = useMemo(() => {
    if (scope === "selecionados") return { productIds: [...selectedIds] };
    return {
      ...filter,
      ...(typeof min === "number" ? { minPriceCents: min } : { minPriceCents: undefined }),
      ...(typeof max === "number" ? { maxPriceCents: max } : { maxPriceCents: undefined }),
    };
  }, [scope, selectedIds, filter, min, max]);
  const clean = useMemo(
    () => Object.fromEntries(Object.entries(effective).filter(([, value]) => value !== undefined)) as CatalogExportFilter,
    [effective],
  );

  const priceError = min === null || max === null ? t`Informe um preço, como 29,70` : null;
  const problem = priceError ?? catalogExportFilterError(clean);
  const matching = useMemo(
    () => applyCatalogFilter(rows.map((row) => ({ ...row, hasPhoto: Boolean(row.image) })), clean).length,
    [rows, clean],
  );

  // A aba e os filtros de campo só o servidor aplica: com eles ligados, `matching` é o teto, não o total do arquivo.
  const cut = scope === "filtros" ? describeListCut(clean) : [];
  const categories = useMemo(() => groupsOf(rows, "category"), [rows]);
  const brands = useMemo(() => groupsOf(rows, "brand"), [rows]);
  const tags = useMemo(() => tagGroupsOf(rows), [rows]);
  const groupOptions = (groups: { value: string; count: number }[], all: string, none: string) => [
    { value: "", label: all },
    { value: NONE_VALUE, label: none },
    ...groups.map((g) => ({ value: g.value, label: `${g.value} (${g.count})` })),
  ];

  const jobs = useQuery(api.catalogExport.listExports, { organizationId }) as Job[] | undefined;
  const fieldDefs = useQuery(api.catalogFields.listFieldDefs, { organizationId });
  const fieldNames = (fieldDefs ?? []).map((def) => def.label).join(", ");
  // Sem campo do ramo não há coluna a oferecer; o responsável é de quem alcança o item de qualquer pessoa.
  const offered = CATALOG_COLUMN_KEYS.filter((key) => (key !== "campos" || fieldNames !== "") && (key !== "responsavel" || canEditAll));
  const exporting = hasActiveExport(jobs ?? [], Date.now());
  const job = jobs?.find((item) => item._id === jobId);
  const view = jobId ? describeJob(job) : null;
  const url = useQuery(api.catalogExport.downloadUrl, jobId && view?.state === "ready" ? { organizationId, jobId } : "skip");

  const set = <K extends keyof CatalogExportFilter>(key: K, value: CatalogExportFilter[K]) =>
    setFilter((current) => ({ ...current, [key]: value }));

  const toggleColumn = (key: CatalogColumnKey, on: boolean) =>
    setColumns((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const generate = async () => {
    setBusy(true);
    try {
      const id = await createExport({
        organizationId,
        format,
        // Os ids vêm das linhas do próprio catálogo, que são ids de produto.
        filter: clean as Parameters<typeof createExport>[0]["filter"],
        columns: offered.filter((key) => columns.has(key)),
      });
      setJobId(id);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível gerar o arquivo.`));
    } finally {
      setBusy(false);
    }
  };

  const download = async (job: Job) => {
    try {
      const link = await convex.query(api.catalogExport.downloadUrl, { organizationId, jobId: job._id });
      if (!link) {
        toast.error(t`O arquivo expirou. Gere de novo.`);
        return;
      }
      await downloadFromUrl(link, job.resultFileName ?? "catalogo");
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível baixar o arquivo.`));
    }
  };

  const working = busy || view?.state === "working";
  const exportedCount = view?.state === "ready" ? formatCount(view.rows) : "";
  const exportedItems = view?.state === "ready" ? vocab.of(view.rows) : "";
  const fileName = view?.state === "ready" ? view.fileName : "";
  const selectedCount = formatCount(selectedIds.length);
  const matchingCount = formatCount(matching);
  const totalCount = formatCount(rows.length);

  return (
    <Modal open onClose={working ? () => undefined : onClose} title={t`Exportar ${many}`} className={MODAL_CLASS}>
      <div className="space-y-4">
        {view?.state === "working" && (
          <div role="status" className="flex flex-col items-center gap-3 py-8">
            <Spinner size="lg" />
            <p className="text-sm text-text-secondary tabular-nums">{view.label}</p>
          </div>
        )}

        {view?.state === "ready" && (
          <div className="space-y-4 py-2">
            <div className="flex items-start gap-3 rounded-card border border-semantic-success/30 bg-semantic-success/5 p-3">
              <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-semantic-success" aria-hidden="true" />
              <div className="text-sm">
                <p className="font-medium text-text-primary tabular-nums"><Trans>No arquivo: {exportedCount} {exportedItems}</Trans></p>
                <p className="text-text-secondary">
                  <Trans>O link fica disponível por 7 dias e também aparece em Configurações, em Dados. Edite no Excel e importe de volta pelo
                  próprio Produtos e serviços: as colunas já têm os nomes que a importação entende.</Trans>
                </p>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>
                <Trans>Fechar</Trans>
              </Button>
              <Button
                disabled={!url}
                onClick={() =>
                  url &&
                  toast.promise(downloadFromUrl(url, view.fileName), {
                    loading: t`Baixando…`,
                    success: t`Arquivo baixado`,
                    error: t`Não foi possível baixar o arquivo.`,
                  })
                }
              >
                <Download size={16} aria-hidden="true" />
                <Trans>Baixar {fileName}</Trans>
              </Button>
            </div>
          </div>
        )}

        {view?.state === "failed" && (
          <div className="space-y-4 py-2">
            <p role="alert" className="rounded-card border border-semantic-error/30 bg-semantic-error/5 p-3 text-sm text-text-primary">
              {view.message}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>
                <Trans>Fechar</Trans>
              </Button>
              <Button onClick={() => setJobId(null)}><Trans>Ajustar e tentar de novo</Trans></Button>
            </div>
          </div>
        )}

        {!view && (
          <>
            {selectedIds.length > 0 && (
              <SegmentedControl
                ariaLabel={t`O que exportar`}
                value={scope}
                onValueChange={(v) => setScope(v as Scope)}
                options={[
                  { value: "selecionados", label: t`Só a seleção (${selectedCount})` },
                  { value: "filtros", label: t`Escolher por filtros` },
                ]}
              />
            )}

            {cut.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-surface-sunken p-3">
                <ul className="text-sm text-text-secondary">
                  {cut.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <Button size="sm" variant="secondary" onClick={() => setFilter(({ view: _view, fieldFilters: _fields, ...rest }) => rest)}>
                  <Trans>Tirar esse recorte</Trans>
                </Button>
              </div>
            )}

            {scope === "filtros" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <Input
                    label={t`Buscar por nome, marca, categoria ou código`}
                    value={filter.search ?? ""}
                    onChange={(e) => set("search", e.target.value || undefined)}
                  />
                </div>
                <Select
                  label={t`Categoria`}
                  value={filter.category ?? ""}
                  onValueChange={(v) => set("category", v || undefined)}
                  options={groupOptions(categories, t`Todas`, t`Sem categoria`)}
                />
                <Select
                  label={t`Marca`}
                  value={filter.brand ?? ""}
                  onValueChange={(v) => set("brand", v || undefined)}
                  options={groupOptions(brands, t`Todas`, t`Sem marca`)}
                />
                <Select
                  label={t`Etiqueta`}
                  value={filter.tag ?? ""}
                  onValueChange={(v) => set("tag", v || undefined)}
                  options={groupOptions(tags, t`Todas`, t`Sem etiqueta`)}
                />
                <Select
                  label={t`Disponibilidade`}
                  value={filter.availability ?? ""}
                  onValueChange={(v) => set("availability", (v || undefined) as CatalogExportFilter["availability"])}
                  options={[{ value: "", label: t`Todas` }, ...Object.entries(AVAILABILITY_LABELS).map(([value, label]) => ({ value, label }))]}
                />
                <Select
                  label={t`No atendimento`}
                  value={filter.visibility ?? ""}
                  onValueChange={(v) => set("visibility", (v || undefined) as CatalogExportFilter["visibility"])}
                  options={[
                    { value: "", label: t`Tudo` },
                    { value: "visiveis", label: t`Aparece` },
                    { value: "ocultos", label: t`Não aparece` },
                  ]}
                />
                <Select
                  label={t`Cadastro incompleto`}
                  value={filter.missing ?? ""}
                  onValueChange={(v) => set("missing", (v || undefined) as CatalogExportFilter["missing"])}
                  options={[
                    { value: "", label: t`Não filtrar` },
                    { value: "foto", label: t`Sem foto` },
                    { value: "categoria", label: t`Sem categoria` },
                    { value: "marca", label: t`Sem marca` },
                  ]}
                />
                <div className="grid grid-cols-2 gap-3">
                  <Input label={t`Preço de`} inputMode="decimal" placeholder="0,00" value={minText} onChange={(e) => setMinText(e.target.value)} />
                  <Input label={t`Preço até`} inputMode="decimal" placeholder="0,00" value={maxText} onChange={(e) => setMaxText(e.target.value)} />
                </div>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-[13px] font-medium text-text-secondary"><Trans>Formato</Trans></p>
              <SegmentedControl
                ariaLabel={t`Formato do arquivo`}
                value={format}
                onValueChange={(v) => setFormat(v as CatalogExportFormat)}
                options={[
                  { value: "xlsx", label: t`Excel (.xlsx)` },
                  { value: "csv", label: "CSV" },
                ]}
              />
              <p className="text-xs text-text-muted">
                <Trans>O Excel é o mais seguro: não transforma textos como “4.15” em número. O CSV sai com ponto e vírgula e abre em colunas no Excel em português.</Trans>
              </p>
            </div>

            <fieldset className="space-y-2">
              <legend className="mb-1 text-[13px] font-medium text-text-secondary"><Trans>Colunas</Trans></legend>
              <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                {offered.map((key) => {
                  // Nome da coluna no arquivo (o que a importação reconhece): não é traduzido.
                  const column = CATALOG_COLUMN_LABELS[key];
                  return (
                  <Checkbox
                    key={key}
                    containerClassName="coarse:min-h-11 items-center"
                    label={key === REQUIRED_COLUMN ? t`${column} (necessário para importar de volta)` : column}
                    description={key === "campos" ? t`Uma coluna para cada: ${fieldNames}` : undefined}
                    checked={columns.has(key)}
                    disabled={key === REQUIRED_COLUMN}
                    onChange={(e) => toggleColumn(key, e.target.checked)}
                  />
                  );
                })}
              </div>
            </fieldset>

            {exporting && (
              <p role="status" className="text-sm text-text-secondary">
                <Trans>Há uma exportação em andamento. Espere terminar para gerar outra.</Trans>
              </p>
            )}

            {priceError && (
              <p role="alert" className="text-sm text-semantic-error">
                {priceError}
              </p>
            )}
            {!priceError && problem && (
              <p role="alert" className="text-sm text-semantic-error">
                {problem}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <p role="status" className="text-sm text-text-secondary tabular-nums">
                {!complete
                  ? t`Carregando a lista… ${totalCount}`
                  : cut.length > 0 && matching > 0
                    ? t`O arquivo leva o que atende à aba e aos filtros escolhidos.`
                    : t`Vão no arquivo: ${matchingCount} de ${totalCount} ${many}`}
              </p>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={onClose}>
                  <Trans>Cancelar</Trans>
                </Button>
                <Button onClick={() => void generate()} disabled={!complete || matching === 0 || Boolean(problem) || exporting} loading={busy}>
                  <Trans>Gerar arquivo</Trans>
                </Button>
              </div>
            </div>
            <ExportHistory jobs={jobs} labels={vocab.labels} onDownload={(item) => void download(item)} />
          </>
        )}
      </div>
    </Modal>
  );
}

/** O que o servidor devolve para quem olha (fora da gestão, só o que a própria pessoa pediu). */
function ExportHistory({ jobs, labels, onDownload }: { jobs: Job[] | undefined; labels?: ItemLabels; onDownload: (job: Job) => void }) {
  if (!jobs || jobs.length === 0) return null;
  const now = Date.now();
  return (
    <div className="space-y-2">
      <p className="text-[13px] font-medium text-text-secondary"><Trans>Exportações recentes</Trans></p>
      <ul className="divide-y divide-border rounded-card border border-border">
        {jobs.map((job) => {
          const view = describeHistoryJob(job, now, labels);
          return (
            <li key={job._id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="min-w-0 flex-1 basis-48 text-sm">
                <p className="font-medium text-text-primary tabular-nums">
                  {formatDateTime(job.createdAt)} · {job.format.toUpperCase()}
                </p>
                <p className={view.state === "failed" ? "text-xs text-semantic-error" : "text-xs text-text-muted"}>{view.label}</p>
              </div>
              {view.state === "ready" && (
                <Button size="sm" variant="secondary" onClick={() => onDownload(job)}>
                  <Download size={16} aria-hidden="true" />
                  <Trans>Baixar</Trans>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
