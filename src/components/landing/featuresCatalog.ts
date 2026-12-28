/**
 * Catálogo público de funcionalidades (`/funcionalidades` e a seção resumida da landing).
 * Dado puro: a página e a seção só leem daqui.
 *
 * Regra de verdade: `status: "pronto"` só para o que está no CHANGELOG; "opcional" é recurso
 * pronto que vem desligado e o administrador liga; "em-liberacao" depende de terceiro;
 * "em-breve" tem plano escrito; "no-radar" está em estudo, sem data. Nunca promova um item
 * a "pronto" sem entrada no CHANGELOG.
 */
import {
  Bell,
  Bot,
  Building2,
  Code,
  Database,
  Kanban,
  ListChecks,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";

export type FeatureStatus = "pronto" | "opcional" | "em-liberacao" | "em-breve" | "no-radar";

export const FEATURE_STATUS_LABEL: Record<FeatureStatus, string> = defineCopy(() => ({
  pronto: t`Pronto`,
  opcional: t`Você liga se quiser`,
  "em-liberacao": t`Em liberação`,
  "em-breve": t`Em breve`,
  "no-radar": t`No radar`,
}));

export interface FeatureItem {
  name: string;
  /** Benefício em uma frase, na língua de quem atende. */
  text: string;
  /** Ausente = "pronto". */
  status?: FeatureStatus;
}

export interface FeatureArea {
  id: string;
  title: string;
  icon: LucideIcon;
  /** Uma linha que resume a área. */
  summary: string;
  items: readonly FeatureItem[];
}

export const FEATURE_AREAS: readonly FeatureArea[] = defineCopy(() => [
  {
    id: "conversas",
    title: t`Conversas`,
    icon: MessagesSquare,
    summary: t`Todas as conversas num lugar só, com cara de WhatsApp e memória de CRM.`,
    items: [
      { name: t`Caixa de entrada única`, text: t`WhatsApp, Instagram e Messenger na mesma lista, com notas internas, reações, respostas e encaminhamento.` },
      { name: t`Busca que acha de verdade`, text: t`Procura em mensagens, em áudios transcritos e até no texto das imagens, sem ligar para acento.` },
      { name: t`Respostas rápidas`, text: t`Digite / e mande em um toque o que você responde vinte vezes por dia.` },
      { name: t`Mensagens agendadas`, text: t`Escreva agora e deixe sair na hora certa.` },
      { name: t`Não lidas em destaque`, text: t`O que está esperando resposta sobe e aparece no menu.` },
      { name: t`Nova conversa`, text: t`Comece a conversa pelo CRM. O número é conferido no WhatsApp antes de virar contato.` },
      { name: t`Rascunho guardado`, text: t`O que você estava digitando continua lá quando você volta.` },
    ],
  },
  {
    id: "whatsapp",
    title: t`WhatsApp`,
    icon: MessageCircle,
    summary: t`O balcão do seu negócio, ligado ao CRM do jeito que você preferir.`,
    items: [
      { name: t`Dois jeitos de conectar`, text: t`Pela API oficial da Meta ou por QR code, como no WhatsApp Web. Você escolhe, e nós avisamos os riscos de cada um.` },
      { name: t`Áudio, foto, vídeo e arquivo`, text: t`Envia e recebe tudo, com os tiques de entregue e lido e o "digitando…".` },
      { name: t`Transcrição de áudio`, text: t`O áudio do cliente vira texto para ler, buscar e para a IA entender.`, status: "opcional" },
      { name: t`O que você manda do celular também entra`, text: t`Respondeu pelo aparelho? A conversa fica completa no CRM.` },
      { name: t`Saúde do número`, text: t`Se o número cair ou for bloqueado, você fica sabendo na hora e os envios automáticos param sozinhos.` },
      { name: t`Ritmo seguro de envio`, text: t`Fila com pausas e simulação de digitação para não tratar o seu número como robô.` },
      { name: t`Números de qualquer país`, text: t`Atende clientes do Brasil e de fora, com o país padrão da sua empresa.` },
    ],
  },
  {
    id: "atendente",
    title: t`Atendente IA`,
    icon: Bot,
    summary: t`Uma IA que fala com o seu cliente do seu jeito, e sabe a hora de chamar gente.`,
    items: [
      { name: t`Sugere antes de responder sozinha`, text: t`Começa escrevendo rascunhos para você aprovar. O automático é você quem libera, quando confiar.` },
      { name: t`Entende áudio, foto e PDF`, text: t`O cliente manda do jeito que quiser: comprovante, cardápio, exame, voz.` },
      { name: t`Responde em áudio`, text: t`Quando o cliente fala por áudio, a IA pode responder por áudio.`, status: "opcional" },
      { name: t`Preenche o CRM enquanto conversa`, text: t`Nome, interesse, orçamento: o que o cliente conta vai para o lugar certo.` },
      { name: t`Anda com o lead no funil`, text: t`Avança a etapa quando a conversa mostra que o cliente avançou.` },
      { name: t`Consulta a sua agenda`, text: t`Lê a agenda de eventos e horários que você publicar e responde com a informação atual.` },
      { name: t`Follow-up que ela mesma faz`, text: t`Combinou de voltar a falar na sexta? Ela agenda e manda a mensagem na sexta.` },
      { name: t`Filtro antes de sair`, text: t`Tudo o que a IA manda passa por uma checagem. Ela nunca confirma pagamento sozinha.` },
      { name: t`Não conversa com robô`, text: t`Percebe quando do outro lado é um bot e para, em vez de entrar em loop.` },
      { name: t`Teto de gasto em reais`, text: t`Você define o máximo do mês e é avisado antes de chegar lá.` },
      { name: t`Simulador`, text: t`Converse com a sua IA como se fosse cliente antes de conectar um número.` },
    ],
  },
  {
    id: "equipe",
    title: t`IA e equipe no mesmo time`,
    icon: UserCheck,
    summary: t`A passagem entre a IA e as pessoas é a parte mais cuidada do produto.`,
    items: [
      { name: t`Pedido de ajuda com resumo`, text: t`Quando a conversa pede gente, a IA chama a equipe e entrega o resumo pronto.` },
      { name: t`Espiar antes de assumir`, text: t`Veja a conversa e o que já foi levantado antes de entrar.` },
      { name: t`Assumir em um toque`, text: t`Você entra, a IA para naquela conversa e o lead fica com você.` },
      { name: t`Devolver com instrução`, text: t`Diga "o Pix é este" e devolva. Ela segue de onde parou, sabendo o que você ensinou.` },
      { name: t`Avisos onde você estiver`, text: t`Sino, push no celular, e-mail e Telegram.` },
    ],
  },
  {
    id: "copiloto",
    title: t`Copiloto`,
    icon: Sparkles,
    summary: t`A IA que fala com você, não com o cliente.`,
    items: [
      { name: t`Pergunte ao seu CRM`, text: t`"Quem pediu preço hoje?" Ele responde e já oferece o próximo passo.` },
      { name: t`Faz por você, com as suas permissões`, text: t`Cria tarefa, move lead, agenda mensagem. Ação sensível pede confirmação.` },
      { name: t`Configuração por conversa`, text: t`Conte como é o seu negócio e ele monta atendente, funil e respostas rápidas para você ajustar.` },
      { name: t`Lê o seu material`, text: t`Site, PDF, flyer ou áudio: ele aproveita o que você já tem escrito.` },
      { name: t`No Telegram`, text: t`Resumo do dia, pedidos de ajuda com botões e conversa por texto ou voz, direto no celular.`, status: "opcional" },
    ],
  },
  {
    id: "funil",
    title: t`Funil e contatos`,
    icon: Kanban,
    summary: t`Saber em que pé está cada cliente, sem planilha.`,
    items: [
      { name: t`Funil de arrastar e soltar`, text: t`Etapas do seu jeito, em quadro ou em lista, com quanto tempo cada negócio está parado.` },
      { name: t`Ações em massa`, text: t`Mova, atribua, etiquete ou arquive vários leads de uma vez.` },
      { name: t`Ganhou, perdeu e por quê`, text: t`Fechamento com motivo e valor, venha de quem vier: pessoa, IA ou integração.` },
      { name: t`Ficha completa do contato`, text: t`Mais de 20 campos, campos personalizados e idioma preferido.` },
      { name: t`De onde veio o lead`, text: t`Anúncio, campanha e origem ficam gravados no lead.` },
      { name: t`Formulários`, text: t`Monte um formulário, publique o link ou embuta no site, e cada envio vira lead.` },
    ],
  },
  {
    id: "tarefas",
    title: t`Tarefas e agenda`,
    icon: ListChecks,
    summary: t`O que foi combinado com o cliente não fica na memória de ninguém.`,
    items: [
      { name: t`Projetos e quadro de tarefas`, text: t`Colunas, etiquetas, subtarefas e mais de um responsável, que pode ser gente ou IA.` },
      { name: t`Lembretes`, text: t`Aviso antes e na hora do vencimento.` },
      { name: t`Tarefa ligada ao lead`, text: t`Da tarefa para a conversa em um toque, e de volta.` },
      { name: t`Agenda`, text: t`Dia, semana e mês, com arrastar para remarcar.` },
    ],
  },
  {
    id: "campanhas",
    title: t`Campanhas e grupos`,
    icon: Megaphone,
    summary: t`Falar com muita gente sem perder o tom de conversa.`,
    items: [
      { name: t`Campanhas de WhatsApp`, text: t`Envio para um segmento, uma lista ou uma planilha, com variações de texto e relatório.` },
      { name: t`Horário e ritmo`, text: t`Sai só nos dias e horas que você definir, na velocidade segura para o seu número.` },
      { name: t`Quem pediu para sair, sai`, text: t`Lista de descadastro respeitada em todo envio.` },
      { name: t`Grupos de WhatsApp`, text: t`Acompanhe os grupos que escolher, sem transformar cada participante em lead.` },
      { name: t`Publicações programadas`, text: t`Texto fixo ou escrito pela IA, com aprovação antes de sair, se você quiser.` },
      { name: t`IA no grupo`, text: t`Responde quando é chamada e faz o resumo do que rolou.` },
    ],
  },
  {
    id: "canais",
    title: t`Outros canais`,
    icon: Send,
    summary: t`A mesma caixa de entrada para onde o seu cliente estiver.`,
    items: [
      { name: t`Instagram Direct`, text: t`Mensagens, respostas a story e a post na mesma caixa, com o Atendente IA.`, status: "em-liberacao" },
      { name: t`Facebook Messenger`, text: t`As conversas da sua página, junto com as outras.`, status: "em-liberacao" },
      { name: t`Tradução automática`, text: t`O cliente escreve em outra língua, você lê em português e a resposta sai na língua dele.`, status: "opcional" },
      { name: t`E-mail na caixa de entrada`, text: t`Receber e responder e-mail como mais uma conversa do cliente.`, status: "em-breve" },
      { name: t`Atendimento por Telegram`, text: t`Atender o seu cliente também pelo Telegram.`, status: "no-radar" },
    ],
  },
  {
    id: "avisos",
    title: t`Avisos e aplicativo`,
    icon: Bell,
    summary: t`Fica no seu celular como um aplicativo, e avisa só o que importa.`,
    items: [
      { name: t`Aplicativo instalável`, text: t`No Android, no iPhone e no computador, sem loja de aplicativos.` },
      { name: t`Notificações no celular`, text: t`Mensagem nova e pedido de ajuda chegam mesmo com o app fechado.` },
      { name: t`Silêncio quando você quer`, text: t`Pausa de uma hora, até amanhã ou horário de descanso. Só o urgente passa.` },
      { name: t`Resumo por e-mail`, text: t`O que ficou sem ler chega no e-mail, e o resumo do dia sai de manhã.` },
      { name: t`Quatro temas`, text: t`Estilo WhatsApp, WhatsApp escuro, Escuro e Claro.` },
    ],
  },
  {
    id: "empresa",
    title: t`Para empresas com mais gente`,
    icon: Building2,
    summary: t`Cresce com a operação, sem cobrar por cabeça.`,
    items: [
      { name: t`Usuários ilimitados`, text: t`Ninguém fica de fora do atendimento para economizar licença.` },
      { name: t`Papéis e permissões`, text: t`Cada pessoa vê e faz só o que o papel dela permite.` },
      { name: t`Várias empresas, um login`, text: t`Quem trabalha em mais de uma empresa troca de uma para outra sem sair.` },
      { name: t`Unidades e setores`, text: t`Transfira conversas entre setores e acompanhe cada unidade.`, status: "opcional" },
      { name: t`Relatórios`, text: t`Quem chegou, o que fechou e como foi o atendimento, por período, unidade e campanha.`, status: "opcional" },
      { name: t`Retorno dos anúncios`, text: t`Quanto custou e quanto vendeu cada origem de anúncio.`, status: "opcional" },
    ],
  },
  {
    id: "dados",
    title: t`Seus dados`,
    icon: Database,
    summary: t`O que é seu continua seu, e sai com você quando quiser.`,
    items: [
      { name: t`Exportar tudo`, text: t`Planilha por tipo de dado ou uma cópia completa da conta.` },
      { name: t`Importar planilha`, text: t`Traga contatos e leads, com simulação antes e desfazer depois.` },
      { name: t`Histórico de alterações`, text: t`Quem mudou o quê e quando, pessoa ou IA.` },
      { name: t`Cada empresa isolada`, text: t`Os dados de uma empresa nunca aparecem para outra.` },
      { name: t`IA só com o seu aceite`, text: t`A IA fica desligada até o administrador ligar e aceitar o aviso de privacidade.` },
    ],
  },
  {
    id: "desenvolvedores",
    title: t`Para quem programa`,
    icon: Code,
    summary: t`Código aberto e portas abertas para as suas integrações e os seus agentes.`,
    items: [
      { name: t`Código aberto`, text: t`Licença MIT. Leia, audite, rode no seu servidor, adapte.` },
      { name: t`API REST`, text: t`Tudo o que a tela faz, com chave e permissão por rota.` },
      { name: t`Webhooks`, text: t`Seu sistema é avisado quando algo acontece no CRM, com assinatura para conferir a origem.` },
      { name: t`Servidor MCP`, text: t`Seus agentes de IA trabalham dentro do CRM com as mesmas regras da equipe.` },
      { name: t`Documentação e área de testes`, text: t`Experimente as chamadas no navegador antes de escrever código.` },
    ],
  },
]);

/** O que vem depois. "em-breve" tem plano escrito; "no-radar" está em estudo, sem data. */
export const FEATURE_ROADMAP: readonly (FeatureItem & { status: "em-liberacao" | "em-breve" | "no-radar" })[] = defineCopy(() => [
  { name: t`Instagram e Messenger para todas as contas`, text: t`Já funcionam. Falta a Meta concluir a revisão do aplicativo para liberarmos a qualquer cliente.`, status: "em-liberacao" },
  { name: t`E-mail na caixa de entrada`, text: t`Receber e responder e-mail como mais uma conversa do cliente, ao lado do WhatsApp.`, status: "em-breve" },
  { name: t`Por que a IA respondeu isso`, text: t`A trilha de cada resposta: o que ela leu, o que decidiu e por quê.`, status: "em-breve" },
  { name: t`Perguntas que ficaram sem resposta`, text: t`A lista do que os clientes perguntaram e a IA não sabia, para você ensinar de uma vez.`, status: "em-breve" },
  { name: t`Motivos de perda e radar de risco`, text: t`Onde as vendas estão escapando e quais conversas estão esfriando.`, status: "em-breve" },
  { name: t`Página de novidades`, text: t`O que mudou em cada versão, em linguagem de gente, dentro do site.`, status: "em-breve" },
  { name: t`Programa de parceiros`, text: t`Para quem indica, implanta ou revende o HNBCRM.`, status: "em-breve" },
  { name: t`Automações`, text: t`Regras do tipo "quando isso acontecer, faça aquilo", sem programar.`, status: "no-radar" },
  { name: t`Distribuição automática de leads`, text: t`Cada lead novo vai para a próxima pessoa da vez.`, status: "no-radar" },
  { name: t`Leads de anúncios e portais`, text: t`Formulários de anúncio da Meta e portais de imóveis entrando direto no funil.`, status: "no-radar" },
  { name: t`Base de conhecimento com busca`, text: t`A IA consultando documentos longos, como tabelas e manuais.`, status: "no-radar" },
  { name: t`Previsão de vendas`, text: t`Quanto deve fechar no mês, pela chance de cada etapa.`, status: "no-radar" },
  { name: t`Entrar com Google e verificação em duas etapas`, text: t`Mais jeitos de entrar, e mais proteção na conta.`, status: "no-radar" },
  { name: t`Atendimento por Telegram`, text: t`Atender o seu cliente também pelo Telegram.`, status: "no-radar" },
  { name: t`Interface em inglês`, text: t`O HNBCRM para equipes que não trabalham em português.`, status: "no-radar" },
]);

export interface FeatureHighlight {
  icon: LucideIcon;
  title: string;
  text: string;
}

/** Resumo da landing: oito destaques, todos prontos hoje. */
export const FEATURE_HIGHLIGHTS: readonly FeatureHighlight[] = defineCopy(() => [
  { icon: MessagesSquare, title: t`Caixa de entrada única`, text: t`Todas as conversas num lugar, com busca até dentro de áudio e imagem.` },
  { icon: Bot, title: t`Atendente IA`, text: t`Entende texto, áudio, foto e PDF. Sugere primeiro; o automático é você quem libera.` },
  { icon: UserCheck, title: t`Passagem para a equipe`, text: t`A IA chama gente com o resumo pronto. Você devolve com uma instrução.` },
  { icon: Kanban, title: t`Funil e tarefas`, text: t`Cada cliente na etapa certa, e o combinado virando tarefa com lembrete.` },
  { icon: Megaphone, title: t`Campanhas e grupos`, text: t`Envios em horário e ritmo seguros, e grupos com publicações programadas.` },
  { icon: Bell, title: t`Aplicativo no celular`, text: t`Instala sem loja e avisa na hora, com silêncio quando você quiser.` },
  { icon: Users, title: t`Equipe ilimitada`, text: t`Papéis, permissões e histórico de quem fez o quê, pessoa ou IA.` },
  { icon: ShieldCheck, title: t`Seus dados são seus`, text: t`Exporte tudo quando quiser. Código aberto, com API, webhooks e MCP.` },
]);

export function featureStatus(item: FeatureItem): FeatureStatus {
  return item.status ?? "pronto";
}

/** Contagem por situação, para o resumo no topo da página. */
export function countFeatures(areas: readonly FeatureArea[] = FEATURE_AREAS): Record<FeatureStatus, number> {
  const out: Record<FeatureStatus, number> = { pronto: 0, opcional: 0, "em-liberacao": 0, "em-breve": 0, "no-radar": 0 };
  for (const area of areas) for (const item of area.items) out[featureStatus(item)] += 1;
  return out;
}
