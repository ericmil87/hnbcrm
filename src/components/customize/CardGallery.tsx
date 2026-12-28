import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Check, WandSparkles } from "lucide-react";
import { cardCopy, cardGroupCopy } from "@/components/cards/cardCopy";
import { Button } from "@/components/ui/Button";
import { CollapsibleSection } from "@/components/ui/CollapsibleSection";
import { FilterChips } from "@/components/ui/FilterChips";
import { SearchInput } from "@/components/ui/SearchInput";
import { Skeleton } from "@/components/ui/Skeleton";
import { SlideOver } from "@/components/ui/SlideOver";
import type { BlockedCard, GalleryCard, GalleryGroup, GalleryGroupId } from "@/lib/layoutDraft";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import { WIDGET_CATALOG } from "../../../convex/lib/widgetCatalog";
import { BLOCK_REASONS, GROUP_LABELS } from "./customizeCopy";

export interface CardGalleryProps {
  open: boolean;
  onClose: () => void;
  /** Só o que a pessoa pode ver e a página aceita; `undefined` = ainda conferindo o que a conta tem. */
  groups: readonly GalleryGroup[] | undefined;
  labels: ResolvedLabels;
  onAdd: (card: GalleryCard) => void;
  /** Os que ficaram de fora, com o motivo: aparecem numa seção recolhida em vez de sumirem. */
  blocked?: readonly BlockedCard[];
  /** Entrada do cartão criado em 3 passos. Sem ela, nada aparece. */
  onCreateCard?: () => void;
}

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** Cartões prontos por pergunta: a pergunta é o título, o nome do cartão vem embaixo. */
export function CardGallery({ open, onClose, groups, labels, onAdd, blocked = [], onCreateCard }: CardGalleryProps) {
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<GalleryGroupId | null>(null);
  const wanted = plain(search.trim());
  const matches = ({ widgetId }: Pick<GalleryCard, "widgetId">) => {
    const { title, question, definition } = cardCopy(widgetId, labels);
    return plain(`${title} ${question} ${definition}`).includes(wanted);
  };
  const shown = (groups ?? [])
    .filter((g) => only === null || g.group === only)
    .map((g) => ({ ...g, cards: g.cards.filter(matches) }))
    .filter((g) => g.cards.length > 0);
  const term = search.trim();
  const unavailable = blocked.filter((c) => matches(c) && (only === null || WIDGET_CATALOG[c.widgetId].group === only));

  return (
    <SlideOver open={open} onClose={onClose} title={t`Adicionar cartão`} className="md:w-[640px]">
      <div className="space-y-4 p-4 md:p-6">
        <SearchInput value={search} onValueChange={setSearch} debounceMs={150} placeholder={t`O que você quer saber?`} />
        {groups && groups.length > 1 && (
          <FilterChips
            ariaLabel={t`Assunto`}
            chips={[
              { id: "all", label: t`Todos`, pressed: only === null },
              ...groups.map(({ group }) => ({ id: group, label: GROUP_LABELS[group], pressed: only === group })),
            ]}
            onToggle={(id) => setOnly(groups.find((g) => g.group === id && id !== only)?.group ?? null)}
          />
        )}
        {onCreateCard && (
          <Button variant="secondary" className="min-h-11 w-full" onClick={onCreateCard}>
            <WandSparkles size={18} aria-hidden="true" />
            <Trans>Não achou? Crie um cartão</Trans>
          </Button>
        )}
        {!groups && (
          <div className="space-y-3" aria-busy="true" aria-label={t`Carregando os cartões`}>
            <Skeleton variant="card" className="h-20" />
            <Skeleton variant="card" className="h-20" />
          </div>
        )}
        {shown.map(({ group, cards }) => (
          <section key={group} aria-label={GROUP_LABELS[group]}>
            <h3 className="mb-2 text-sm font-semibold text-text-secondary">{cardGroupCopy(group, labels)}</h3>
            <ul className="divide-y divide-border rounded-card border border-border">
              {cards.map((card) => (
                <GalleryRow key={card.widgetId} card={card} labels={labels} onAdd={onAdd} />
              ))}
            </ul>
          </section>
        ))}
        {groups && shown.length === 0 && (
          <p role="status" className="py-6 text-center text-sm text-text-muted">
            {term
              ? onCreateCard
                ? t`Nenhum cartão com "${term}". Tente outra palavra ou crie o seu.`
                : t`Nenhum cartão com "${term}". Tente outra palavra.`
              : t`Não há cartões para esta página.`}
          </p>
        )}
        {unavailable.length > 0 && (
          <CollapsibleSection title={t`Precisam de algo antes`}>
            <ul className="divide-y divide-border rounded-card border border-border">
              {unavailable.map(({ widgetId, reason }) => {
                const { title, question } = cardCopy(widgetId, labels);
                return (
                  <li key={widgetId} className="p-3">
                    <p className="break-words text-sm font-semibold text-text-secondary">{question}</p>
                    <p className="text-sm text-text-muted">{title}</p>
                    <p className="mt-1 text-xs text-text-secondary">{BLOCK_REASONS[reason]}</p>
                  </li>
                );
              })}
            </ul>
          </CollapsibleSection>
        )}
      </div>
    </SlideOver>
  );
}

function GalleryRow({ card, labels, onAdd }: { card: GalleryCard; labels: ResolvedLabels; onAdd: CardGalleryProps["onAdd"] }) {
  const { title, question, definition } = cardCopy(card.widgetId, labels);
  const present = card.state === "present";
  return (
    <li className="flex items-start gap-3 p-3">
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-semibold text-text-primary">{question}</p>
        <p className="text-sm text-text-secondary">{title}</p>
        <p className="mt-0.5 text-xs text-text-muted">{definition}</p>
      </div>
      {/* O mesmo botão nos três estados: quem adiciona pelo teclado não perde o lugar. */}
      <Button
        variant={present ? "ghost" : "secondary"}
        className="min-h-11 shrink-0"
        aria-disabled={present || undefined}
        aria-label={present ? t`${title}: já na página` : card.state === "hidden" ? t`Mostrar ${title}` : t`Adicionar ${title}`}
        onClick={() => !present && onAdd(card)}
      >
        {present && <Check size={16} aria-hidden="true" />}
        {present ? t`Na página` : card.state === "hidden" ? t`Mostrar` : t`Adicionar`}
      </Button>
    </li>
  );
}
