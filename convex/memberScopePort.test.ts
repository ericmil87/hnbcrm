// @vitest-environment node
/**
 * Guard de BUILD da Carteira por responsável (módulo `memberScope`): toda função PÚBLICA
 * registrada (`query`/`mutation`/`action`) que toca dado de conversa ou mensagem passa pela
 * porta de leitura `convex/lib/memberScopeDb.ts` (ou por um helper listado em `PORT_HELPERS`,
 * que o próprio teste confere que chama a porta). Sem isso, uma função nova lendo `conversations`
 * ou `messages` mostraria a um corretor a carteira do concorrente da mesma org.
 *
 * Exceções, cada entrada com motivo:
 *  - `EXEMPT`: toca o padrão mas não expõe conversa (ou exige gate mais forte que a carteira).
 *  - `PENDING_LATER_PR`: EXPÕE dado de conversa e ainda não tem o gate (fases seguintes).
 *  - `PENDING_INTERNAL_PR3` / `INTERNAL_EXEMPT`: funções INTERNAS que servem um membro
 *    (`actorMemberId`/`memberId`/`teamMemberId` nos args, ou chamadas pela REST em `router.ts`).
 * Entrada velha (função sumiu, deixou de tocar o padrão ou passou a chamar a porta) falha.
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários removidos antes):
 *  - corpo de uma função = de `export const X =` até a próxima declaração de topo (coluna 0);
 *  - "toca" = o corpo, ou um helper que ele chama (mesmo arquivo ou import relativo, até 4
 *    níveis), casa um padrão de `TOUCHES`. A descida para nos helpers da porta e nos
 *    `NON_EXPOSING_HELPERS` (leem conversa para manter estado, não devolvem o dado);
 *  - "chama a porta" = o PRÓPRIO corpo cita uma função exportada pela porta ou um `PORT_HELPERS`
 *    (de propósito sem descida: o gate tem de estar visível na função registrada ou num helper
 *    nomeado aqui).
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const PORT_FILE = "lib/memberScopeDb.ts";

// ── Heurística ────────────────────────────────────────────────────────────────

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p1) => p1 + " ".repeat(m.length - p1.length));
}

/** Próxima declaração de topo (coluna 0) depois de `from`. */
const TOP_LEVEL = /\n(?:export\s|async\s+function\s|function\s|const\s|let\s|var\s|type\s|interface\s|class\s|enum\s|declare\s)/g;
function endOfDecl(code: string, from: number): number {
  TOP_LEVEL.lastIndex = from;
  const m = TOP_LEVEL.exec(code);
  return m ? m.index : code.length;
}

type Kind = "query" | "mutation" | "action" | "internalQuery" | "internalMutation" | "internalAction";
type Registered = { name: string; kind: Kind; body: string };

const REGISTRATION = /^export const (\w+)\s*=\s*(query|mutation|action|internalQuery|internalMutation|internalAction)\s*[(<]/gm;
const REGISTRATION_START = /^export const \w+\s*=\s*(?:query|mutation|action|internalQuery|internalMutation|internalAction)\s*[(<]/;
const isPublic = (k: Kind) => k === "query" || k === "mutation" || k === "action";

/** Funções registradas de um fonte (já sem comentários). */
function registeredFunctions(code: string): Registered[] {
  const out: Registered[] = [];
  REGISTRATION.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REGISTRATION.exec(code))) {
    out.push({ name: m[1], kind: m[2] as Kind, body: code.slice(m.index, endOfDecl(code, m.index + 1)) });
  }
  return out;
}

/** Corpo de um helper de topo (`[export] [async] function name` ou `[export] const name =`). */
function helperBody(code: string, name: string): string | null {
  const re = new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\b|^(?:export\\s+)?const\\s+${name}\\s*=`, "m");
  const m = re.exec(code);
  if (!m) return null;
  return code.slice(m.index, endOfDecl(code, m.index + 1));
}

/** "Toca conversa/mensagem". Afinado rodando o guard e lendo o que ele pega. */
const TOUCHES: RegExp[] = [
  /\.query\(\s*["'](?:conversations|messages|conversationRuntime)["']\s*\)/,
  // Tabelas que carregam texto/estado DERIVADO de uma conversa (motivo do repasse, prévia no
  // aviso, nota do follow-up, mensagem agendada, histórico de transferência, fila da IA).
  /\.query\(\s*["'](?:handoffs|notifications|aiFollowUps|scheduledMessages|conversationTransfers|aiReplyQueue)["']\s*\)/,
  /\.withSearchIndex\(\s*["']search_(?:content|transcript|image|norm)["']/,
  /\bargs\.(?:conversationIds?|messageIds?|draftMessageId|targetConversationId|sourceMessageId|replyToMessageId)\b/,
  /\bgetRuntime\(/,
  // Conversa/mensagem lida a partir de outro doc (repasse, follow-up, rascunho, agendada…).
  /\bdb\.get\(\s*[\w.!?]*\.(?:conversationId|messageId)\s*\)/,
  /\bbatchGet\([^)]*\.(?:conversationId|messageId)\b/,
  // Salas de grupo (nome, participantes, resumo, linha do tempo) e as publicações que as citam.
  /\.query\(\s*["'](?:groupChats|groupParticipants|groupTimeline|groupPosts|groupPostRuns)["']\s*\)/,
  /\bdb\.get\(\s*[\w.!?]*\.(?:groupChatId|groupPostId)\s*\)/,
  // PR 2: leads, contatos e tarefas (e o que chega neles por id).
  /\.query\(\s*["'](?:leads|contacts|tasks)["']\s*\)/,
  /\bargs\.(?:leadIds?|contactIds?|taskIds?)\b/,
  /\bdb\.get\(\s*[\w.!?]*\.(?:leadId|contactId|taskId)\s*\)/,
  // Tabelas-filhas da conversa lidas pelo índice dela.
  /\.withIndex\(\s*["']by_conversation\w*["']/,
];
function touchesConversationData(body: string): boolean {
  return TOUCHES.some((re) => re.test(body));
}

/** Nomes de FUNÇÃO exportados pela porta (constantes de texto não contam: citar o erro não é gate). */
function portNames(portSource: string): string[] {
  const code = stripComments(portSource);
  return [...code.matchAll(/^export\s+(?:async\s+)?function\s+(\w+)/gm)].map((m) => m[1]);
}

function referencesAny(body: string, names: Iterable<string>): string | null {
  for (const n of names) if (new RegExp(`\\b${n}\\b`).test(body)) return n;
  return null;
}

function callsPort(body: string, port: readonly string[], helpers: readonly string[]): boolean {
  return referencesAny(body, port) !== null || referencesAny(body, helpers) !== null;
}

type Sources = Map<string, string>;

/** Nomes importados por caminho relativo → [arquivo, nome original]. */
function importsOf(file: string, code: string, sources: Sources): Map<string, [string, string]> {
  const out = new Map<string, [string, string]>();
  for (const m of code.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+["'](\.[^"']+)["']/g)) {
    if (m[1]) continue;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[3])) + ".ts";
    if (!sources.has(target)) continue;
    for (const part of m[2].split(",")) {
      const p = part.trim().replace(/^type\s+/, "");
      if (!p) continue;
      const [orig, alias] = p.split(/\s+as\s+/);
      out.set((alias ?? orig).trim(), [target, orig.trim()]);
    }
  }
  return out;
}

/**
 * Toca o padrão no próprio corpo OU em algum helper que ele chama (mesmo arquivo ou import
 * relativo), recursivamente. Devolve o caminho até o acerto (para a mensagem de erro) ou null.
 */
function touchesDeep(
  sources: Sources,
  stop: ReadonlySet<string>,
  file: string,
  body: string,
  depth = 0,
  seen = new Set<string>()
): string | null {
  if (touchesConversationData(body)) return file;
  if (depth >= 4) return null;
  const code = sources.get(file)!;
  const imports = importsOf(file, code, sources);
  const idents = new Set([
    ...(body.match(/\b[a-zA-Z_]\w*(?=\s*\()/g) ?? []),
    ...[...body.matchAll(/\bhandler:\s*([a-zA-Z_]\w*)\s*[,}\n]/g)].map((m) => m[1]),
  ]);
  for (const id of idents) {
    if (stop.has(id)) continue;
    const target: [string, string] | null = imports.get(id) ?? (helperBody(code, id) !== null ? [file, id] : null);
    if (!target) continue;
    const key = `${target[0]}:${target[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const hb = helperBody(sources.get(target[0])!, target[1]);
    if (!hb || REGISTRATION_START.test(hb)) continue;
    const hit = touchesDeep(sources, stop, target[0], hb, depth + 1, seen);
    if (hit) return `${key} > ${hit}`;
  }
  return null;
}

// ── Fontes reais ──────────────────────────────────────────────────────────────

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts") && !/\.(test-helper|testkit)\.ts$/.test(p)) acc.push(p);
  }
  return acc;
}
const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");
const SOURCES: Sources = new Map(walk(CONVEX_DIR).map((abs) => [rel(abs), stripComments(readFileSync(abs, "utf8"))]));
const PORT = portNames(readFileSync(path.join(CONVEX_DIR, PORT_FILE), "utf8"));

type Fn = Registered & { file: string; key: string };
const ALL: Fn[] = [];
for (const [file, code] of SOURCES) {
  for (const fn of registeredFunctions(code)) ALL.push({ ...fn, file, key: `${file}:${fn.name}` });
}
const BY_KEY = new Map(ALL.map((f) => [f.key, f]));

const ROUTER_REFS = new Set(
  [...SOURCES.get("router.ts")!.matchAll(/internal\.([\w.]+)\.(\w+)/g)].map((m) => `${m[1].replace(/\./g, "/")}.ts:${m[2]}`)
);
const MEMBER_ARG = /\b(?:actorMemberId|memberId|teamMemberId)\s*:\s*v\./;

// ── Mapas ─────────────────────────────────────────────────────────────────────

/** Helper → arquivo + motivo. O teste confere que cada um referencia a porta (direto ou por outro helper da lista). */
const PORT_HELPERS: Record<string, { file: string; reason: string }> = {
  loadOutboundForMember: { file: "translation.ts", reason: "carrega mensagem+conversa de saída e chama assertConversationAccess" },
  evaluateRetry: { file: "messageRetry.ts", reason: "veredito do 'Tentar novamente'; canAccessConversation antes de tudo" },
  internalPrepareRetry: { file: "messageRetry.ts", reason: "mutation que retryFailedMessage chama primeiro; usa evaluateRetry" },
  authorizeGroupsScoped: { file: "lib/groupAuth.ts", reason: "RBAC de grupo + loadMemberScope do ator" },
  authorizeGroupPost: { file: "lib/groupAuth.ts", reason: "publicação programada: authorizeGroupsScoped + dono do número da publicação" },
  canSeeGroupDoc: { file: "lib/groupAuth.ts", reason: "detalhe da sala: dono do número ou canSeeConversationDoc da conversa da sala" },
  assertGroupVisible: { file: "lib/groupAuth.ts", reason: "versão que lança de canSeeGroupDoc" },
  scopeAllowsFile: { file: "files.ts", reason: "arquivo de mensagem só com canSeeConversationDoc da conversa" },
  internalGetTranslationContextForMember: { file: "translation.ts", reason: "query que autoriza translateMessage (canAccessConversation)" },
  internalGetPreviewContext: { file: "translation.ts", reason: "query que autoriza preview (assertConversationAccess)" },
  internalGetImageMessageForMember: { file: "vision.ts", reason: "query que autoriza describeImage (canAccessMessage)" },
  internalGetAudioMessageForMember: { file: "transcription.ts", reason: "query que autoriza transcribe (canAccessMessage)" },
  internalAuthorizeGroupAccess: { file: "groupChats.ts", reason: "query que autoriza as actions de grupo (sala/mensagem via escopo)" },
  startConversationCore: { file: "startConversation.ts", reason: "núcleo de Nova conversa: número do membro + conversa existente visível" },
  startContextCore: { file: "startConversation.ts", reason: "contexto da checagem de número: assertCanStartFrom" },
  assertCanStartFrom: { file: "startConversation.ts", reason: "loadMemberScope + ownsChannel: o restrito só inicia pelo número dele" },
  adoptTaskCore: { file: "attendantFollowUp.ts", reason: "adotar tarefa: assertConversationAccess quando a porta pública passa o membro" },
  listHandler: { file: "groupPosts.ts", reason: "lista de publicações (app e REST): authorizeGroupsScoped + só as do número do membro" },
  getHandler: { file: "groupPosts.ts", reason: "detalhe da publicação: authorizeGroupsScoped + dono do número" },
  updateHandler: { file: "groupPosts.ts", reason: "editar publicação via authorizeGroupPost" },
  activateHandler: { file: "groupPosts.ts", reason: "ativar publicação via authorizeGroupPost" },
  pauseHandler: { file: "groupPosts.ts", reason: "pausar publicação via authorizeGroupPost" },
  approvePendingHandler: { file: "groupPosts.ts", reason: "aprovar texto pendente via authorizeGroupPost" },
  rejectPendingHandler: { file: "groupPosts.ts", reason: "recusar texto pendente via authorizeGroupPost" },
  listGroupsHandler: { file: "groupChats.ts", reason: "lista de salas via authorizeGroupsScoped (app e REST)" },
  getGroupHandler: { file: "groupChats.ts", reason: "detalhe da sala via authorizeGroupsScoped + canSeeGroupDoc" },
  setMonitoredHandler: { file: "groupChats.ts", reason: "acompanhar sala via authorizeGroupsScoped + assertGroupVisible" },
  // PR 2: leads, contatos, tarefas e agenda.
  scopedAppActor: { file: "lib/calendarCore.ts", reason: "ator do calendário no app com loadMemberScope; os cores filtram eventos/tarefas e conferem lead/contato/tarefa vinculados" },
  getEventsHandler: { file: "calendar.ts", reason: "getEvents/getEventsWithMeta: scopedAppActor antes de listEventsCore/listTaskItemsCore" },
  withMemberScope: { file: "lib/schedRead.ts", reason: "leitor da agenda na tela com loadMemberScope (restrito perde view_all; appointmentVisibility pela carteira)" },
  readerIfOn: { file: "scheduling.ts", reason: "queries da agenda: resolveAgendaReader + withMemberScope" },
  memberSeesAppointment: { file: "lib/schedRead.ts", reason: "mutations da agenda: loadMemberScope + appointmentVisibility (lead/conversa/contato do agendamento)" },
  loadVisibleAppointment: { file: "schedulingMutations.ts", reason: "agendamento da org + memberSeesAppointment; invisível = 'Agendamento não encontrado'" },
  assertEntitiesInScope: { file: "schedulingMutations.ts", reason: "marcar para contato/lead/conversa exige canSee*Id com o escopo do membro" },
  bookAsStaff: { file: "schedulingMutations.ts", reason: "marcação da tela: assertEntitiesInOrg + assertEntitiesInScope antes do core" },
  assertCommentTaskAccess: { file: "taskComments.ts", reason: "editar/apagar comentário: assertTaskAccess da tarefa do comentário" },
  internalStartContext: { file: "startConversation.ts", reason: "query da checagem de número (app): startContextCore" },
  internalStartContextForMember: { file: "startConversation.ts", reason: "idem, REST/MCP: startContextCore com o membro da chave" },
  loadStartContext: { file: "startConversation.ts", reason: "action: só lê o contexto por internalStartContext/internalStartContextForMember" },
  internalStartConversation: { file: "startConversation.ts", reason: "escrita de Nova conversa (app): startConversationCore" },
  internalStartConversationForMember: { file: "startConversation.ts", reason: "idem, REST/MCP: startConversationCore com o membro da chave" },
  runStartConversation: { file: "startConversation.ts", reason: "action de Nova conversa: loadStartContext + internalStartConversation/ForMember" },
  addOptOutHandler: { file: "optOuts.ts", reason: "supressão por contactId (app e REST): canAccessContact; fora da carteira = 'Contato não encontrado'" },
};

/**
 * Helpers que leem conversa/mensagem para manter estado (sino, follow-up, espelho do tipo de
 * contato) ou para uma guarda de texto fixo, e NUNCA devolvem o dado a quem chamou. A descida de
 * `touchesDeep` para neles. Cada motivo foi conferido lendo o helper.
 */
const NON_EXPOSING_HELPERS: Record<string, { file: string; reason: string }> = {
  resolveEntityNotifications: { file: "lib/notificationResolve.ts", reason: "marca avisos do sino como lidos; devolve só a contagem" },
  resolveTaskNotifications: { file: "lib/notificationResolve.ts", reason: "idem, avisos de tarefa; devolve contagem" },
  resolveLeadReassignedNotifications: { file: "lib/notificationResolve.ts", reason: "lê até 5 conversas do lead só para limpar avisos do dono anterior; contagem" },
  draftNotificationAlreadyPending: { file: "lib/notificationResolve.ts", reason: "dedupe do aviso de rascunho; devolve boolean" },
  markMemberNotificationsRead: { file: "lib/notificationResolve.ts", reason: "membro removido: marca os avisos DELE como lidos; contagem" },
  createNotification: { file: "lib/notify.ts", reason: "grava o aviso com o conversationId recebido; não lê conversa" },
  syncContactRelationMirrorForLead: { file: "lib/contactRelationGuard.ts", reason: "regrava o espelho contactRelation nas conversas do lead; contagem" },
  resyncLeadContactRelationMirror: { file: "lib/contactRelationGuard.ts", reason: "idem, a partir do contato atual" },
  resolveFollowUpOutcome: { file: "lib/followUpOps.ts", reason: "estado terminal do follow-up (porta única); void" },
  cancelFollowUpsOfLead: { file: "lib/followUpOps.ts", reason: "cancela follow-ups das conversas do lead; contagem" },
  syncFollowUpForTask: { file: "lib/followUpOps.ts", reason: "sincroniza o follow-up com a tarefa editada; void" },
  resolveFollowUpForDeletedTask: { file: "lib/followUpOps.ts", reason: "tarefa apagada encerra o follow-up; void" },
  assertNoActiveFollowUpForRecurrence: { file: "lib/followUpOps.ts", reason: "guarda que lança texto fixo se a tarefa tem follow-up ativo; void" },
  runTranslation: { file: "lib/translationCore.ts", reason: "chamada ao provedor; só repassa conversationId/messageId ao log agentRuns" },
};

const PR2 = "PR2 leads/handoffs/tasks";
const PR3 = "PR3 bordas";
type Pending = { phase: typeof PR2 | typeof PR3; reason: string };

/** Toca o padrão mas não expõe conversa, ou exige um gate que o restrito não tem por padrão. */
const EXEMPT: Record<string, string> = {
  "billing.ts:getChannelAndGroupUsage": "settings:view (agent padrão: none); só a contagem de números e salas acompanhadas para o painel Uso e fatura",
  "channelConfigs.ts:getChannelStats": "settings:view (agent padrão: none); devolve só agregados do número (contagens/tempos), sem id nem texto",
  "channelConfigs.ts:deleteChannelConfig": "settings:manage; lê as conversas do número só para recusar/forçar a exclusão",
  "departments.ts:deleteDepartment": "settings:manage; só confere se alguma conversa ainda aponta para o setor",
  "units.ts:deleteUnit": "settings:manage; só confere se algum lead/conversa ainda aponta para a unidade",
  "groupChats.ts:setGroupsEnabled": "settings:manage; arquiva as salas do número ao desligar grupos",
  "notifications.ts:unreadCount": "avisos do PRÓPRIO membro, só contagem (o vazamento está no fan-out: ver notifications.ts:list)",
  "notifications.ts:unreadSummary": "avisos do PRÓPRIO membro, só contagens",
  "notifications.ts:unreadCountsByUser": "avisos do PRÓPRIO usuário por org, só contagens",
  "notifications.ts:markAllRead": "marca como lidos os avisos do PRÓPRIO membro; não devolve dado",
  // PR 2
  "boards.ts:getBoardDeletionImpact": "só papel admin/manager (veem a org inteira na carteira); devolve contagens",
  "boards.ts:deleteBoard": "só papel admin/manager (veem a org inteira na carteira); não devolve dado",
  "boards.ts:deleteStage": "só papel admin/manager; só confere se há lead na etapa para recusar",
  "onboarding.ts:getOnboardingProgress": "computeShouldShowWizard só pergunta se a org tem algum lead/contato (e só para admin); devolve o progresso do PRÓPRIO membro",
  "onboarding.ts:getOnboardingStatus": "settings:view; idem, o lead/contato só vira o boolean shouldShowWizard",
  "onboarding.ts:initOnboardingProgress": "idem: 'a org tem lead/contato' vira só o wizardCompleted do registro do PRÓPRIO membro; devolve o id dele",
  "onboarding.ts:applyFunnelTemplate": "settings:manage; o core só confere se o board padrão tem lead para decidir trocar; devolve boardId/mode",
  "onboarding.ts:setupPipelineFromWizard": "só papel admin; só confere se a org tem algum lead para recusar",
  "onboardingSessions.ts:applyOnboardingDraft": "settings:manage; mesmo core do funil (só confere se o board padrão tem lead); devolve o resumo da aplicação",
  "onboardingSessions.ts:getEntryOverview": "orgs do próprio usuário; com settings:manage, 'tem algum lead' vira só o boolean configured",
  "taskLabels.ts:updateLabel": "etiqueta é da org; renomear só reescreve o searchText derivado das tarefas que a usam; não devolve dado de tarefa",
  "taskLabels.ts:deleteLabel": "tasks:edit_all (agent padrão: edit_own); tira a etiqueta das tarefas que a usam; não devolve dado de tarefa",
  "taskProjects.ts:updateProject": "tasks:edit_all (agent padrão: edit_own); renomear só reescreve o searchText das tarefas do projeto; não devolve dado",
  "taskProjects.ts:deleteProject": "tasks:edit_all (agent padrão: edit_own); estrutura do projeto: solta as tarefas do kanban; não devolve dado",
  "taskProjects.ts:deleteColumn": "tasks:edit_all (agent padrão: edit_own); move as tarefas da coluna para a padrão; não devolve dado",
  "schedulingExceptions.ts:resolveConflict": "a porta da agenda revalida o conversationId GRAVADO no agendamento (só org); nada da conversa volta",
};

/** EXPÕE dado de conversa e ainda não passa pela porta. Lista de trabalho dos próximos PRs. */
const PENDING_LATER_PR: Record<string, Pending> = {
  "departments.ts:listDepartments": { phase: PR3, reason: "openCount por setor sobre a org inteira para qualquer membro; getInboxQueues já escopa a mesma contagem" },
  "notifications.ts:list": { phase: PR3, reason: "sino devolve título/corpo com nome do contato e prévia; o fan-out (createNotification/inboxRepliers) não aplica a carteira" },
  "campaigns.ts:previewAudience": { phase: PR3, reason: "campaigns:manage (agent padrão: view); lê mensagens das salas de qualquer número para montar o público" },
  "copilot.ts:confirmPendingAction": { phase: PR3, reason: "confirma sendGroupMessage proposto pelo Copiloto em sala de qualquer número; ferramentas de leitura do Copiloto sem carteira" },
};

/** Internas que servem um membro, leem conversa/mensagem e ainda não passam pela porta. */
const PENDING_INTERNAL_PR3: Record<string, string> = {
  "conversations.ts:internalGetConversations": "REST GET /conversations: lista da org sem carteira",
  "groupsInternal.ts:internalResolveGroupConversation": "REST: resolve a conversa da sala de qualquer número antes do envio em grupo",
  "conversations.ts:internalGetMessages": "REST mensagens de qualquer conversa da org",
  "conversations.ts:internalSendMessage": "REST envio em qualquer conversa da org",
  "conversations.ts:internalCreateConversation": "REST cria/reabre conversa para qualquer lead",
  "conversations.ts:internalReceiveMessage": "REST /receive grava inbound em qualquer conversa da org",
  "conversations.ts:internalSendTemplate": "REST template em qualquer conversa da org",
  "campaignsInternal.ts:internalPreviewAudience": "REST prévia de público (mensagens das salas de qualquer número)",
  "contacts.ts:internalUpdateContact": "REST: tipo de contato via setContactRelationCore (repasses/rascunhos/leads de conversas fora da carteira)",
  "copilot.ts:internalRunCopilotReadTool": "ferramentas de LEITURA do Copiloto (conversas, mensagens, repasses) sem carteira",
  "copilot.ts:internalRunCopilotWriteTool": "ferramentas de escrita do Copiloto sobre conversas da org",
  "copilot.ts:internalConfirmPendingAction": "confirmação (Telegram/HTTP) de ação pendente sobre conversa/sala de qualquer número",
  "dashboard.ts:internalGetDashboardStats": "REST agregados da org",
  "files.ts:internalSaveFile": "REST liga arquivo a qualquer messageId da org",
  "groupsInternal.ts:internalListGroupMessages": "REST mensagens de sala de qualquer número (o irmão internalGetGroup já tem gate)",
  "handoffs.ts:internalGetHandoffs": "REST repasses da org (fase PR2)",
  "handoffs.ts:internalRequestHandoff": "REST cria repasse em qualquer lead (fase PR2)",
  "handoffs.ts:internalAcceptHandoff": "REST aceita repasse de qualquer conversa (fase PR2)",
  "handoffs.ts:internalRejectHandoff": "REST rejeita repasse de qualquer conversa (fase PR2)",
  "schedulingMutations.ts:internalBookAppointment": "REST/MCP agendamento com conversationId conferido só pela org",
  "schedulingMutations.ts:internalBookParty": "REST/MCP agendamento em grupo, idem",
  "tasks.ts:internalGetTask": "REST tarefa com o follow-up da IA (conversationId, nota) de qualquer lead (fase PR2)",
  "telegramReports.ts:internalBuildReportData": "relatório /hoje do Telegram montado sobre dados da org sem carteira",
  // PR 2: leads, contatos, tarefas e agenda pela REST/MCP (ator = membro da API key).
  "activities.ts:internalGetActivities": "REST linha do tempo de qualquer lead da org",
  "activities.ts:internalCreateActivity": "REST grava atividade em qualquer lead da org",
  "calendar.ts:internalGetEvents": "REST eventos com restActor (sem escopo): lead/contato de eventos fora da carteira",
  "calendar.ts:internalCreateEvent": "REST cria evento ligado a lead/contato/tarefa de qualquer carteira (restActor sem escopo)",
  "calendar.ts:internalUpdateEvent": "REST edita evento e o religa a lead/contato de qualquer carteira (restActor sem escopo)",
  "contacts.ts:internalGetContacts": "REST lista de contatos da org inteira",
  "contacts.ts:internalGetContact": "REST detalhe de qualquer contato da org",
  "contacts.ts:internalFindOrCreateContact": "REST /inbound/lead (e formulário): devolve o id do contato existente por e-mail/telefone, de qualquer carteira",
  "contacts.ts:enrichContact": "REST /contacts/enrich grava campos em qualquer contato da org",
  "contacts.ts:internalGetContactEnrichmentGaps": "REST /contacts/gaps devolve nome e campos vazios de qualquer contato da org",
  "contacts.ts:internalSearchContacts": "REST busca de contatos na org inteira",
  "leads.ts:internalGetLeads": "REST lista de leads da org inteira",
  "leads.ts:internalGetLead": "REST detalhe de qualquer lead da org",
  "leads.ts:internalCreateLead": "REST cria lead ligado a qualquer contato da org",
  "leads.ts:internalUpdateLead": "REST edita qualquer lead da org",
  "leads.ts:internalDeleteLead": "REST exclui qualquer lead da org",
  "leads.ts:internalMoveLeadToStage": "REST move qualquer lead da org de etapa",
  "leads.ts:internalAssignLead": "REST reatribui qualquer lead da org",
  "schedulingRest.ts:internalGetAppointment": "REST detalhe do agendamento com restAgendaReader (sem withMemberScope): view_all vê os de fora da carteira",
  "taskComments.ts:internalAddComment": "REST comenta em qualquer tarefa da org",
  "taskComments.ts:internalGetComments": "REST comentários de qualquer tarefa da org",
  "tasks.ts:internalGetTasks": "REST lista de tarefas da org (lead/contato juntados) sem carteira",
  "tasks.ts:internalGetMyTasks": "REST tarefas do PRÓPRIO membro, mas junta o lead/contato da tarefa sem conferir a carteira",
  "tasks.ts:internalGetOverdueTasks": "REST tarefas atrasadas da org inteira",
  "tasks.ts:internalSearchTasks": "REST busca de tarefas na org inteira",
  "tasks.ts:internalCreateTask": "REST cria tarefa ligada a lead/contato de qualquer carteira",
  "tasks.ts:internalUpdateTask": "REST edita qualquer tarefa da org",
  "tasks.ts:internalCompleteTask": "REST conclui qualquer tarefa da org",
  "tasks.ts:internalDeleteTask": "REST exclui qualquer tarefa da org",
  "tasks.ts:internalAssignTask": "REST reatribui qualquer tarefa da org",
  "tasks.ts:internalSnoozeTask": "REST adia qualquer tarefa da org",
  "tasks.ts:internalBulkUpdate": "REST edição em lote de tarefas da org",
};

/** Internas que casam o padrão mas não servem leitura a um membro. */
const INTERNAL_EXEMPT: Record<string, string> = {
  "leads.ts:internalEnsureLeadForContact": "ingest da REST /receive: escolhe o lead do contato para o número (lib/leadChannel); devolve só o id do lead, nada de conversa",
  "agentRuns.ts:internalStartRun": "grava o log da execução com os ids recebidos; não lê conversa",
  "notifications.ts:internalMarkAllReadBatch": "marca os avisos do PRÓPRIO membro",
  "opsContactRelation.ts:internalSetRelationByPhones": "ops por CLI (dryRun), não é superfície de membro",
  "schedulingExceptions.ts:internalProcessClosureBatch": "lote agendado do fechamento de recurso; actorMemberId só assina a auditoria",
  "schedulingMutations.ts:internalRescheduleAppointment": "única leitura de conversa = checagem de org do ator IA (resolveActor)",
  "schedulingMutations.ts:internalCancelAppointment": "idem",
  "schedulingMutations.ts:internalSetAppointmentStatus": "idem",
  "schedulingMutations.ts:internalUndoAppointmentStatus": "idem",
  "schedulingMutations.ts:internalReassignResources": "idem",
  "schedulingRest.ts:internalResolveConflict": "mesmo caminho de resolveConflict (conversationId gravado no agendamento)",
  "telegramCopilot.ts:internalCreateSuggestion": "só insere pendingActions com o conversationId recebido; não lê conversa",
  // PR 2: captura de lead (site/formulário/ingest), não leitura de carteira.
  "contacts.ts:internalCreateContact": "REST cria contato NOVO; manualAvatarFields é chamado só com photoFileId (o ramo de contactId do helper não roda)",
  "formSubmissions.ts:internalProcessSubmission": "formulário público: grava o envio e cria/acha contato e lead; devolve só ids ao visitante",
  "hnbcrmLeads.ts:internalSubmitContactRequest": "formulário do site público (org interna); devolve só ok/erro de validação",
  "hnbcrmLeads.ts:internalSubscribeNewsletter": "newsletter do site público (org interna); devolve só ok",
  "inboundLeadWelcome.ts:internalApplyLeadAttribution": "REST /inbound/lead: primeiro toque no lead que a MESMA requisição acabou de criar; devolve boolean",
  "metaMessaging.ts:internalContactHasMetaIdentity": "ingest /receive (Meta): boolean 'o contato tem identidade nesta conta'; nada do contato volta",
};

// ── Avaliação ─────────────────────────────────────────────────────────────────

const HELPER_NAMES = Object.keys(PORT_HELPERS);
const STOP = new Set([...PORT, ...HELPER_NAMES, ...Object.keys(NON_EXPOSING_HELPERS)]);
const touches = (f: Fn) => touchesDeep(SOURCES, STOP, f.file, f.body);
/** Helpers da porta importados com OUTRO nome neste arquivo (`listHandler as listGroupPostsHandler`). */
function aliasedHelpers(file: string): string[] {
  const out: string[] = [];
  for (const [local, [target, orig]] of importsOf(file, SOURCES.get(file) ?? "", SOURCES)) {
    if (local !== orig && PORT_HELPERS[orig]?.file === target) out.push(local);
  }
  return out;
}
const gated = (f: Fn) => callsPort(f.body, PORT, [...HELPER_NAMES, ...aliasedHelpers(f.file)]);
const servesMember = (f: Fn) => MEMBER_ARG.test(f.body) || ROUTER_REFS.has(f.key);

// ── Auto-teste da heurística ──────────────────────────────────────────────────

describe("heurística (auto-teste)", () => {
  const SYN_PORT = ["canAccessConversation", "loadMemberScope"];
  const synthetic = (files: Record<string, string>): Sources => new Map(Object.entries(files).map(([k, v]) => [k, stripComments(v)]));

  test("veredito por função: com porta, sem porta, por helper", () => {
    const src = stripComments(`
export const gated = query({
  args: { conversationId: v.id("conversations") },
  handler: async (ctx, args) => {
    const c = await ctx.db.get(args.conversationId);
    if (!(await canAccessConversation(ctx, me, c))) return null;
    return c;
  },
});
export const leaky = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, args) => await ctx.db.query("conversations").take(10),
});
export const viaHelper = action({
  args: { messageId: v.id("messages") },
  handler: async (ctx, args) => await ctx.runQuery(internal.x.internalAuthorizeFoo, { messageId: args.messageId }),
});
export const unrelated = query({ args: {}, handler: async (ctx) => await ctx.db.query("boards").take(5) });
`);
    const fns = new Map(registeredFunctions(src).map((f) => [f.name, f]));
    expect([...fns.keys()]).toEqual(["gated", "leaky", "viaHelper", "unrelated"]);
    expect(fns.get("gated")!.body).not.toContain("leaky");
    const verdict = (n: string) => ({
      touches: touchesConversationData(fns.get(n)!.body),
      gated: callsPort(fns.get(n)!.body, SYN_PORT, ["internalAuthorizeFoo"]),
    });
    expect(verdict("gated")).toEqual({ touches: true, gated: true });
    expect(verdict("leaky")).toEqual({ touches: true, gated: false });
    expect(verdict("viaHelper")).toEqual({ touches: true, gated: true });
    expect(verdict("unrelated")).toEqual({ touches: false, gated: false });
    // Sem o helper na lista, a mesma action vira violação.
    expect(callsPort(fns.get("viaHelper")!.body, SYN_PORT, [])).toBe(false);
  });

  test("comentário não conta como gate nem como leitura", () => {
    const body = stripComments(`export const f = query({ handler: async (ctx) => {
      // canAccessConversation(ctx, me, c)
      /* ctx.db.query("messages") */
      return null; } });`);
    expect(touchesConversationData(body)).toBe(false);
    expect(callsPort(body, SYN_PORT, [])).toBe(false);
  });

  test("leitura escondida num helper local ou importado é achada; a porta e os NON_EXPOSING param a descida", () => {
    const sources = synthetic({
      "a.ts": `import { readThread } from "./lib/b";
function local(ctx) { return readThread(ctx); }
export const pub = query({ args: {}, handler: async (ctx) => local(ctx) });
export const viaStop = mutation({ args: {}, handler: async (ctx) => bookkeeping(ctx) });
async function bookkeeping(ctx) { return await ctx.db.query("notifications").take(1); }
`,
      "lib/b.ts": `export async function readThread(ctx) { return await ctx.db.query("messages").take(5); }\n`,
    });
    const fns = registeredFunctions(sources.get("a.ts")!);
    const pub = fns.find((f) => f.name === "pub")!;
    const viaStop = fns.find((f) => f.name === "viaStop")!;
    expect(touchesConversationData(pub.body)).toBe(false);
    expect(touchesDeep(sources, new Set(), "a.ts", pub.body)).toBe("a.ts:local > lib/b.ts:readThread > lib/b.ts");
    expect(touchesDeep(sources, new Set(["readThread"]), "a.ts", pub.body)).toBeNull();
    expect(touchesDeep(sources, new Set(), "a.ts", viaStop.body)).not.toBeNull();
    expect(touchesDeep(sources, new Set(["bookkeeping"]), "a.ts", viaStop.body)).toBeNull();
  });

  test("nomes da porta: só funções exportadas (constantes de texto ficam de fora)", () => {
    expect(
      portNames(`export const CONVERSATION_NOT_FOUND = "x";\nexport async function loadMemberScope() {}\nexport function f() {}\n// export function ghost() {}`)
    ).toEqual(["loadMemberScope", "f"]);
  });
});

// ── Guard ─────────────────────────────────────────────────────────────────────

describe("porta da Carteira por responsável", () => {
  test("a porta exporta as funções que as telas usam (renomear quebra aqui)", () => {
    for (const n of [
      "loadMemberScope",
      "canAccessConversation",
      "assertConversationAccess",
      "canAccessMessage",
      "assertMessageAccess",
      "filterVisibleConversations",
      "listScopedConversations",
    ]) {
      expect(PORT, n).toContain(n);
    }
  });

  test("controle positivo: funções sabidamente com gate são vistas como 'toca' e 'chama a porta'", () => {
    for (const key of [
      "conversations.ts:getMessages",
      "conversations.ts:getConversations",
      "conversations.ts:sendMessage",
      "conversationRouting.ts:getInboxQueues",
      "attendant.ts:getConversationAiState",
      "translation.ts:translateMessage",
      "vision.ts:describeImage",
    ]) {
      const f = BY_KEY.get(key);
      expect(f, key).toBeDefined();
      expect(touches(f!), key).not.toBeNull();
      expect(gated(f!), key).toBe(true);
    }
    // Leem grupoChats/files (fora do padrão), mas o gate tem de continuar visível.
    for (const key of ["groupChats.ts:listGroups", "groupChats.ts:getGroup", "files.ts:getFileUrl", "files.ts:getFile"]) {
      expect(gated(BY_KEY.get(key)!), key).toBe(true);
    }
  });

  test("cada PORT_HELPERS existe no arquivo indicado e chega à porta", () => {
    const bodies = new Map<string, string>();
    for (const [name, { file }] of Object.entries(PORT_HELPERS)) {
      const code = SOURCES.get(file);
      expect(code, `${name}: arquivo ${file} sumiu`).toBeDefined();
      const body = helperBody(code!, name);
      expect(body, `${name} não existe mais em ${file}`).not.toBeNull();
      bodies.set(name, body!);
    }
    // Ponto fixo: vale citar a porta direto ou outro helper já validado (sem ciclo que nunca chega à porta).
    const ok = new Set<string>();
    for (let changed = true; changed; ) {
      changed = false;
      for (const [name, body] of bodies) {
        if (ok.has(name)) continue;
        if (referencesAny(body, PORT) || referencesAny(body, [...ok].filter((n) => n !== name))) {
          ok.add(name);
          changed = true;
        }
      }
    }
    expect([...bodies.keys()].filter((n) => !ok.has(n)), "PORT_HELPERS que não chegam à porta").toEqual([]);
  });

  test("cada NON_EXPOSING_HELPERS existe no arquivo indicado", () => {
    const missing = Object.entries(NON_EXPOSING_HELPERS)
      .filter(([name, { file }]) => !SOURCES.has(file) || helperBody(SOURCES.get(file)!, name) === null)
      .map(([name, { file }]) => `${file}:${name}`);
    expect(missing).toEqual([]);
  });

  test("toda função pública que toca conversa/mensagem chama a porta ou está listada", () => {
    const violations: string[] = [];
    for (const f of ALL) {
      if (!isPublic(f.kind) || gated(f)) continue;
      if (f.key in EXEMPT || f.key in PENDING_LATER_PR) continue;
      const hit = touches(f);
      if (hit) violations.push(`${f.key}  (via ${hit})`);
    }
    expect(
      violations,
      "Função pública lendo conversa/mensagem sem a porta da Carteira por responsável " +
        "(convex/lib/memberScopeDb.ts). Com o módulo ligado, um membro restrito leria a carteira " +
        "de outro. Chame canAccessConversation/assertConversationAccess/loadMemberScope… ou, se " +
        "não expõe conversa, liste em EXEMPT com o motivo."
    ).toEqual([]);
  });

  test("exceções públicas sem entrada velha (existe, toca o padrão, ainda sem porta) e sem duplicata", () => {
    const stale: string[] = [];
    for (const [map, keys] of [
      ["EXEMPT", Object.keys(EXEMPT)],
      ["PENDING_LATER_PR", Object.keys(PENDING_LATER_PR)],
    ] as const) {
      for (const key of keys) {
        const f = BY_KEY.get(key);
        if (!f) stale.push(`${map} ${key}: função não existe`);
        else if (!isPublic(f.kind)) stale.push(`${map} ${key}: não é mais pública`);
        else if (gated(f)) stale.push(`${map} ${key}: já chama a porta — tire da lista`);
        else if (!touches(f)) stale.push(`${map} ${key}: não toca mais conversa/mensagem — tire da lista`);
      }
    }
    expect(stale).toEqual([]);
    expect(Object.keys(EXEMPT).filter((k) => k in PENDING_LATER_PR)).toEqual([]);
    for (const [k, p] of Object.entries(PENDING_LATER_PR)) expect(p.reason.length, k).toBeGreaterThan(10);
  });

  test("internas que servem um membro e leem conversa/mensagem: porta ou listadas", () => {
    const violations: string[] = [];
    for (const f of ALL) {
      if (isPublic(f.kind) || !servesMember(f) || gated(f)) continue;
      if (f.key in PENDING_INTERNAL_PR3 || f.key in INTERNAL_EXEMPT) continue;
      const hit = touches(f);
      if (hit) violations.push(`${f.key}  (via ${hit})`);
    }
    expect(violations).toEqual([]);
  });

  test("exceções internas sem entrada velha e sem duplicata", () => {
    const stale: string[] = [];
    for (const [map, keys] of [
      ["PENDING_INTERNAL_PR3", Object.keys(PENDING_INTERNAL_PR3)],
      ["INTERNAL_EXEMPT", Object.keys(INTERNAL_EXEMPT)],
    ] as const) {
      for (const key of keys) {
        const f = BY_KEY.get(key);
        if (!f) stale.push(`${map} ${key}: função não existe`);
        else if (isPublic(f.kind)) stale.push(`${map} ${key}: virou pública`);
        else if (!servesMember(f)) stale.push(`${map} ${key}: não recebe mais membro nem é chamada pela REST`);
        else if (gated(f)) stale.push(`${map} ${key}: já chama a porta — tire da lista`);
        else if (!touches(f)) stale.push(`${map} ${key}: não toca mais conversa/mensagem — tire da lista`);
      }
    }
    expect(stale).toEqual([]);
    expect(Object.keys(PENDING_INTERNAL_PR3).filter((k) => k in INTERNAL_EXEMPT)).toEqual([]);
  });
});
