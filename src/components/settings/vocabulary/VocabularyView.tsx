import { useEffect, useId, useState } from "react";
import { Pencil } from "lucide-react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { cardCopy } from "@/components/cards/cardCopy";
import { loadCatalogMessages, readInLocale } from "@/i18n";
import { LOCALE_LABEL } from "@/i18n/locale";
import {
  dirtyKeys,
  draftOf,
  editsAfterSave,
  fieldError,
  isInvalid,
  labelsPatch,
  sameWord,
  suggestionsFor,
  withSingular,
  type DraftWord,
  type LabelEdits,
  type WordFieldError,
} from "@/lib/orgLabelsForm";
import { previewSentences, previewWords, type PreviewSentence } from "@/lib/orgLabelsPreview";
import { cn } from "@/lib/utils";
import {
  LABEL_KEYS,
  LABEL_MAX_LENGTH,
  capitalizeLabel,
  resolveLabels,
  type LabelKey,
  type LabelWord,
  type OrgLabels,
  type ResolvedLabels,
} from "../../../../convex/lib/orgLabels";
import { UI_LOCALES, type UiLocale } from "../../../../convex/lib/uiLocale";

/** Order of the design: the closed deal, the contact, the team person. */
const SCREEN_ORDER: readonly LabelKey[] = ["deal", "contact", "member"];

function blockCopy(key: LabelKey): { title: string; hint: string } {
  if (key === "deal") {
    return { title: t`Quando dá certo, você chama de`, hint: t`É o que aparece quando um contato chega à etapa de ganho do funil.` };
  }
  if (key === "contact") {
    return { title: t`Quem está em negociação é`, hint: t`A pessoa que chegou e ainda não fechou.` };
  }
  return { title: t`Quem atende é`, hint: t`Vale para os relatórios. O tipo de acesso em Equipe não muda.` };
}

function errorText(error: WordFieldError | undefined): string | undefined {
  const max = LABEL_MAX_LENGTH;
  if (error === "empty") return t`Preencha este campo.`;
  if (error === "long") return t`Use até ${max} caracteres.`;
  return undefined;
}

const chipClass = (checked: boolean) =>
  cn(
    "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-sm transition-colors",
    "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-surface-raised",
    checked
      ? "border-brand-500 bg-brand-500/10 font-semibold text-text-primary"
      : "border-border font-medium text-text-secondary hover:text-text-primary",
  );

interface WordBlockProps {
  wordKey: LabelKey;
  draft: DraftWord;
  fallback: LabelWord;
  locale: UiLocale;
  ownOpen: boolean;
  onPick: (draft: DraftWord) => void;
  onOwn: () => void;
  onType: (word: LabelWord) => void;
}

function WordBlock({ wordKey, draft, fallback, locale, ownOpen, onPick, onOwn, onType }: WordBlockProps) {
  const name = useId();
  const { title, hint } = blockCopy(wordKey);
  const current = draft ?? fallback;
  const options = suggestionsFor(wordKey, locale, fallback);
  const match = ownOpen ? undefined : options.find((o) => sameWord(o.word, current));
  const own = !match;
  const shown = current.one || "…";

  return (
    <fieldset className="min-w-0">
      <legend className="text-[15px] font-semibold text-text-primary">{title}</legend>
      <p className="mb-2.5 mt-0.5 text-[13px] text-text-muted">{hint}</p>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <label key={option.id} className={chipClass(match?.id === option.id)}>
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={match?.id === option.id}
              onChange={() => onPick(sameWord(option.word, fallback) ? null : option.word)}
            />
            {capitalizeLabel(option.word.one)}
          </label>
        ))}
        <label className={chipClass(own)}>
          <input type="radio" name={name} className="sr-only" checked={own} onChange={onOwn} />
          <Pencil size={16} aria-hidden="true" />
          <Trans>Outra palavra</Trans>
        </label>
      </div>
      {own && (
        <div className="mt-3 space-y-3 rounded-field bg-surface-sunken p-3">
          <div className="grid grid-cols-2 gap-3">
            <FormField label={t`Uma só`} error={errorText(fieldError(current.one))}>
              {(field) => (
                <Input
                  {...field}
                  value={current.one}
                  autoComplete="off"
                  onChange={(e) => onType(withSingular(current, e.target.value, locale))}
                />
              )}
            </FormField>
            <FormField label={t`Mais de uma`} error={errorText(fieldError(current.many))}>
              {(field) => (
                <Input
                  {...field}
                  value={current.many}
                  autoComplete="off"
                  onChange={(e) => onType({ ...current, many: e.target.value })}
                />
              )}
            </FormField>
          </div>
          <div>
            <p aria-hidden="true" className="mb-1.5 text-[13px] font-medium text-text-secondary">
              <Trans>Como você fala?</Trans>
            </p>
            <SegmentedControl
              ariaLabel={t`Como você fala?`}
              // Palavra longa: uma opção por linha, para nenhuma sair cortada no celular.
              className={cn(current.one.length > 12 && "flex-col sm:flex-row")}
              value={current.gender}
              onValueChange={(gender) => onType({ ...current, gender: gender === "f" ? "f" : "m" })}
              options={[
                { value: "f", label: t`nova ${shown}` },
                { value: "m", label: t`novo ${shown}` },
              ]}
            />
          </div>
        </div>
      )}
    </fieldset>
  );
}

function Sentence({ sentence }: { sentence: PreviewSentence }) {
  return (
    <>
      {sentence.parts.map((part, i) =>
        part.word ? (
          <mark key={i} className="rounded bg-brand-500/15 box-decoration-clone px-1 font-semibold text-text-primary">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

/** Titles of two real cards in the language of the preview; `undefined` while its catalog loads. */
function useCardTitles(preview: UiLocale, screen: UiLocale, labels: ResolvedLabels) {
  const [catalogs, setCatalogs] = useState<Partial<Record<UiLocale, Record<string, string>>>>(() => ({}));
  const ready = preview === screen || catalogs[preview] !== undefined;

  useEffect(() => {
    if (ready) return;
    let alive = true;
    // A download that fails only leaves the two card lines out of the preview.
    loadCatalogMessages(preview).then(
      (messages) => alive && setCatalogs((c) => ({ ...c, [preview]: messages })),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [preview, ready]);

  if (!ready) return undefined;
  return readInLocale(preview, catalogs[preview] ?? {}, () => ({
    newLeads: cardCopy("new_leads", labels).title,
    salesByMember: cardCopy("sales_by_member", labels).title,
  }));
}

export interface VocabularyViewProps {
  /** What the account has stored (`settings.labels`). */
  saved: OrgLabels;
  industry?: string;
  /** Language of the screen. */
  locale: UiLocale;
  saving: boolean;
  /** Resolves `true` when the server accepted. */
  onSave: (patch: OrgLabels) => Promise<boolean>;
  onDirtyChange?: (dirty: boolean) => void;
}

export function VocabularyView({ saved, industry, locale, saving, onSave, onDirtyChange }: VocabularyViewProps) {
  const [edits, setEdits] = useState<LabelEdits>(() => ({}));
  const [ownOpen, setOwnOpen] = useState<Partial<Record<LabelKey, boolean>>>(() => ({}));
  const [previewLocale, setPreviewLocale] = useState<UiLocale>(locale);

  const defaults = resolveLabels({ industry, locale });
  const dirty = dirtyKeys(edits, saved).length > 0;
  const invalid = isInvalid(edits, saved);
  const atDefault = LABEL_KEYS.every((key) => draftOf(key, edits, saved) === null);

  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const previewDefaults = resolveLabels({ industry, locale: previewLocale });
  const previewLabels = previewWords({
    deal: draftOf("deal", edits, saved) ?? previewDefaults.deal,
    member: draftOf("member", edits, saved) ?? previewDefaults.member,
    contact: draftOf("contact", edits, saved) ?? previewDefaults.contact,
  });
  const cardTitles = useCardTitles(previewLocale, locale, previewLabels);
  const sentences = previewSentences(previewLocale, previewLabels, cardTitles);

  const setDraft = (key: LabelKey, draft: DraftWord, own: boolean) => {
    setEdits((e) => ({ ...e, [key]: draft }));
    setOwnOpen((o) => ({ ...o, [key]: own }));
  };

  const resetAll = () => {
    setEdits({ deal: null, member: null, contact: null });
    setOwnOpen({});
  };

  const save = async () => {
    const sent = edits;
    if (await onSave(labelsPatch(sent, saved, defaults))) {
      setEdits((current) => editsAfterSave(current, sent));
    }
  };

  const resetButton = (className: string) => (
    <Button variant="ghost" className={cn("min-h-11", className)} onClick={resetAll} disabled={atDefault || saving}>
      <Trans>Voltar ao padrão do ramo</Trans>
    </Button>
  );

  return (
    <div className="space-y-4">
      <div>
        <h2 className="hidden text-lg font-semibold text-text-primary md:block">
          <Trans>Palavras do seu negócio</Trans>
        </h2>
        <p className="max-w-[62ch] text-sm text-text-secondary">
          <Trans>Escolha como a sua equipe fala. Relatórios e Painel passam a usar essas palavras.</Trans>
        </p>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
        <div className="min-w-0 space-y-3">
          <div className="space-y-5 rounded-card border border-border bg-surface-raised p-4 md:p-5">
            {SCREEN_ORDER.map((key, i) => (
              <div key={key} className={cn(i > 0 && "border-t border-border-subtle pt-5")}>
                <WordBlock
                  wordKey={key}
                  draft={draftOf(key, edits, saved)}
                  fallback={defaults[key]}
                  locale={locale}
                  ownOpen={!!ownOpen[key]}
                  onPick={(draft) => setDraft(key, draft, false)}
                  onOwn={() => setOwnOpen((o) => ({ ...o, [key]: true }))}
                  onType={(word) => setDraft(key, word, true)}
                />
              </div>
            ))}
          </div>
          {resetButton("w-full md:hidden")}
        </div>

        <div className="min-w-0 space-y-4">
          <section aria-labelledby="vocabulary-preview" className="rounded-card border border-border bg-surface-raised p-4 md:p-5">
            <h3 id="vocabulary-preview" className="mb-3 text-base font-semibold text-text-primary">
              <Trans>Como vai ficar</Trans>
            </h3>
            <SegmentedControl
              ariaLabel={t`Idioma da prévia`}
              value={previewLocale}
              onValueChange={(value) => setPreviewLocale(value as UiLocale)}
              options={UI_LOCALES.map((value) => ({ value, label: LOCALE_LABEL[value] }))}
            />
            <ul data-testid="vocabulary-preview" lang={previewLocale} className="mt-1.5 divide-y divide-border-subtle">
              {sentences.map((sentence) => (
                <li key={sentence.id} className="py-2.5 text-[15px] leading-relaxed text-text-primary [overflow-wrap:anywhere] last:pb-0">
                  <span className="block text-caption text-text-muted">{sentence.caption}</span>
                  <Sentence sentence={sentence} />
                </li>
              ))}
            </ul>
            <p className="mt-3 text-caption text-text-muted">
              <Trans>A palavra que você escolhe aparece igual nos três idiomas. O padrão do ramo aparece traduzido.</Trans>
            </p>
          </section>
          <section className="space-y-3 rounded-card border border-border bg-surface-raised p-4 text-[13px] text-text-secondary md:p-5">
            <p>
              <strong className="block text-text-primary">
                <Trans>Muda</Trans>
              </strong>
              <Trans>Títulos e frases de Relatórios e Painel.</Trans>
            </p>
            <p>
              <strong className="block text-text-primary">
                <Trans>Não muda</Trans>
              </strong>
              <Trans>Nomes das etapas do funil, tipos de acesso da equipe, integrações e o jeito de a IA conversar com o cliente.</Trans>
            </p>
          </section>
        </div>
      </div>

      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 flex items-center justify-end gap-2 border-t border-border bg-surface-base py-3 md:bottom-0">
        <div className="min-w-0 flex-1">
          <p aria-hidden="true" lang={previewLocale} className="text-caption leading-5 text-text-primary [overflow-wrap:anywhere] md:hidden">
            <Sentence sentence={sentences[0]} />
          </p>
          <p role="status" className="text-caption text-text-muted">
            {invalid ? <Trans>Corrija os campos marcados.</Trans> : dirty ? <Trans>Alterações não salvas</Trans> : null}
          </p>
        </div>
        {resetButton("hidden md:inline-flex")}
        <Button className="min-h-11 shrink-0" onClick={save} loading={saving} disabled={!dirty || invalid}>
          <Trans>Salvar palavras</Trans>
        </Button>
      </div>
    </div>
  );
}
