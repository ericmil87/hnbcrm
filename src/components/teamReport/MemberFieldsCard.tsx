import { useRef, useState } from "react";
import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SlidersHorizontal } from "lucide-react";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import { cardCopy } from "@/components/cards/cardCopy";
import { CardFrame } from "@/components/cards/CardFrame";
import { byCount, groupLabel, isLeftover } from "@/components/reports/cards/labels";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Popover } from "@/components/ui/Popover";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { formatCount } from "@/lib/format";
import { emptyCount, MAX_SHEET_FIELDS, shownFields, validChoice, type MemberField, type MemberFieldGroup, type MemberFields } from "@/lib/memberFields";
import { countOfText, percentText } from "@/lib/reportNumbers";
import { memberListPath } from "@/lib/teamLinks";
import type { ListLinkState } from "@/lib/teamSnapshotView";
import { cn } from "@/lib/utils";

/** Opções à vista por campo; as demais abrem no botão e saem sempre na impressão. */
const VISIBLE_OPTIONS = 6;
const FOCUS = "rounded-field focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

export interface MemberFieldsCardProps {
  data: MemberFields | undefined;
  status: "loading" | "ready" | "error";
  /** Campos escolhidos por quem olha; `null` = os mais preenchidos. */
  chosen: readonly string[] | null;
  onChoose: (keys: string[]) => void;
  onRetry: () => void;
}

/** Os leads em atendimento da pessoa pelos campos de seleção da conta. Conta sem campo assim não tem o cartão. */
export function MemberFieldsCard(props: MemberFieldsCardProps & { memberKey: string; labels: ResolvedLabels; linkState: ListLinkState }) {
  const { data, status, chosen, onChoose, memberKey, labels, linkState } = props;
  // Antes da resposta não se sabe se a conta tem campo: nada aparece, para não piscar um cartão que não fica.
  if (status === "loading" || (data && data.fields.length === 0)) return null;
  const copy = cardCopy("member_custom_fields", labels);
  const total = data?.total ?? 0;
  const fields = data ? shownFields(data, chosen) : [];
  const automatic = !data || validChoice(data, chosen).length === 0;
  return (
    <CardFrame
      title={copy.title}
      definition={copy.definition}
      subtitle={automatic ? t`Em atendimento agora, pelos campos mais preenchidos.` : t`Em atendimento agora, pelos campos que você escolheu.`}
      status={!data ? "error" : total === 0 ? "empty" : "ready"}
      emptyText={t`Nada em atendimento agora.`}
      truncated={data?.truncated}
      onRetry={props.onRetry}
      className="h-auto"
    >
      {data && (
        <>
          <FieldChooser data={data} shown={fields.map((f) => f.key)} automatic={automatic} onChoose={onChoose} />
          {fields.length === 0 ? (
            <p className="py-2 text-sm text-text-muted">
              <Trans>Nenhum campo de seleção foi preenchido aqui ainda.</Trans>
            </p>
          ) : (
            <div className="grid gap-x-8 gap-y-5 md:grid-cols-2 print:grid-cols-2">
              {fields.map((field) => (
                <FieldBlock
                  key={field.key}
                  field={field}
                  total={total}
                  truncated={data.truncated}
                  labels={labels}
                  linkState={linkState}
                  hrefOf={(group) => memberListPath(memberKey, { bucket: "field", fieldKey: field.key, fieldGroup: group.key, now: data.now })}
                />
              ))}
            </div>
          )}
        </>
      )}
    </CardFrame>
  );
}

/** "37% sem preencher" ou, com base pequena, "3 de 12 sem preencher". */
export function missingText(field: MemberField, total: number): string | null {
  const missing = emptyCount(field);
  if (missing === 0) return null;
  const part = percentText(missing, total) ?? countOfText(missing, total);
  return t`${part} sem preencher`;
}

function FieldBlock(props: {
  field: MemberField;
  total: number;
  truncated: boolean;
  labels: ResolvedLabels;
  linkState: ListLinkState;
  hrefOf: (group: MemberFieldGroup) => string;
}) {
  const { field, total, truncated, labels, linkState, hrefOf } = props;
  const [all, setAll] = useState(false);
  const groups = [...field.groups].sort(byCount);
  const max = Math.max(1, ...groups.map((g) => g.count));
  const options = groups.filter((g) => !isLeftover(g));
  // Uma opção só atrás do botão ocuparia o mesmo lugar que ela.
  const folded = options.length > VISIBLE_OPTIONS + 1 ? options.slice(VISIBLE_OPTIONS) : [];
  const more = formatCount(folded.length);
  // Com a leitura cortada não há total certo.
  const missing = truncated ? null : missingText(field, total);
  return (
    <div className="min-w-0 print:break-inside-avoid">
      <h3 className="break-words text-sm font-semibold text-text-primary">{field.name}</h3>
      {missing && <p className="text-xs text-text-muted tabular-nums">{missing}</p>}
      <ul className="mt-1">
        {groups.map((group) => {
          const leftover = isLeftover(group);
          return (
            <li key={group.key} className={cn(!all && folded.includes(group) && "hidden print:block")}>
              <Link to={hrefOf(group)} state={linkState} className={cn("flex min-h-11 items-center gap-3 text-sm hover:bg-surface-overlay print:min-h-7", FOCUS)}>
                <span className={cn("w-2/5 min-w-0 shrink-0 break-words", leftover ? "text-text-muted" : "text-text-primary")}>
                  {groupLabel(group, "custom_field", labels)}
                </span>
                <span aria-hidden="true" className="h-2 min-w-0 flex-1">
                  <span className={cn("block h-2 rounded-sm", leftover ? "bg-text-muted/40" : "bg-brand-500")} style={{ width: `${(group.count / max) * 100}%` }} />
                </span>
                <span className="w-10 shrink-0 text-right font-semibold text-text-primary tabular-nums">{formatCount(group.count)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {folded.length > 0 && (
        <Button variant="ghost" size="sm" className="min-h-11 px-2" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? <Trans>Mostrar menos</Trans> : <Trans>Mostrar mais {more} opções</Trans>}
        </Button>
      )}
    </div>
  );
}

function FieldChooser({ data, shown, automatic, onChoose }: { data: MemberFields; shown: string[]; automatic: boolean; onChoose: (keys: string[]) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const isMobile = useMediaQuery("(max-width: 767px)");
  // Com um campo só não há o que escolher.
  if (data.fields.length < 2) return null;
  const full = shown.length >= MAX_SHEET_FIELDS;
  const max = MAX_SHEET_FIELDS;
  const read = formatCount(data.fields.length);
  return (
    <>
      <Button ref={anchor} variant="secondary" size="sm" className="mb-3 min-h-11" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <SlidersHorizontal size={16} aria-hidden="true" />
        <Trans>Escolher campos</Trans>
      </Button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchor={anchor}
        sheet={isMobile}
        role="dialog"
        aria-label={t`Escolher campos`}
        className={isMobile ? "p-4 pb-8" : "w-72 max-w-[calc(100vw-2rem)] p-3"}
      >
        <p className="text-xs text-text-muted">
          <Trans>Até {max} campos. A escolha vale só para você, neste navegador.</Trans>
        </p>
        <ul className="mt-1 max-h-[50dvh] overflow-y-auto">
          {data.fields.map((field) => {
            const on = shown.includes(field.key);
            return (
              <li key={field.key}>
                <Checkbox
                  id={`ficha-campo-${field.key}`}
                  label={field.name}
                  checked={on}
                  disabled={!on && full}
                  onChange={() => onChoose(on ? shown.filter((key) => key !== field.key) : [...shown, field.key])}
                  containerClassName="flex min-h-11 w-full items-center"
                />
              </li>
            );
          })}
        </ul>
        {data.moreFields && (
          <p className="mt-2 text-xs text-text-muted">
            <Trans>A conta tem mais campos de seleção: aqui aparecem os {read} primeiros.</Trans>
          </p>
        )}
        {!automatic && (
          <Button variant="ghost" size="sm" className="mt-2 min-h-11" onClick={() => onChoose([])}>
            <Trans>Voltar aos mais preenchidos</Trans>
          </Button>
        )}
      </Popover>
    </>
  );
}
