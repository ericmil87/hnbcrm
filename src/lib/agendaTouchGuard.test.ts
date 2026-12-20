// @vitest-environment node
/**
 * Guardas de toque e layout da Agenda v2 que o jsdom não mede (achados do teste visual no celular, 390 px).
 * Leem o código-fonte: se alguma falhar, leia a mensagem antes de mexer.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXCEPTIONS_COPY } from "./agendaExceptionsCopy";

const root = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) out.push(...tsxFiles(rel));
    else if (rel.endsWith(".tsx") && !rel.endsWith(".test.tsx")) out.push(rel);
  }
  return out;
}

/** Telas da rodada da Agenda no celular: agenda, configurações da agenda, preferências de notificação e o perfil da organização. */
const SCAN_FILES = [
  ...tsxFiles("src/components/agenda"),
  ...tsxFiles("src/components/settings/agenda"),
  ...tsxFiles("src/components/notifications"),
  "src/components/settings/OrgProfilePanel.tsx",
];

describe("Agenda v2: alvos de toque e layout no celular", () => {
  it("fileira de botões que empilha no celular (flex-col-reverse) não usa `flex-1` puro", () => {
    // Em coluna, `flex-1` zera a base e vence a altura do botão: o "Marcar horário" da revisão ficou com 24 px.
    // Use `sm:flex-1` (só vale lado a lado).
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      const src = read(file);
      let from = 0;
      for (;;) {
        const at = src.indexOf("flex-col-reverse", from);
        if (at < 0) break;
        const end = src.indexOf("</div>", at);
        const row = src.slice(at, end < 0 ? undefined : end);
        if (/className="(?:[^"]* )?flex-1(?: [^"]*)?"/.test(row)) bad.push(`${file}: ${row.slice(0, 60).replace(/\s+/g, " ")}`);
        from = at + 1;
      }
    }
    expect(bad).toEqual([]);
  });

  it("a seta Voltar do painel lateral tem 44 px no toque", () => {
    const src = read("src/components/ui/SlideOver.tsx");
    const back = src.slice(src.indexOf("Mobile: back arrow"), src.indexOf('aria-label="Voltar"'));
    expect(back).toContain("coarse:min-h-11");
    expect(back).toContain("coarse:min-w-11");
  });

  it("a faixa de detalhes da conversa quebra linha no celular (o chip Próximo não fica cortado)", () => {
    const src = read("src/components/inbox/ConversationHeader.tsx");
    // O rótulo pode estar como literal ou dentro da macro de tradução (aria-label={t`…`}).
    const at = src.search(/aria-label=(?:"|\{t\w*`)Detalhes da conversa/);
    expect(at).toBeGreaterThan(0);
    const strip = src.slice(src.lastIndexOf("<div", at), at);
    expect(strip).toContain("flex-wrap");
    expect(strip).toContain("md:flex-nowrap");
  });

  it("campos de hora do horário de funcionamento cabem '09:00 AM' (navegador em formato de 12 h)", () => {
    const src = read("src/components/agenda/WeeklyHoursEditor.tsx");
    expect(src).not.toMatch(/type="time"[\s\S]{0,400}?w-28/);
    // `min-w-[8rem] flex-1` + `flex-wrap` na linha: com 2+ turnos em 360 px a lixeira quebra para baixo, nunca sai do cartão.
    expect(src.match(/min-h-11 min-w-\[8rem\] flex-1 rounded-field/g)).toHaveLength(2);
    expect(src).toMatch(/className="flex flex-wrap items-center gap-2"/);
    // O rótulo pode estar como template literal ou dentro da macro de tradução (aria-label={t`…`} / {tr`…`}).
    expect(src).toMatch(/className="ml-auto shrink-0" aria-label=\{t\w*?`Remover turno/);
  });

  it("a visão Semana é a grade própria de 7 colunas (não embute mais a agenda antiga) e a barra tem alvos de 44 px no celular", () => {
    const page = read("src/components/agenda/views/AgendaPageView.tsx");
    expect(page).toContain("AgendaWeekView");
    expect(page).not.toContain("CalendarPage");
    const bar = read("src/components/agenda/views/AgendaToolbar.tsx");
    // Celular: setas, hoje, pendências, visão e menu em 44 px (`!h-11 !w-11`); no computador ficam mais compactos.
    expect(bar.match(/!h-11 !w-11/g)!.length).toBeGreaterThanOrEqual(5);
  });

  it("a página ocupa a altura da tela e só a grade rola (sem rolagem dupla)", () => {
    const page = read("src/components/agenda/views/AgendaPageView.tsx");
    // Altura medida na tela (aviso no topo empurra a página) com o CSS `vh` + `supports-[height:100dvh]:` como ponto de partida.
    expect(page).toContain("useFillHeight");
    expect(page).toContain("supports-[height:100dvh]:h-[calc(100dvh-");
    expect(page).not.toMatch(/[^:\-]h-\[calc\(100dvh/);
    for (const f of ["ResourceDayGrid", "AgendaWeekView"]) {
      const src = read(`src/components/agenda/views/${f}.tsx`);
      expect(src).toContain("data-grid-scroller");
      expect(src).toContain("sticky top-0");
    }
  });

  it("o painel de Pendências tem margem lateral", () => {
    expect(read("src/components/agenda/views/PendingQueuePanel.tsx")).toMatch(/<SlideOver[^>]*bodyClassName="[^"]*\bp-4\b/);
  });

  it("rótulos da agenda não dependem da localidade do navegador (só os formatadores do projeto)", () => {
    const bad: string[] = [];
    const files = [...tsxFiles("src/components/agenda"), ...tsxFiles("src/components/settings/agenda")];
    for (const name of readdirSync(join(root, "src/lib"))) {
      if (/^(agenda|booking|appointment).*\.ts$/.test(name) && !name.endsWith(".test.ts")) files.push(`src/lib/${name}`);
    }
    for (const file of files) {
      const src = read(file);
      // `toLocale*()` sem localidade ou `Intl.*Format()` sem localidade seguem o navegador (ex.: "09:00 AM").
      if (/\.toLocale(?:Date|Time)?String\(\s*(?:\)|undefined|\[\])/.test(src) || /Intl\.(?:DateTimeFormat|NumberFormat)\(\s*(?:\)|undefined)/.test(src) || /navigator\.language/.test(src)) bad.push(file);
    }
    expect(bad).toEqual([]);
  });

  it("<input type=\"time\"> com `flex-1` não fica estreito: exige `min-w-[8rem]` ou `w-32` (cabe '09:00 AM')", () => {
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      const src = read(file);
      for (const m of src.matchAll(/<input\b[\s\S]*?\/>/g)) {
        if (!m[0].includes('type="time"')) continue;
        const cls = /className="([^"]*)"/.exec(m[0])?.[1] ?? "";
        if (/(?:^| )flex-1(?: |$)/.test(cls) && !/min-w-\[8rem\]|(?:^| )w-32(?: |$)/.test(cls)) bad.push(`${file}: ${m[0].replace(/\s+/g, " ").slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("`grid-cols-2` com campo de data exige `min-w-0` nos filhos (o `type=\"date\"` do iOS não cabe em metade da tela)", () => {
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      const src = read(file);
      for (const m of src.matchAll(/<div className="([^"]*(?:^| )grid-cols-2(?: [^"]*)?)">/g)) {
        const end = src.indexOf("</div>", m.index);
        const body = src.slice(m.index, end < 0 ? undefined : end);
        if (/type="date"/.test(body) && !/min-w-0/.test(m[1])) bad.push(`${file}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("`Switch hideLabel` dentro de `.map(` mora num contêiner com `min-h-11` (a área de toque do interruptor não invade a vizinha)", () => {
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      const src = read(file);
      for (const m of src.matchAll(/<Switch\b[\s\S]*?\/>/g)) {
        if (!/\bhideLabel\b/.test(m[0])) continue;
        const before = src.slice(Math.max(0, m.index - 1800), m.index);
        if (!before.includes(".map(")) continue;
        // Contêiner mais próximo ainda aberto (abre/fecha de `<div>` em pilha).
        const stack: string[] = [];
        for (const t of before.matchAll(/<div\b[^>]*>|<\/div>/g)) {
          if (t[0] === "</div>") stack.pop();
          else stack.push(t[0]);
        }
        const tag = stack[stack.length - 1] ?? "";
        if (!/min-h-11|min-h-\[44px\]/.test(tag)) bad.push(`${file}: ${tag.replace(/\s+/g, " ").slice(0, 90)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("o `SegmentedControl` de alvo da exceção cabe em 326 px: rótulos somam no máximo 30 caracteres", () => {
    const labels = Object.values(EXCEPTIONS_COPY.sheet.targetTypes);
    expect(labels.join("").length).toBeLessThanOrEqual(30);
    // O rótulo curto "Um tipo" precisa ser explicado no texto de apoio, que a tela mostra.
    expect(EXCEPTIONS_COPY.sheet.targetHint).toMatch(/todos os recursos de um tipo/);
    expect(read("src/components/settings/agenda/exceptions/ExceptionFormView.tsx")).toContain("t.targetHint");
  });

  it("toast do sonner com duas ações quebra linha no toque (o texto não é espremido)", () => {
    const css = read("src/index.css");
    const coarse = css.slice(css.indexOf("Ações do aviso (toast, sonner)"));
    expect(coarse).toMatch(/\[data-sonner-toast\]\[data-styled='true'\]:has\(\[data-cancel\]\)\s*\{\s*flex-wrap:\s*wrap/);
    expect(coarse).toMatch(/:has\(\[data-cancel\]\) \[data-content\]\s*\{\s*flex:\s*1 1 calc\(100% - /);
    // "Desfazer mesmo assim" (aviso JÁ enviado) volta no toast de duas ações: a quebra de linha acima garante que cabe.
    expect(read("src/components/agenda/detail/useCustomerNotice.tsx")).toContain('"Desfazer mesmo assim"');
  });

  it("o detalhe do agendamento é renderizado DEPOIS da fila de Pendências (os dois são z-50: a ordem no DOM empilha)", () => {
    const src = read("src/components/agenda/views/AgendaPageView.tsx");
    expect(src.indexOf("<AppointmentDetailPanel")).toBeGreaterThan(src.indexOf("<PendingQueuePanel"));
    expect(src.indexOf("<PendingQueuePanel")).toBeGreaterThan(0);
  });

  it("toast com ação de desfazer na agenda só nasce de `undoToastOptions` (ação e 10 s saem juntas; não dá para esquecer a duração)", () => {
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      const src = read(file);
      // Ação escrita à mão (`action: { label: ... }`) ou o objeto antigo `undoAction`: ambos contornam o helper.
      for (const m of src.matchAll(/action:\s*\{\s*label:\s*(?:[^,}]*[uU]ndo|["'`]Desfazer)|action:\s*undoAction|const undoAction\b/g)) bad.push(`${file}: ${m[0]}`);
    }
    expect(bad).toEqual([]);
    const using = SCAN_FILES.filter((f) => read(f).includes("undoToastOptions("));
    expect(using.length).toBeGreaterThanOrEqual(5);
  });

  it("`undoToastOptions` põe UNDO_TOAST_MS por padrão e deixa mudar só de propósito", () => {
    const src = read("src/lib/agendaUndoToast.ts");
    expect(src).toContain("UNDO_TOAST_MS = 10_000");
    expect(src).toMatch(/duration: UNDO_TOAST_MS, \.\.\.\(extra as T\), action/);
  });

  it("o '+N' da semana não estende a área de toque para baixo (invadia o bloco seguinte)", () => {
    const src = read("src/components/agenda/views/AgendaWeekView.tsx");
    expect(src).not.toMatch(/coarse:before:-(?:inset|top)/);
    expect(src).toContain("coarse:before:hidden");
    // No toque a ficha é só indicador (32 px < 44 px): o dia abre pelo cabeçalho, que tem 44 px ou mais.
    expect(src).toContain("coarse:pointer-events-none");
    expect(src).not.toContain("coarse:h-8");
    expect(src).toMatch(/onClick=\{\(\) => onOpenDay\(d\.localDate\)\}[\s\S]{0,200}min-h-12/);
  });

  it("o interruptor 'Ligar Telegram para a equipe' mora numa linha-rótulo de 44 px (o botão sozinho tem 24 px de altura)", () => {
    const src = read("src/components/notifications/TelegramCard.tsx");
    const at = src.indexOf("Ligar Telegram para a equipe");
    const row = src.lastIndexOf("<label", at);
    expect(row).toBeGreaterThan(0);
    expect(src.slice(row, src.indexOf(">", row))).toMatch(/min-h-11|min-h-\[44px\]/);
  });

  it("link de texto solto na frase (`underline` inline dentro de <span>) em Configurações da agenda tem linha própria de 44 px", () => {
    const src = read("src/components/settings/agenda/GeneralSettingsForm.tsx");
    const link = src.match(/<Link className="([^"]*)"[^>]*>Configurações › Dados da empresa/);
    expect(link?.[1]).toMatch(/min-h-11/);
  });

  it("o texto dos toasts do aviso ao cliente mora no arquivo de cópia (sem literal solto em `useCustomerNotice`)", () => {
    const src = read("src/components/agenda/detail/useCustomerNotice.tsx");
    expect(src).not.toMatch(/toast\.(?:info|success|error)\(\s*["'`]/);
    expect(src).toContain("BOOKING_COPY.toast.noticeCancelled");
  });

  it("a fila de Pendências e a lista do dia não reordenam o que o servidor já ordenou (sem `.sort(` nos aprovados)", () => {
    for (const f of ["views/PendingQueueView", "views/PendingQueuePanel"]) expect(read(`src/components/agenda/${f}.tsx`), f).not.toMatch(/\.sort\(|toSorted\(/);
    expect(read("src/lib/agendaDayList.ts")).not.toMatch(/localeCompare/);
    expect(read("src/lib/agendaToday.ts")).not.toMatch(/_id < b\._id/);
  });

  it("a densidade padrão do celular vem de `effectiveDensity` (Confortável sem escolha), não de um literal na página", () => {
    const src = read("src/components/agenda/views/AgendaPageView.tsx");
    expect(src).toContain("effectiveDensity(prefs.density, coarsePointer)");
    expect(src).not.toContain('prefs.density ?? "padrao"');
  });

  it("remarcar a partir da grade/fila lê `getAppointment` (só para grupo) e passa `party` à folha", () => {
    const src = read("src/components/agenda/views/AgendaPageView.tsx");
    expect(src).toMatch(/useQuery\(api\.scheduling\.getAppointment, reschedulingAppt && reschedulingPartyKey \?/);
    expect(src).toContain("party: reschedulingDetail?.party");
  });

  it("toda BookingSheet que parte de um agendamento para criar outro ('Marcar de novo': `initialService=`) manda `fromAppointmentId`", () => {
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      for (const m of read(file).matchAll(/<BookingSheet\b[\s\S]*?\n\s*\/>/g)) {
        if (/\binitialService=/.test(m[0]) && !/fromAppointmentId=/.test(m[0])) bad.push(file);
      }
    }
    expect(bad).toEqual([]);
  });

  it("BookingSheet de remarcar não abre com `who={{}}` (a fila mostrava 'Cliente desta conversa' para todos): usa o nome do agendamento", () => {
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      for (const m of read(file).matchAll(/<BookingSheet\b[\s\S]*?\n\s*\/>/g)) {
        if (/\breschedule=\{/.test(m[0]) && /who=\{\{\}\}/.test(m[0])) bad.push(file);
      }
    }
    expect(bad).toEqual([]);
    expect(read("src/components/agenda/views/AgendaPageView.tsx")).toContain("who={rescheduleWho(rescheduling.appointment)}");
  });

  it("toda BookingSheet de REMARCAR na agenda recebe `onOpenAppointment` (o Desfazer da remarcação leva ao horário que ficou valendo)", () => {
    const bad: string[] = [];
    for (const file of SCAN_FILES) {
      for (const m of read(file).matchAll(/<BookingSheet\b[\s\S]*?\n\s*\/>/g)) {
        if (/\breschedule=\{/.test(m[0]) && !/onOpenAppointment=/.test(m[0])) bad.push(file);
      }
    }
    expect(bad).toEqual([]);
  });

  it("folhas da agenda (Modal): rodapé do botão principal e indicador de passos fixos, sem mexer no Modal global", () => {
    for (const f of ["booking/BookingFlowView", "views/ResourceDaySheetView", "views/ConflictResolverView"]) {
      expect(read(`src/components/agenda/${f}.tsx`), f).toContain("SHEET_FOOTER");
    }
    expect(read("src/components/agenda/booking/BookingFlowView.tsx")).toContain("SHEET_HEADER");
    const classes = read("src/lib/agendaSheetClasses.ts");
    expect(classes).toMatch(/SHEET_FOOTER = "sticky bottom-0 [^"]*bg-surface-overlay/);
    expect(classes).toContain("pb-[max(0.75rem,env(safe-area-inset-bottom))]");
    expect(classes).toMatch(/SHEET_HEADER = "sticky top-14 [^"]*bg-surface-overlay/);
  });

  it("a descrição de Notificações em Configurações cita todos os canais", () => {
    const registry = read("src/components/settings/registry.ts");
    expect(registry).toContain("Avisos no sino, no aparelho (push), por e-mail e no Telegram");
    expect(registry).not.toContain('"Avisos no sino e no Telegram"');
  });

  it("o toast de 'Exceção gravada' não cobre o 'Fechar' da folha (a confirmação mora na folha)", () => {
    expect(read("src/components/settings/agenda/exceptions/ExceptionFlow.tsx")).not.toMatch(/toast\.success\(t\.done\)/);
  });

  it("folhas da agenda sobre `Modal` usam `AgendaSheet` (cabeçalho com título e Fechar fixos com o teclado aberto)", () => {
    for (const f of ["booking/BookingSheet", "views/ClientPickerSheet", "views/ConflictResolverSheet", "views/ResourceDaySheet"]) {
      const src = read(`src/components/agenda/${f}.tsx`);
      expect(src, f).toContain("<AgendaSheet ");
      expect(src, f).not.toMatch(/<Modal[ >]/);
    }
  });

  it("a camada de baixo de dois painéis empilhados fica inerte e o foco volta a quem abriu (SlideOver)", () => {
    const so = read("src/components/ui/SlideOver.tsx");
    expect(so).toContain("registerLayerElement");
    expect(so).toContain("trigger.focus");
    expect(read("src/lib/layerStack.ts")).toContain('setAttribute("inert"');
  });
});
