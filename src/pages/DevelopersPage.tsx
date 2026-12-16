import { useState, useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router";
import {
  ArrowLeft,
  Bot,
  Check,
  Key,
  Server,
  Table2,
  Globe,
  Webhook,
  Code2,
  Rocket,
  Play,
  Search as SearchIcon,
  Download,
  BookOpen,
  ExternalLink,
  Github,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { cn } from "@/lib/utils";
import { CodeBlock } from "@/components/developers/CodeBlock";
import { ALL_ENDPOINTS, API_CATEGORIES, getEndpointsByCategory } from "@/lib/apiRegistry";
import {
  EVENT_FEED_RETENTION_DAYS,
  WEBHOOK_EVENT_AREAS,
  WEBHOOK_EVENTS,
  type WebhookEventArea,
  type WebhookEventDef,
} from "../../convex/lib/webhookEvents";

/** Ordem das áreas na lista de eventos (a do catálogo). */
const WEBHOOK_EVENT_AREA_ORDER = Object.keys(WEBHOOK_EVENT_AREAS) as WebhookEventArea[];
import { SEO } from "@/components/SEO";
import { Footer } from "@/components/landing/Footer";
import { BrandLogo } from "@/components/ui/BrandLogo";
import { PublicThemeButton } from "@/components/landing/PublicThemeButton";
import { HomeLogoLink } from "@/components/landing/HomeLogoLink";

const sections = [
  { id: "quick-start", label: "Quick Start", icon: Rocket },
  { id: "playground", label: "Playground", icon: Play },
  { id: "auth", label: "Autenticação", icon: Key },
  { id: "mcp", label: "Servidor MCP", icon: Server },
  { id: "mcp-tools", label: "Tools MCP", icon: Table2 },
  { id: "hermes", label: "Hermes Agent", icon: Bot },
  { id: "openclaw", label: "OpenClaw", icon: Bot },
  { id: "agent-skills", label: "Agent Skills", icon: BookOpen },
  { id: "rest-api", label: "API REST", icon: Globe },
  { id: "webhooks", label: "Webhooks", icon: Webhook },
  { id: "examples", label: "Exemplos", icon: Code2 },
];

// URL real do backend que este app usa (derivada do env em runtime).
// Fallback didático só quando o env não existe (ex.: testes).
const API_BASE =
  ((import.meta.env.VITE_CONVEX_URL as string) ?? "").replace(".convex.cloud", ".convex.site") ||
  "https://SEU-DEPLOYMENT.convex.site";

function ToolRow({ name, description, params }: { name: string; description: string; params: string }) {
  return (
    <tr className="border-b border-border last:border-b-0">
      <td className="py-2.5 px-3 font-mono text-xs text-brand-400">{name}</td>
      <td className="py-2.5 px-3 text-sm text-text-secondary">{description}</td>
      <td className="py-2.5 px-3 font-mono text-xs text-text-muted">{params}</td>
    </tr>
  );
}

export function DevelopersPage() {
  const navigate = useNavigate();
  const [activeSection, setActiveSection] = useState("quick-start");
  const [searchQuery, setSearchQuery] = useState("");
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveSection(entry.target.id);
          }
        }
      },
      { rootMargin: "-20% 0px -60% 0px" }
    );

    for (const section of sections) {
      const el = document.getElementById(section.id);
      if (el) {
        sectionRefs.current[section.id] = el;
        observer.observe(el);
      }
    }

    return () => observer.disconnect();
  }, []);

  const scrollTo = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth" });
    }
  };

  return (
    <>
      <SEO
        title="Developer Documentation"
        description="API REST, servidor MCP, webhooks e agent skills para integrar IA no HNBCRM. 113 endpoints documentados com playground interativo."
      />
      <div className="min-h-screen bg-surface-base text-text-primary">
        {/* Header */}
      <header className="sticky top-0 z-30 backdrop-blur-md bg-surface-base/90 border-b border-border">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 flex-shrink-0">
            <HomeLogoLink>
              <BrandLogo variant="responsive" size="md" />
            </HomeLogoLink>
            <span className="text-text-muted hidden sm:inline">/</span>
            <span className="text-sm font-medium text-text-secondary hidden sm:inline">Developers</span>
          </div>

          <div className="flex items-center gap-2 flex-1 max-w-sm sm:mx-4">
            <div className="relative flex-1">
              <SearchIcon size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                type="text"
                placeholder="Buscar endpoints..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-2.5 min-h-[44px] bg-surface-overlay border border-border rounded-lg text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
              />
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
            <PublicThemeButton />
            <a
              href="https://github.com/ericmil87/hnbcrm"
              target="_blank"
              rel="noopener noreferrer"
              className="text-text-muted hover:text-text-primary transition-colors hidden sm:inline-flex items-center justify-center min-h-[44px] min-w-[44px]"
              aria-label="GitHub"
            >
              <Github size={20} />
            </a>
            <Link to="/" className="flex-shrink-0">
              <Button variant="ghost" size="sm">
                <ArrowLeft size={16} />
                Voltar
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* Mobile ToC */}
      <nav className="md:hidden sticky top-[69px] z-20 backdrop-blur-md bg-surface-base/90 border-b border-border overflow-x-auto">
        <div className="flex gap-1 px-4 py-2">
          {sections.map((s) =>
            s.id === "playground" ? (
              <Link
                key={s.id}
                to="/developers/playground"
                className="flex items-center gap-1.5 px-3 py-2.5 min-h-[44px] rounded-full text-xs font-medium whitespace-nowrap transition-colors text-text-muted hover:text-text-secondary"
              >
                <s.icon size={14} />
                {s.label}
                <ExternalLink size={10} />
              </Link>
            ) : (
              <button
                key={s.id}
                onClick={() => scrollTo(s.id)}
                className={cn(
                  "flex items-center gap-1.5 px-3 py-2.5 min-h-[44px] rounded-full text-xs font-medium whitespace-nowrap transition-colors",
                  activeSection === s.id
                    ? "bg-brand-500/10 text-brand-400"
                    : "text-text-muted hover:text-text-secondary"
                )}
              >
                <s.icon size={14} />
                {s.label}
              </button>
            )
          )}
        </div>
      </nav>

      <div className="max-w-7xl mx-auto px-4 flex gap-8">
        {/* Desktop Sidebar ToC */}
        <nav className="hidden md:block w-52 flex-shrink-0">
          <div className="sticky top-[73px] py-8 space-y-1">
            {sections.map((s) =>
              s.id === "playground" ? (
                <Link
                  key={s.id}
                  to="/developers/playground"
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left text-text-muted hover:text-text-secondary hover:bg-surface-raised"
                >
                  <s.icon size={16} />
                  {s.label}
                  <ExternalLink size={12} className="ml-auto opacity-50" />
                </Link>
              ) : (
                <button
                  key={s.id}
                  onClick={() => scrollTo(s.id)}
                  className={cn(
                    "w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left",
                    activeSection === s.id
                      ? "bg-brand-500/10 text-brand-400"
                      : "text-text-muted hover:text-text-secondary hover:bg-surface-raised"
                  )}
                >
                  <s.icon size={16} />
                  {s.label}
                </button>
              )
            )}
            <div className="mt-4 pt-4 border-t border-border">
              <a
                href="https://github.com/ericmil87/hnbcrm"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-text-muted hover:text-text-secondary hover:bg-surface-raised"
              >
                <Github size={16} />
                GitHub
                <ExternalLink size={12} className="ml-auto opacity-50" />
              </a>
            </div>
          </div>
        </nav>

        {/* Main Content */}
        <main className="flex-1 min-w-0 py-8 md:py-12 space-y-16 md:space-y-24">
          {/* Hero */}
          <section className="space-y-4">
            <Badge variant="brand">Developer Docs</Badge>
            <h1 className="text-3xl md:text-4xl lg:text-5xl font-bold">
              Developers
            </h1>
            <p className="text-lg text-text-secondary max-w-2xl">
              Build on HNBCRM — integre agentes de IA, automatize workflows e
              estenda seu CRM.
            </p>
            <div className="flex flex-wrap items-center gap-3 mt-2">
              <a
                href="https://github.com/ericmil87/hnbcrm"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-brand-400 hover:text-brand-300 transition-colors"
              >
                <Github size={14} />
                Open Source — MIT License
              </a>
              <span className="text-text-muted">|</span>
              <a
                href="https://www.npmjs.com/package/hnbcrm-mcp"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-text-secondary hover:text-text-primary transition-colors"
              >
                npm: hnbcrm-mcp
              </a>
            </div>
          </section>

          {/* Quick Start */}
          <section id="quick-start" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Rocket className="text-brand-400" size={24} />
              Quick Start
            </h2>
            <p className="text-text-secondary">
              Comece a usar a API em 3 passos simples.
            </p>

            <Card className="p-6 mb-8">
              <div className="flex items-center gap-2 mb-3">
                <Github size={18} className="text-brand-400" />
                <h3 className="font-semibold text-text-primary">Self-host</h3>
                <Badge variant="brand">Open Source</Badge>
              </div>
              <p className="text-sm text-text-secondary mb-4">
                Clone o repositorio e rode localmente em minutos.
              </p>
              <CodeBlock>{`git clone https://github.com/ericmil87/hnbcrm.git
cd hnbcrm
npm install
npm run dev`}</CodeBlock>
            </Card>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Step 1 */}
              <Card className="p-6 space-y-3">
                <div className="w-8 h-8 rounded-full bg-brand-500/10 border border-brand-500 flex items-center justify-center">
                  <span className="text-sm font-bold text-brand-500">1</span>
                </div>
                <h3 className="font-semibold text-text-primary">Gere sua API Key</h3>
                <p className="text-sm text-text-secondary">
                  Acesse <span className="text-brand-400">Configurações &gt; API Keys</span> no app e crie uma nova chave.
                </p>
              </Card>

              {/* Step 2 */}
              <Card className="p-6 space-y-3">
                <div className="w-8 h-8 rounded-full bg-brand-500/10 border border-brand-500 flex items-center justify-center">
                  <span className="text-sm font-bold text-brand-500">2</span>
                </div>
                <h3 className="font-semibold text-text-primary">Faça sua primeira chamada</h3>
                <p className="text-sm text-text-secondary">
                  Use cURL ou qualquer HTTP client:
                </p>
                <CodeBlock language="bash">{`curl -X GET "${API_BASE}/api/v1/boards" \\
  -H "X-API-Key: sua_chave_aqui"`}</CodeBlock>
              </Card>

              {/* Step 3 */}
              <Card className="p-6 space-y-3">
                <div className="w-8 h-8 rounded-full bg-brand-500/10 border border-brand-500 flex items-center justify-center">
                  <span className="text-sm font-bold text-brand-500">3</span>
                </div>
                <h3 className="font-semibold text-text-primary">Explore o Playground</h3>
                <p className="text-sm text-text-secondary">
                  Teste todos os endpoints direto do navegador em tela cheia.
                </p>
                <Link to="/developers/playground">
                  <Button variant="primary" size="sm">
                    <Play size={14} />
                    Abrir Playground
                  </Button>
                </Link>
              </Card>
            </div>
          </section>

          {/* Playground CTA */}
          <section id="playground" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Play className="text-brand-400" size={24} />
              API Playground
            </h2>
            <Card className="p-8 flex flex-col md:flex-row items-center gap-6">
              <div className="w-14 h-14 rounded-2xl bg-brand-500/10 border border-brand-500/30 flex items-center justify-center flex-shrink-0">
                <Play size={28} className="text-brand-500" />
              </div>
              <div className="flex-1 text-center md:text-left">
                <h3 className="text-lg font-semibold text-text-primary mb-1">
                  Teste endpoints em tempo real
                </h3>
                <p className="text-sm text-text-secondary">
                  Configure sua Base URL e API Key, selecione um endpoint e envie requisições — tudo direto do navegador.
                </p>
              </div>
              <div className="flex items-center gap-3 flex-shrink-0">
                <a href="/api/v1/openapi.json" target="_blank" rel="noopener noreferrer">
                  <Button variant="ghost" size="sm">
                    <Download size={14} />
                    OpenAPI Spec
                  </Button>
                </a>
                <Link to="/developers/playground">
                  <Button variant="primary">
                    <Play size={16} />
                    Abrir Playground
                  </Button>
                </Link>
              </div>
            </Card>
          </section>

          {/* Authentication */}
          <section id="auth" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Key className="text-brand-400" size={24} />
              Autenticação
            </h2>
            <p className="text-text-secondary">
              Todas as chamadas a API REST e ao servidor MCP são autenticadas via
              chave de API. Gere suas chaves em{" "}
              <span className="text-brand-400 font-medium">
                Configurações &gt; API Keys
              </span>{" "}
              dentro do app.
            </p>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Como usar</h3>
              <p className="text-sm text-text-secondary">
                Envie o header <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">X-API-Key</code> em
                todas as requisições:
              </p>
              <p className="text-sm text-text-secondary">
                Cada rota exige a permissão RBAC correspondente do membro dono da chave (as mesmas
                da interface — ex.: excluir lead exige <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">leads: full</code>,
                exportar/importar dados exige <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">settings: manage</code>).
                A tabela completa rota → permissão está no <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">/llms-full.txt</code>.
              </p>
              <CodeBlock language="bash">{`curl -X GET "${API_BASE}/api/v1/leads" \\
  -H "X-API-Key: sua_chave_aqui"`}</CodeBlock>
            </Card>

            <Card className="p-6 space-y-3">
              <h3 className="font-semibold text-text-primary">Respostas de erro</h3>
              <div className="text-sm text-text-secondary space-y-2">
                <p>
                  <code className="text-semantic-error bg-surface-overlay px-1.5 py-0.5 rounded text-xs">401</code>{" "}
                  — Chave inválida ou ausente
                </p>
                <p>
                  <code className="text-semantic-error bg-surface-overlay px-1.5 py-0.5 rounded text-xs">403</code>{" "}
                  — Sem permissão para o recurso
                </p>
                <p>
                  <code className="text-semantic-error bg-surface-overlay px-1.5 py-0.5 rounded text-xs">429</code>{" "}
                  — Rate limit excedido (300 requisições/minuto por chave)
                </p>
              </div>
            </Card>
          </section>

          {/* MCP Server */}
          <section id="mcp" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Server className="text-brand-400" size={24} />
              Servidor MCP
            </h2>
            <p className="text-text-secondary">
              O Model Context Protocol (MCP) permite que agentes de IA interajam
              diretamente com seu CRM de forma estruturada e segura.
            </p>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Instalação</h3>
              <CodeBlock language="bash">{`npx hnbcrm-mcp`}</CodeBlock>
              <p className="text-sm text-text-muted">
                Disponível via{" "}
                <a href="https://www.npmjs.com/package/hnbcrm-mcp" target="_blank" rel="noopener noreferrer" className="text-brand-400 hover:underline">
                  npm
                </a>.
              </p>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                Configuração — Claude Desktop
              </h3>
              <p className="text-sm text-text-secondary">
                Adicione ao seu <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">claude_desktop_config.json</code>:
              </p>
              <CodeBlock language="json">{`{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_KEY": "sua_chave_aqui",
        "HNBCRM_API_URL": "${API_BASE}"
      }
    }
  }
}`}</CodeBlock>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                Configuração — Claude Code
              </h3>
              <p className="text-sm text-text-secondary">
                No seu <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">.mcp.json</code> do projeto:
              </p>
              <CodeBlock language="json">{`{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_KEY": "sua_chave_aqui",
        "HNBCRM_API_URL": "${API_BASE}"
      }
    }
  }
}`}</CodeBlock>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                Configuração — Cursor / VS Code
              </h3>
              <p className="text-sm text-text-secondary">
                Adicione ao <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">.cursor/mcp.json</code> ou <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">.vscode/mcp.json</code>:
              </p>
              <CodeBlock language="json">{`{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_KEY": "sua_chave_aqui",
        "HNBCRM_API_URL": "${API_BASE}"
      }
    }
  }
}`}</CodeBlock>
            </Card>
          </section>

          {/* MCP Tools Reference */}
          <section id="mcp-tools" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Table2 className="text-brand-400" size={24} />
              Tools MCP — Referência
            </h2>
            <p className="text-text-secondary">
              O servidor MCP expõe 117 ferramentas organizadas por categoria. Cada
              ferramenta corresponde a uma ação no CRM.
            </p>

            {/* Leads */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Leads
                  <Badge variant="brand">9 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_create_lead" description="Cria um novo lead no pipeline" params="title, contact?, value?" />
                    <ToolRow name="crm_list_leads" description="Lista leads com filtros" params="boardId?, stageId?, assignedTo?" />
                    <ToolRow name="crm_get_lead" description="Retorna detalhes de um lead" params="id" />
                    <ToolRow name="crm_update_lead" description="Atualiza campos de um lead" params="leadId, title?, value?, priority?" />
                    <ToolRow name="crm_delete_lead" description="Remove um lead permanentemente" params="leadId" />
                    <ToolRow name="crm_move_lead" description="Move lead para outra etapa" params="leadId, stageId" />
                    <ToolRow name="crm_assign_lead" description="Atribui lead a um membro" params="leadId, assignedTo?" />
                    <ToolRow name="crm_list_lead_sources" description="Lista as fontes de lead da organização (valores válidos de sourceId)" params="—" />
                    <ToolRow name="crm_list_field_definitions" description="Lista os campos personalizados (chave, tipo, opções) antes de preencher customFields" params="—" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Contacts */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Contatos
                  <Badge variant="brand">8 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_list_contacts" description="Lista todos os contatos" params="—" />
                    <ToolRow name="crm_get_contact" description="Retorna detalhes do contato" params="id" />
                    <ToolRow name="crm_create_contact" description="Cria um novo contato" params="firstName?, email?, phone?, company?" />
                    <ToolRow name="crm_update_contact" description="Atualiza dados do contato" params="contactId, fields..." />
                    <ToolRow name="crm_enrich_contact" description="Adiciona dados de enriquecimento" params="contactId, fields, source" />
                    <ToolRow name="crm_get_contact_gaps" description="Identifica campos vazios" params="id" />
                    <ToolRow name="crm_search_contacts" description="Busca contatos por texto" params="query, limit?" />
                    <ToolRow name="crm_find_contact" description="Procura o contato pelo telefone ou e-mail EXATO antes de criar (evita duplicado)" params="phone?, email?" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Conversations */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Conversas
                  <Badge variant="brand">12 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_list_conversations" description="Lista conversas de um lead" params="leadId?" />
                    <ToolRow name="crm_get_messages" description="Retorna mensagens de uma conversa (com translatedText e metadata.translation quando há tradução)" params="conversationId, limit?, cursor?" />
                    <ToolRow name="crm_send_message" description="Envia mensagem em uma conversa (com tradução automática opcional). Para número que o gateway disse não ter WhatsApp, recusa com 409 até um humano confirmar (notOnWhatsappAck)" params="conversationId, content, language?, notOnWhatsappAck?" />
                    <ToolRow name="crm_list_whatsapp_channels" description="Lista os números de WhatsApp ativos que podem iniciar conversa" params="—" />
                    <ToolRow name="crm_start_conversation" description="Inicia conversa 1 a 1 pelo WhatsApp (verifica o número no bridge; reaproveita ou cria o lead)" params="channelConfigId, phone | contactId, content?, optOutAck?" />
                    <ToolRow name="crm_send_template_message" description="Envia um template Meta aprovado numa conversa (reabre fora da janela de 24h). Exige idempotencyKey; número em opt-out responde 409 até um humano confirmar (optOutAck)" params="conversationId, templateName, languageCode, idempotencyKey, components?" />
                    <ToolRow name="crm_mark_conversation_read" description="Marca a conversa como lida (o cliente vê a confirmação de leitura)" params="conversationId" />
                    <ToolRow name="crm_archive_conversation" description="Arquiva ou desarquiva a conversa; nada vai ao cliente" params="conversationId, archived?" />
                    <ToolRow name="crm_assume_conversation" description="Assume a conversa (chave de pessoa pausa a IA; chave agente só vira responsável, nunca tira de uma pessoa)" params="conversationId" />
                    <ToolRow name="crm_get_conversation_ai_state" description="Diz se o Atendente IA está agindo na conversa antes de responder" params="conversationId" />
                    <ToolRow name="crm_pause_conversation_ai" description="Pausa ou retoma o Atendente IA numa conversa (chave agente só retoma pausa feita por agente)" params="conversationId, paused?" />
                    <ToolRow name="crm_request_human_approval" description="Pede a uma pessoa um ato que só ela faz (lançar campanha, ativar publicação, tirar opt-out); avisa no app" params="kind, entityId?, note" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Arquivos e eventos */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Arquivos e eventos
                  <Badge variant="brand">5 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_upload_file" description="Envia um arquivo ao CRM e devolve o fileId (para anexar em crm_send_message)" params="base64 + name | path" />
                    <ToolRow name="crm_get_file_url" description="URL de download de anexo, documento de lead ou foto de contato (trate como segredo)" params="fileId" />
                    <ToolRow name="crm_delete_file" description="Apaga um arquivo enviado pela API (anexo ainda não usado numa mensagem, documento de lead ou foto de contato)" params="fileId" />
                    <ToolRow name="crm_list_event_types" description="Lista os nomes de evento (webhooks e feed), com área e campos pessoais" params="—" />
                    <ToolRow name="crm_poll_events" description="Puxa os eventos do CRM com cursor, sem URL pública (feed ligado em Configurações)" params="after?, types?, limit?" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Instagram e Messenger */}
            <Card className="p-4 space-y-3">
              <h3 className="font-semibold text-text-primary flex items-center gap-2">
                Instagram e Messenger na API REST
                <Badge variant="brand">novo</Badge>
              </h3>
              <ul className="list-disc pl-5 space-y-1.5 text-sm text-text-secondary">
                <li>
                  <code className="font-mono text-brand-400">GET /api/v1/conversations/channels</code> lista
                  também os canais <code className="font-mono text-brand-400">instagram</code> e{" "}
                  <code className="font-mono text-brand-400">messenger</code>, com os campos{" "}
                  <code className="font-mono text-brand-400">channel</code>,{" "}
                  <code className="font-mono text-brand-400">transport</code>,{" "}
                  <code className="font-mono text-brand-400">accountLabel</code>,{" "}
                  <code className="font-mono text-brand-400">handle</code> e{" "}
                  <code className="font-mono text-brand-400">canStart</code> (sempre{" "}
                  <code className="font-mono text-brand-400">false</code> nesses canais).
                </li>
                <li>
                  Instagram e Messenger não permitem iniciar conversa nem templates:{" "}
                  <code className="font-mono text-brand-400">/start</code> e{" "}
                  <code className="font-mono text-brand-400">/send-template</code> respondem 400.
                </li>
                <li>
                  <code className="font-mono text-brand-400">/receive</code> aceita{" "}
                  <code className="font-mono text-brand-400">channel: "instagram" | "messenger"</code>{" "}
                  apenas com <code className="font-mono text-brand-400">contactId</code>.
                </li>
                <li>
                  <code className="font-mono text-brand-400">GET /api/v1/conversations?channelConfigId=</code>{" "}
                  filtra as conversas por conta conectada.
                </li>
                <li>
                  Os webhooks <code className="font-mono text-brand-400">message.received</code> e{" "}
                  <code className="font-mono text-brand-400">message.sent</code> trazem{" "}
                  <code className="font-mono text-brand-400">channel</code> igual a{" "}
                  <code className="font-mono text-brand-400">instagram</code> ou{" "}
                  <code className="font-mono text-brand-400">messenger</code>;{" "}
                  <code className="font-mono text-brand-400">channel.session_lost</code> traz{" "}
                  <code className="font-mono text-brand-400">provider</code> com esses mesmos valores.
                </li>
              </ul>
            </Card>

            {/* Tradução automática */}
            <Card className="p-4 space-y-3">
              <h3 className="font-semibold text-text-primary flex items-center gap-2">
                Tradução automática nas conversas
                <Badge variant="brand">novo</Badge>
              </h3>
              <ul className="list-disc pl-5 space-y-1.5 text-sm text-text-secondary">
                <li>
                  O recurso é opcional e fica desligado por empresa. Com ele ligado, cada mensagem pode trazer{" "}
                  <code className="font-mono text-brand-400">translatedText</code> (sempre a versão no idioma da equipe) e{" "}
                  <code className="font-mono text-brand-400">metadata.translation</code> (
                  <code className="font-mono text-brand-400">status</code>,{" "}
                  <code className="font-mono text-brand-400">role</code>,{" "}
                  <code className="font-mono text-brand-400">sourceLang</code>,{" "}
                  <code className="font-mono text-brand-400">targetLang</code>,{" "}
                  <code className="font-mono text-brand-400">engine</code>, e quando existem{" "}
                  <code className="font-mono text-brand-400">reason</code> e{" "}
                  <code className="font-mono text-brand-400">edited</code>).
                </li>
                <li>
                  <code className="font-mono text-brand-400">content</code> é sempre o texto que trafegou pelo canal, no idioma do cliente. A tradução nunca o substitui.
                </li>
                <li>
                  <code className="font-mono text-brand-400">POST /api/v1/conversations/send</code> aceita{" "}
                  <code className="font-mono text-brand-400">language</code> opcional:{" "}
                  <code className="font-mono text-brand-400">"auto"</code>,{" "}
                  <code className="font-mono text-brand-400">"off"</code> ou um código de idioma (por exemplo{" "}
                  <code className="font-mono text-brand-400">es</code>). Sem ele, vale o comportamento da conversa; qualquer outro valor responde 400. A mesma opção existe na ferramenta{" "}
                  <code className="font-mono text-brand-400">crm_send_message</code>. O código por mensagem fica em{" "}
                  <code className="font-mono text-brand-400">metadata.translationTarget</code>.
                </li>
                <li>
                  Quem já traduziu o texto pode enviar{" "}
                  <code className="font-mono text-brand-400">translation: {"{"} authoredText, sourceLang, targetLang, edited? {"}"}</code>
                  : o <code className="font-mono text-brand-400">content</code> deve ser o texto já traduzido (formato inválido responde 400).
                </li>
                <li>
                  Se a tradução de saída falhar, a mensagem fica com{" "}
                  <code className="font-mono text-brand-400">deliveryStatus: "failed"</code> e{" "}
                  <code className="font-mono text-brand-400">metadata.deliveryError</code> começando com "Tradução falhou: …"; nada é enviado.
                </li>
                <li>
                  Contatos têm <code className="font-mono text-brand-400">preferredLanguage</code> (por exemplo{" "}
                  <code className="font-mono text-brand-400">es</code>, <code className="font-mono text-brand-400">pt-BR</code>; vazio limpa), aceito em{" "}
                  <code className="font-mono text-brand-400">/contacts/create</code> e <code className="font-mono text-brand-400">/contacts/update</code>.
                </li>
                <li>
                  O idioma da conversa vem de contato, detecção automática ou ajuste manual. Os webhooks{" "}
                  <code className="font-mono text-brand-400">message.received</code> e{" "}
                  <code className="font-mono text-brand-400">message.sent</code> não carregam o texto, então não mudam.
                </li>
              </ul>
            </Card>

            {/* Handoffs */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Handoffs
                  <Badge variant="brand">4 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_request_handoff" description="Solicita repasse IA para humano" params="leadId, reason" />
                    <ToolRow name="crm_list_handoffs" description="Lista handoffs por status" params="status?" />
                    <ToolRow name="crm_accept_handoff" description="Aceita um handoff pendente" params="handoffId, notes?" />
                    <ToolRow name="crm_reject_handoff" description="Rejeita um handoff pendente" params="handoffId, notes?" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Campanhas */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Campanhas de WhatsApp
                  <Badge variant="brand">19 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_list_campaigns" description="Lista campanhas com status e contadores" params="status?" />
                    <ToolRow name="crm_get_campaign" description="Detalhes de uma campanha" params="campaignId" />
                    <ToolRow name="crm_campaign_report" description="Taxas de entrega/leitura/resposta, falhas, custo" params="campaignId" />
                    <ToolRow name="crm_create_campaign" description="Cria um rascunho (texto ou template Meta + público)" params="name, channelConfigId, content" />
                    <ToolRow name="crm_add_campaign_recipients" description="Números manuais ou CSV com mapeamento" params="campaignId, entries? | csv?" />
                    <ToolRow name="crm_launch_campaign" description="Lança com os aceites humanos obrigatórios" params="campaignId, consentAck" />
                    <ToolRow name="crm_pause_campaign" description="Pausa os envios" params="campaignId" />
                    <ToolRow name="crm_resume_campaign" description="Retoma uma campanha pausada" params="campaignId" />
                    <ToolRow name="crm_cancel_campaign" description="Cancela (pendentes são pulados)" params="campaignId" />
                    <ToolRow name="crm_list_opt_outs" description="Lista de supressão (não contatar)" params="search?" />
                    <ToolRow name="crm_add_opt_out" description="Marca um telefone como não contatar" params="phone | contactId" />
                    <ToolRow name="crm_list_whatsapp_templates" description="Templates Meta em cache do canal" params="channelConfigId" />
                    <ToolRow name="crm_update_campaign" description="Edita um rascunho (qualquer campo) ou uma campanha pausada/agendada (só descrição, agenda, ritmo e segurança). Nunca lança" params="campaignId, patch" />
                    <ToolRow name="crm_delete_campaign" description="Exclui a campanha e os destinatários, sem volta. Exige confirm: true e campaigns:full" params="campaignId, confirm" />
                    <ToolRow name="crm_preview_campaign_audience" description="Simula o público (quantos e uma amostra); não envia nada" params="filters? | source?, groupChatIds?" />
                    <ToolRow name="crm_retry_failed_campaign_recipients" description="Reenfileira as falhas. Recusado em cancelada; em pausada não retoma (resumeRequired); em concluída envia de novo na hora" params="campaignId" />
                    <ToolRow name="crm_get_campaign_safe_defaults" description="Ritmo, tetos e aquecimento seguros do canal" params="channelConfigId, tier?" />
                    <ToolRow name="crm_sync_whatsapp_templates" description="Atualiza da Meta os templates em cache do canal" params="channelConfigId" />
                    <ToolRow name="crm_get_whatsapp_tier" description="Lê o nível de limite de mensagens do portfólio Meta" params="channelConfigId" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Grupos de WhatsApp */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Grupos de WhatsApp
                  <Badge variant="brand">13 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_list_groups" description="Grupos dos números bridge (acompanhar é opt-in por grupo); cada item traz mediaPolicy/effectiveMedia (política de download de mídia por tipo)" params="channelConfigId?" />
                    <ToolRow name="crm_get_group" description="Grupo com a lista de participantes, a política de IA e a política de mídia (mediaPolicy/effectiveMedia)" params="groupChatId" />
                    <ToolRow name="crm_send_group_message" description="Envia mensagem num grupo acompanhado (com menções)" params="groupChatId, content, mentions?" />
                    <ToolRow name="crm_list_group_posts" description="Publicações programadas nos grupos" params="status?" />
                    <ToolRow name="crm_get_group_post" description="Detalhes de uma publicação programada" params="groupPostId" />
                    <ToolRow name="crm_create_group_post" description="Cria a publicação como rascunho (nunca ativa)" params="name, groupChatIds, schedule, content" />
                    <ToolRow name="crm_pause_group_post" description="Pausa uma publicação ativa" params="groupPostId" />
                    <ToolRow name="crm_approve_group_post" description="Aprova o texto da IA que aguarda revisão" params="groupPostId, editedText?" />
                    <ToolRow name="crm_get_group_messages" description="Últimas mensagens de um grupo acompanhado" params="groupChatId, limit?" />
                    <ToolRow name="crm_set_group_monitored" description="Liga ou desliga o acompanhamento do grupo. Desligar apaga a lista de participantes (exige confirm: true)" params="groupChatId, monitored, confirm?" />
                    <ToolRow name="crm_sync_groups" description="Atualiza a lista de grupos do número a partir do celular (não passa a acompanhar nada)" params="channelConfigId" />
                    <ToolRow name="crm_update_group_post" description="Edita a publicação sem mudar o status. Em publicação ativa, mudar grupos, agenda ou conteúdo exige campaigns:full" params="groupPostId, name?, groupChatIds?, schedule?, content?" />
                    <ToolRow name="crm_reject_group_post" description="Descarta o texto da IA que aguarda revisão (exige confirm: true)" params="groupPostId, confirm, reason?" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Pipeline */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Pipeline
                  <Badge variant="brand">4 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_list_boards" description="Lista boards com suas etapas" params="—" />
                    <ToolRow name="crm_whoami" description="Quem sou eu: organização, membro, chave (age como agente ou pessoa) e permissões efetivas. Chame primeiro" params="—" />
                    <ToolRow name="crm_list_team" description="Lista membros da equipe" params="—" />
                    <ToolRow name="crm_get_dashboard" description="Retorna analytics do pipeline" params="—" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Activities */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Atividades
                  <Badge variant="brand">2 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_get_activities" description="Timeline de atividades do lead" params="leadId, limit?" />
                    <ToolRow name="crm_create_activity" description="Registra nota, ligação ou email" params="leadId, type, content?" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Tasks */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Tarefas
                  <Badge variant="brand">14 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_list_tasks" description="Lista tarefas com filtros" params="status?, priority?, assignedTo?" />
                    <ToolRow name="crm_get_task" description="Retorna detalhes de uma tarefa" params="taskId" />
                    <ToolRow name="crm_create_task" description="Cria nova tarefa ou lembrete" params="title, type?, dueDate?" />
                    <ToolRow name="crm_update_task" description="Atualiza campos da tarefa, inclusive responsável e checklist. Datas em ms ou ISO 8601 (sem fuso = fuso da organização)" params="taskId, title?, assignedTo?, checklist?" />
                    <ToolRow name="crm_delete_task" description="Remove tarefa permanentemente" params="taskId" />
                    <ToolRow name="crm_complete_task" description="Marca tarefa como concluída" params="taskId" />
                    <ToolRow name="crm_snooze_task" description="Adia tarefa até data futura" params="taskId, snoozedUntil" />
                    <ToolRow name="crm_list_my_tasks" description="Fila de tarefas do agente, das mais urgentes" params="limit?" />
                    <ToolRow name="crm_bulk_complete_tasks" description="Conclui várias tarefas de uma vez" params="taskIds" />
                    <ToolRow name="crm_assign_task" description="Atribui a tarefa a um membro (sem assignedTo, remove o responsável)" params="taskId, assignedTo?" />
                    <ToolRow name="crm_list_overdue_tasks" description="Tarefas abertas com prazo vencido, paginadas" params="limit?, cursor?" />
                    <ToolRow name="crm_add_task_comment" description="Adiciona comentário a tarefa" params="taskId, content" />
                    <ToolRow name="crm_list_task_comments" description="Lista comentários de uma tarefa" params="taskId" />
                    <ToolRow name="crm_search_tasks" description="Busca tarefas por texto" params="query, limit?" />
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Calendar */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Calendário
                  <Badge variant="brand">8 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="calendar_list_events" description="Lista eventos em período" params="startDate, endDate, assignedTo?" />
                    <ToolRow name="calendar_get_event" description="Retorna detalhes do evento" params="eventId" />
                    <ToolRow name="calendar_create_event" description="Cria novo evento no calendário" params="title, eventType, startTime, endTime" />
                    <ToolRow name="calendar_update_event" description="Atualiza campos do evento" params="eventId, title?, startTime?" />
                    <ToolRow name="calendar_delete_event" description="Remove evento permanentemente" params="eventId" />
                    <ToolRow name="calendar_reschedule_event" description="Reagenda evento para novo horário" params="eventId, newStartTime" />
                    <ToolRow name="calendar_complete_event" description="Marca o evento como concluído (evento recorrente gera o próximo)" params="eventId" />
                    <ToolRow name="calendar_cancel_event" description="Marca o evento como cancelado" params="eventId" />
                  </tbody>
                </table>
              </div>
              <p className="px-4 py-3 text-xs text-text-secondary border-t border-border">
                Agenda (<code className="text-brand-400">/api/v1/scheduling/*</code> e ferramentas <code className="text-brand-400">crm_*</code> da agenda):
                o <code className="text-brand-400">conversationId</code> do agendamento é omitido quando o membro da chave vê o agendamento mas não a
                conversa (carteira por responsável ou sem acesso à Caixa de Entrada). Trate o campo como opcional.
              </p>
            </Card>

            {/* Scheduling */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Agenda
                  <Badge variant="brand">17 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_list_scheduling_services" description="Serviços ativos que podem ser marcados" params="—" />
                    <ToolRow name="crm_list_scheduling_resources" description="Pessoas, salas e equipamentos ativos" params="—" />
                    <ToolRow name="crm_find_slots" description="Horários livres de um serviço (janela de até 7 dias); a única fonte válida de horários" params="serviceId, from, to?, period?, resourceIds?" />
                    <ToolRow name="crm_list_agenda" description="Agendamentos de um dia ou período, com cursor estável. Pedido sem resposta vencido vem com expired: true" params="from, to?, status?, limit?, cursor?" />
                    <ToolRow name="crm_get_appointment" description="Um agendamento com conflitos, histórico, entrega do aviso e dos lembretes (delivery: sent, failed ou pending) e, em grupo, party" params="appointmentId" />
                    <ToolRow name="crm_list_scheduling_pending" description="Pedidos a aprovar, conflitos, sem desfecho e sugestões (vencidos vêm com expired: true)" params="—" />
                    <ToolRow name="crm_preview_appointment" description="Simula a marcação (ou remarcação) sem gravar nada. Aceita fromAppointmentId para marcar de novo" params="serviceId, startsAtLocal, fromAppointmentId?" />
                    <ToolRow name="crm_book_appointment" description="Marca o horário. Exige idempotencyKey; em 409 vêm violations e alternatives" params="serviceId, startsAtLocal, idempotencyKey" />
                    <ToolRow name="crm_reschedule_appointment" description="Muda o horário de forma atômica" params="appointmentId, startsAtLocal" />
                    <ToolRow name="crm_cancel_appointment" description="Cancela o agendamento" params="appointmentId, reason?" />
                    <ToolRow name="crm_set_appointment_status" description="Aprova, recusa, confirma, chegou, atendido ou faltou" params="appointmentId, action, reason?" />
                    <ToolRow name="crm_undo_appointment_status" description="Desfaz a última mudança de status" params="appointmentId" />
                    <ToolRow name="crm_change_appointment_resources" description="Troca sala, profissional ou equipamento" params="appointmentId, resourceIds" />
                    <ToolRow name="crm_close_resource" description="Fecha um recurso/dia (ou horário especial, bloqueio) com prévia" params="resourceId, fromLocalDate, toLocalDate?, mode?" />
                    <ToolRow name="crm_reopen_resource" description="Reabre com prévia" params="resourceId, fromLocalDate, toLocalDate?, mode?" />
                    <ToolRow name="crm_get_closure_run" description="Andamento de um fechamento em lotes" params="runId" />
                    <ToolRow name="crm_resolve_conflict" description="Resolve um conflito aberto (recurso, remarcar, cancelar, manual)" params="conflictId, action, resourceIds?" />
                  </tbody>
                </table>
              </div>
              <p className="px-4 py-3 text-xs text-text-secondary border-t border-border">
                Só <code className="text-brand-400">delivery: &quot;sent&quot;</code> permite dizer ao cliente que ele foi avisado.
                Em grupo, remarcar ou cancelar um membro não mexe nos outros. Chave agente marca, remarca e cancela sob a mesma
                política da IA da agenda da conta (Agenda &gt; Configurações &gt; IA), sempre dentro da conversa do cliente; fechar
                recurso, forçar regra, resolver conflito, mudar status e marcar em grupo ficam com uma pessoa.
              </p>
            </Card>

            {/* Notifications */}
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                <h3 className="font-semibold text-text-primary flex items-center gap-2">
                  Notificações
                  <Badge variant="brand">2 tools</Badge>
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-40">Tool</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-48">Parâmetros chave</th>
                    </tr>
                  </thead>
                  <tbody>
                    <ToolRow name="crm_get_notification_preferences" description="Retorna as preferências de notificação por email do agente atual" params="—" />
                    <ToolRow name="crm_update_notification_preferences" description="Atualiza preferências de notificação por email (ex.: desativar resumo diário)" params="invite?, taskAssigned?, newMessage?, ..." />
                  </tbody>
                </table>
              </div>
            </Card>
          </section>

          {/* Hermes Agent Integration */}
          <section id="hermes" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Bot className="text-brand-400" size={24} />
              Hermes Agent
            </h2>
            <p className="text-text-secondary">
              O HNBCRM é compatível nativamente com o{" "}
              <a href="https://github.com/NousResearch/hermes-agent" target="_blank" rel="noopener noreferrer" className="text-brand-400 hover:underline">
                Hermes Agent
              </a>
              {" "}&mdash; o agente open-source da Nous Research com memória persistente, skills
              que evoluem com o uso e suporte a MCP nativo. Roda no WhatsApp, Telegram, Slack,
              Discord, e-mail e CLI. Conecte seu CRM em minutos.
            </p>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Setup Rápido</h3>
              <div className="space-y-4">
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">1.</span> Instale o servidor MCP via npm:
                  </p>
                  <CodeBlock language="bash">{`npm install -g hnbcrm-mcp`}</CodeBlock>
                </div>
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">2.</span> Adicione ao{" "}
                    <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">~/.hermes/config.yaml</code>
                    {" "}(a chave pode ficar no <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">~/.hermes/.env</code>):
                  </p>
                  <CodeBlock language="yaml">{`mcp_servers:
  hnbcrm:
    command: npx
    args: ["-y", "hnbcrm-mcp"]
    env:
      HNBCRM_API_URL: "${API_BASE}"
      HNBCRM_API_KEY: "sua_chave_aqui"`}</CodeBlock>
                </div>
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">3.</span> Copie o Agent Skill (opcional — o skill segue o padrão agentskills.io, o mesmo do Hermes):
                  </p>
                  <CodeBlock language="bash">{`cp -r .claude/skills/hnbcrm/ ~/.hermes/skills/hnbcrm/`}</CodeBlock>
                </div>
              </div>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">O que o Hermes pode fazer com HNBCRM</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  "Gerenciar leads no pipeline automaticamente",
                  "Responder conversas e solicitar handoffs para humanos",
                  "Criar tarefas e agendar eventos no calendário",
                  "Exportar/importar dados via API (com permissão settings: manage)",
                  "Aprender seus fluxos e criar skills próprias a partir do uso do CRM",
                  "Operar 24/7 com cron jobs e memória entre sessões",
                ].map((capability) => (
                  <div key={capability} className="flex items-start gap-2 text-sm text-text-secondary">
                    <Check className="text-brand-500 flex-shrink-0 mt-0.5" size={16} />
                    <span>{capability}</span>
                  </div>
                ))}
              </div>
            </Card>
          </section>

          {/* OpenClaw Integration */}
          <section id="openclaw" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Bot className="text-brand-400" size={24} />
              OpenClaw
            </h2>
            <p className="text-text-secondary">
              O HNBCRM é compatível nativamente com{" "}
              <a href="https://github.com/openclaw/openclaw" target="_blank" rel="noopener noreferrer" className="text-brand-400 hover:underline">
                OpenClaw
              </a>
              {" "}&mdash; o agente de IA open-source com 100k+ estrelas no GitHub.
              Conecte seu CRM ao OpenClaw via MCP em minutos.
            </p>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Setup Rápido</h3>
              <div className="space-y-4">
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">1.</span> Instale o servidor MCP via npm:
                  </p>
                  <CodeBlock language="bash">{`npm install -g hnbcrm-mcp`}</CodeBlock>
                </div>
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">2.</span> Configure no OpenClaw (MCP bridge):
                  </p>
                  <CodeBlock language="json">{`{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_URL": "${API_BASE}",
        "HNBCRM_API_KEY": "sua_chave_aqui"
      }
    }
  }
}`}</CodeBlock>
                </div>
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">3.</span> Copie o Agent Skill (opcional, melhora o contexto do agente):
                  </p>
                  <CodeBlock language="bash">{`cp -r .claude/skills/hnbcrm/ ~/.openclaw/workspace/skills/hnbcrm/`}</CodeBlock>
                </div>
              </div>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">O que o OpenClaw pode fazer com HNBCRM</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  "Gerenciar leads no pipeline automaticamente",
                  "Enriquecer contatos com dados de pesquisa web",
                  "Responder conversas e enviar mensagens",
                  "Solicitar handoffs para vendedores humanos",
                  "Criar tarefas e agendar eventos no calendário",
                  "Gerar relatórios de analytics do pipeline",
                ].map((capability) => (
                  <div key={capability} className="flex items-start gap-2 text-sm text-text-secondary">
                    <Check className="text-brand-500 flex-shrink-0 mt-0.5" size={16} />
                    <span>{capability}</span>
                  </div>
                ))}
              </div>
            </Card>
          </section>

          {/* Agent Skills */}
          <section id="agent-skills" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <BookOpen className="text-brand-400" size={24} />
              Agent Skills
            </h2>
            <p className="text-text-secondary">
              Skill portavel open-standard que ensina qualquer agente de IA a operar como membro
              da equipe no CRM — gerenciar leads, enriquecer contatos, responder conversas e
              executar handoffs para humanos.
            </p>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Conteúdo do Skill</h3>
              <p className="text-sm text-text-secondary">
                O skill vive em <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">.claude/skills/hnbcrm/</code> e
                segue o padrão <span className="text-brand-400">AgentSkills.io</span>. Pode ser copiado para qualquer plataforma.
              </p>
              <div className="space-y-2">
                {[
                  { file: "SKILL.md", desc: "Skill principal — papel do agente, bootstrap, workflows, boas práticas" },
                  { file: "references/WORKFLOWS.md", desc: "Playbooks passo a passo: intake, qualificação, enrichment, handoffs" },
                  { file: "references/API_REFERENCE.md", desc: "Mapeamento completo MCP tools <> REST endpoints" },
                  { file: "references/DATA_MODEL.md", desc: "Tabelas, campos e valores de enum" },
                  { file: "references/SETUP.md", desc: "Configuração por plataforma (Claude, Cursor, VS Code, Gemini, Hermes, OpenClaw)" },
                ].map((item) => (
                  <div key={item.file} className="flex items-start gap-3 p-3 rounded-lg bg-surface-overlay border border-border">
                    <code className="text-xs font-mono text-brand-400 whitespace-nowrap mt-0.5">{item.file}</code>
                    <span className="text-sm text-text-secondary">{item.desc}</span>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Quick Setup</h3>
              <div className="space-y-4">
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">1.</span> Configure o servidor MCP (necessário para as tools):
                  </p>
                  <CodeBlock language="bash">{`# Defina as variaveis de ambiente
export HNBCRM_API_URL="${API_BASE}"
export HNBCRM_API_KEY="sua_chave_aqui"

# Teste a conexão
npx hnbcrm-mcp`}</CodeBlock>
                </div>
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">2.</span> Copie o skill para seu agente:
                  </p>
                  <CodeBlock language="bash">{`# Claude Code (já detecta automaticamente)
# Para outras plataformas:
cp -r .claude/skills/hnbcrm/ ~/.sua-plataforma/skills/hnbcrm/`}</CodeBlock>
                </div>
                <div>
                  <p className="text-sm text-text-secondary mb-2">
                    <span className="text-brand-400 font-semibold">3.</span> O agente le o SKILL.md e inicia o bootstrap:
                  </p>
                  <CodeBlock language="text">{`1. crm_list_team → descobre sua identidade e equipe
2. crm_list_boards → aprende as etapas do pipeline
3. crm_list_handoffs → verifica trabalho pendente
4. crm_list_leads → revisa leads atribuidos`}</CodeBlock>
                </div>
              </div>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Plataformas Compatíveis</h3>
              <div className="flex flex-wrap gap-2">
                {[
                  "Claude Code",
                  "Claude Desktop",
                  "Cursor",
                  "VS Code",
                  "Gemini CLI",
                  "Hermes Agent",
                  "OpenClaw",
                  "REST API (qualquer agente)",
                ].map((platform) => (
                  <span
                    key={platform}
                    className="px-3 py-1.5 rounded-full text-xs font-medium bg-surface-overlay border border-border text-text-secondary"
                  >
                    {platform}
                  </span>
                ))}
              </div>
              <p className="text-sm text-text-muted">
                O skill funciona com qualquer plataforma que suporte MCP ou REST API. Veja{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">references/SETUP.md</code>{" "}
                para instruções detalhadas.
              </p>
            </Card>
          </section>

          {/* REST API */}
          <section id="rest-api" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Globe className="text-brand-400" size={24} />
              API REST
            </h2>
            <p className="text-text-secondary">
              Base URL: <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">{API_BASE}/api/v1</code>
            </p>
            <p className="text-xs text-text-muted">
              A URL base é a do backend que este app usa (a mostrada acima é a da produção).
              Integrações antigas que apontavam para outra URL precisam ser atualizadas.
            </p>
            <p className="text-xs text-text-muted">
              Central (v0.63, módulos opcionais por organização): os documentos crus devolvidos
              pelos GETs de conversas podem trazer <code>unitId</code>, <code>departmentId</code>,{" "}
              <code>assignedTo</code>, <code>contactKind</code>, <code>firstInboundAt</code>,{" "}
              <code>firstResponseAt</code> e <code>firstResponderType</code>; os de leads, <code>unitId</code>,{" "}
              <code>contactKind</code> e <code>attribution</code>. Ainda não existem rotas REST para
              unidades, setores ou transferência; isso é feito apenas pelo app.
            </p>
            <p className="text-sm text-text-secondary">
              Todos os endpoints requerem o header{" "}
              <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">X-API-Key</code>.
              Respostas em JSON. {ALL_ENDPOINTS.length} endpoints documentados no playground (113 no total — referência completa em /llms-full.txt).
            </p>

            {API_CATEGORIES.map((category) => {
              const endpoints = getEndpointsByCategory(category);
              // Apply search filter
              const filtered = searchQuery
                ? endpoints.filter((ep) =>
                    ep.path.toLowerCase().includes(searchQuery.toLowerCase()) ||
                    ep.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                    ep.description.toLowerCase().includes(searchQuery.toLowerCase())
                  )
                : endpoints;
              if (filtered.length === 0) return null;

              return (
                <Card key={category} className="p-0 overflow-hidden">
                  <div className="px-4 py-3 bg-surface-overlay border-b border-border">
                    <h3 className="font-semibold text-text-primary flex items-center gap-2">
                      {category}
                      <Badge variant="brand">{filtered.length}</Badge>
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="py-2 px-3 text-xs font-semibold text-text-muted w-16">Metodo</th>
                          <th className="py-2 px-3 text-xs font-semibold text-text-muted w-56">Path</th>
                          <th className="py-2 px-3 text-xs font-semibold text-text-muted">Descrição</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.map((ep) => (
                          <tr
                            key={ep.id}
                            className="border-b border-border last:border-b-0 cursor-pointer transition-colors"
                            onClick={() => navigate(`/developers/playground?endpoint=${ep.id}`)}
                          >
                            <td className="py-2.5 px-3">
                              <span className={cn(
                                "font-mono text-xs font-semibold",
                                ep.method === "GET" ? "text-semantic-success" : "text-semantic-info"
                              )}>
                                {ep.method}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-xs text-brand-400">{ep.path}</td>
                            <td className="py-2.5 px-3 text-sm text-text-secondary">{ep.description}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              );
            })}
          </section>

          {/* Webhooks */}
          <section id="webhooks" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Webhook className="text-brand-400" size={24} />
              Webhooks
            </h2>
            <p className="text-text-secondary">
              Receba notificações em tempo real quando eventos acontecem no CRM.
              Configure webhooks em{" "}
              <span className="text-brand-400 font-medium">
                Configurações &gt; Webhooks
              </span>.
            </p>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                Eventos disponíveis ({WEBHOOK_EVENTS.length})
              </h3>
              <p className="text-sm text-text-secondary">
                Lista gerada do catálogo único de eventos (a mesma da tela de webhooks e de{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">GET /api/v1/events/types</code>).
                Assine com o nome exato ou com{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">*</code>; um nome fora da
                lista é recusado com sugestão. Grafias herdadas mantidas de propósito:{" "}
                <code className="font-mono text-xs">task.cancelled</code>,{" "}
                <code className="font-mono text-xs">appointment.cancelled</code> (dois &quot;l&quot;) e{" "}
                <code className="font-mono text-xs">campaign.canceled</code>,{" "}
                <code className="font-mono text-xs">handoff.canceled</code> (um).
              </p>
              <div className="space-y-4">
                {WEBHOOK_EVENT_AREA_ORDER.map((area) => {
                  const events = WEBHOOK_EVENTS.filter((e) => e.area === area);
                  if (events.length === 0) return null;
                  return (
                    <div key={area} className="space-y-1.5">
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                        {WEBHOOK_EVENT_AREAS[area].label}
                      </h4>
                      <div className="divide-y divide-border rounded border border-border">
                        {events.map((event) => {
                          const def = event as WebhookEventDef;
                          return (
                            <div key={def.name} className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-start sm:gap-3">
                              <code className="shrink-0 text-xs font-mono text-brand-400 sm:w-64">{def.name}</code>
                              <span className="text-xs text-text-secondary">
                                {def.description}
                                {def.piiFields.length > 0 && (
                                  <span className="text-semantic-warning"> · telefone completo ({def.piiFields.join(", ")})</span>
                                )}
                                {def.feed === false && <span className="text-text-muted"> · só webhook</span>}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="text-sm text-text-secondary">
                &quot;Mascarar dados pessoais (telefone, e-mail, textos)&quot; (<code className="font-mono text-xs">redactPii</code>):
                ligada nos webhooks novos; os antigos seguem com o payload completo até alguém ligar. Ligada, saem do
                corpo o texto de mensagens, notas e comentários, nomes de quem escreveu, e-mails e motivos digitados;
                telefones vão só com os 4 últimos dígitos; edições trazem só os nomes dos campos (<code className="font-mono text-xs">changedFields</code>);
                eventos de lead vêm sem o título. Busque o detalhe pela API com o id do payload. A máscara é aplicada
                antes de montar e assinar o corpo; &quot;Reenviar&quot; manda o mesmo corpo guardado.
              </p>
              <p className="text-sm text-text-secondary">
                <strong>Alto volume, só pelo nome:</strong> <code className="font-mono text-xs">message.status_updated</code>{" "}
                (um por recibo de entrega) só chega ao webhook que o lista pelo nome; &quot;todos os eventos&quot; (<code className="font-mono text-xs">*</code>)
                não o inclui. Recibos em lote (watermark) chegam como UM evento
                com <code className="font-mono text-xs">messageIds</code> (até 200). O nome{" "}
                <code className="font-mono text-xs">webhook.test</code> é reservado ao botão &quot;Enviar teste&quot; e não
                pode ser assinado. <code className="font-mono text-xs">contact.updated</code> agora também dispara na
                edição de campos: traz <code className="font-mono text-xs">changedFields</code> e mantém{" "}
                <code className="font-mono text-xs">changes</code>/<code className="font-mono text-xs">previous</code> (vazios
                na edição de campos).
              </p>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Formato da entrega</h3>
              <p className="text-sm text-text-secondary">
                Cada aviso é um <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">POST</code> com
                corpo JSON <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">{`{ id, event, timestamp, data }`}</code>.
                O <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">id</code> identifica o
                evento e é o mesmo em todas as tentativas e reenvios: guarde os ids já processados e ignore repetidos.
                O <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">timestamp</code> do
                corpo é a hora do evento (igual em todas as tentativas); a hora de cada tentativa vem em{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">X-HNBCRM-Timestamp</code>.
                Não há garantia de ordem entre eventos. Só endereços <strong>https://</strong> públicos são aceitos.
                Redirecionamento não é seguido (o corpo assinado nunca vai a outro endereço): 302 e 303 contam como
                entregue, os demais 3xx como falha, e nenhum é tentado de novo. Cada tentativa espera até 30 s pela
                resposta, e qualquer status 2xx conta como entregue.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-56">Cabeçalho</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Conteúdo</th>
                    </tr>
                  </thead>
                  <tbody className="text-sm text-text-secondary">
                    {[
                      ["X-HNBCRM-Event", "Nome do evento (ex.: lead.created)"],
                      ["X-HNBCRM-Event-Id", "Id do evento (igual ao campo id do corpo); use para deduplicar"],
                      ["X-HNBCRM-Delivery-Id", "Id desta entrega (o mesmo em todas as tentativas dela)"],
                      ["X-HNBCRM-Timestamp", "Segundos Unix desta tentativa"],
                      [
                        "X-HNBCRM-Signature",
                        "v1= + HMAC-SHA256 hex de `${timestamp}.${corpo cru}`. Nas 24 h seguintes a um novo segredo vêm duas, separadas por vírgula (v1=novo,v1=anterior): aceite se qualquer uma casar",
                      ],
                      [
                        "X-Webhook-Signature",
                        "Legado: sha256= + HMAC-SHA256 hex do corpo cru, sem carimbo de tempo. Continua sendo enviado; prefira o v1, que protege contra repetição",
                      ],
                      ["X-Webhook-Event", "Legado: nome do evento"],
                    ].map(([name, desc]) => (
                      <tr key={name} className="border-b border-border-subtle last:border-0">
                        <td className="py-2 px-3 font-mono text-xs text-brand-400 align-top">{name}</td>
                        <td className="py-2 px-3">{desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                Verificação de assinatura (v1, HMAC-SHA256)
              </h3>
              <p className="text-sm text-text-secondary">
                O segredo (<code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">whsec_…</code>)
                aparece ao criar o webhook e depois em Configurações &gt; Webhooks &gt; Ver segredo. Para verificar:
                (1) use o corpo <strong>cru</strong>, exatamente os bytes recebidos, antes de qualquer JSON.parse;
                (2) recuse se o carimbo de tempo estiver a mais de 5 minutos do seu relógio; (3) calcule o HMAC de{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">{"`${timestamp}.${corpo}`"}</code>{" "}
                e compare em tempo constante com cada assinatura v1 do cabeçalho; (4) ignore um{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">X-HNBCRM-Event-Id</code>{" "}
                já processado.
              </p>
              <CodeBlock language="javascript">{`// Node.js + Express: precisa do corpo CRU (express.raw), não do JSON já interpretado.
const crypto = require("crypto");
const express = require("express");

const SECRET = process.env.HNBCRM_WEBHOOK_SECRET; // whsec_...
const TOLERANCE_SECONDS = 5 * 60;
const seen = new Set(); // em produção: banco/Redis com expiração

function verify(rawBody, headers) {
  const timestamp = headers["x-hnbcrm-timestamp"];
  const header = headers["x-hnbcrm-signature"] || "";
  if (!/^\\d+$/.test(timestamp || "")) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(
    crypto.createHmac("sha256", SECRET).update(timestamp + "." + rawBody).digest("hex"),
    "hex"
  );
  return header.split(",").some((part) => {
    const [version, hex] = part.trim().split("=");
    if (version !== "v1" || !/^[0-9a-f]{64}$/.test(hex || "")) return false;
    return crypto.timingSafeEqual(Buffer.from(hex, "hex"), expected); // mesmo tamanho (32 bytes)
  });
}

const app = express();
app.post("/hnbcrm", express.raw({ type: "application/json" }), (req, res) => {
  const raw = req.body.toString("utf8");
  if (!verify(raw, req.headers)) return res.status(401).end();
  const eventId = req.headers["x-hnbcrm-event-id"];
  if (seen.has(eventId)) return res.status(200).end(); // repetido: já tratado
  seen.add(eventId);
  const event = JSON.parse(raw);
  // ... trate event.event / event.data ...
  res.status(200).end();
});`}</CodeBlock>
              <CodeBlock language="python">{`# Python + Flask
import hashlib, hmac, os, re, time
from flask import Flask, request, abort

SECRET = os.environ["HNBCRM_WEBHOOK_SECRET"].encode()  # whsec_...
TOLERANCE_SECONDS = 5 * 60
seen = set()  # em produção: banco/Redis com expiração

def verify(raw_body: bytes, headers) -> bool:
    # Cabeçalho malformado = 401, nunca 500: tudo dentro do try.
    try:
        timestamp = headers.get("X-HNBCRM-Timestamp", "")
        if not re.fullmatch(r"\\d+", timestamp):  # só dígitos ASCII
            return False
        if abs(time.time() - int(timestamp)) > TOLERANCE_SECONDS:
            return False
        expected = hmac.new(SECRET, timestamp.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
        for part in headers.get("X-HNBCRM-Signature", "").split(","):
            version, _, value = part.strip().partition("=")
            if version == "v1" and hmac.compare_digest(value.encode(), expected.encode()):
                return True
    except (TypeError, ValueError, UnicodeError):
        return False
    return False

app = Flask(__name__)

@app.post("/hnbcrm")
def hnbcrm_webhook():
    raw = request.get_data()  # corpo cru, antes de request.json
    if not verify(raw, request.headers):
        abort(401)
    event_id = request.headers.get("X-HNBCRM-Event-Id")
    if event_id in seen:
        return "", 200
    seen.add(event_id)
    event = request.get_json()
    # ... trate event["event"] / event["data"] ...
    return "", 200`}</CodeBlock>
              <p className="text-sm text-text-secondary">
                <strong>Legado:</strong> quem já verifica{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">X-Webhook-Signature</code>{" "}
                continua funcionando sem mudar nada. O valor é{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">sha256=</code> seguido do
                HMAC-SHA256 hex do corpo cru: retire o prefixo antes de comparar (comparar com o prefixo faz o{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">timingSafeEqual</code>{" "}
                lançar erro). Ele não tem carimbo de tempo, então não protege contra repetição: migre para o v1.
              </p>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Tentativas, histórico e desativação</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted w-32">Tentativa</th>
                      <th className="py-2 px-3 text-xs font-semibold text-text-muted">Quando</th>
                    </tr>
                  </thead>
                  <tbody className="text-sm text-text-secondary">
                    {[
                      ["1ª", "Na hora"],
                      ["2ª", "30 s depois da falha"],
                      ["3ª", "5 min depois"],
                      ["4ª", "30 min depois"],
                      ["5ª", "2 h depois"],
                      ["6ª (última)", "6 h depois"],
                    ].map(([n, when]) => (
                      <tr key={n} className="border-b border-border-subtle last:border-0">
                        <td className="py-2 px-3 tabular-nums">{n}</td>
                        <td className="py-2 px-3">{when}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-sm text-text-secondary">
                Erro de conexão e resposta 4xx/5xx são tentados de novo. Falta de resposta em 30 s, redirecionamento
                e endereço recusado (http ou rede interna) encerram a entrega sem nova tentativa, para o receptor não
                processar o mesmo evento duas vezes. Responder <strong>410</strong> (Gone) também encerra na hora.
                Cada webhook tem a própria fila (um receptor lento não atrasa os outros) e recebe no máximo 10 envios
                em paralelo. O histórico de entregas (status HTTP, duração, tentativa e erro curto, nunca o conteúdo)
                fica 7 dias em Configurações &gt; Webhooks &gt; Entregas, com botão para reenviar e para enviar um
                evento de teste (<code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">webhook.test</code>,
                com dados fictícios). Depois de 10 falhas seguidas ao longo de mais de 24 h o webhook é desativado
                sozinho, os administradores recebem um aviso e a tela mostra o motivo; reative quando o receptor voltar.
              </p>
            </Card>

            <Card id="puxar-eventos" className="p-6 space-y-4 scroll-mt-24">
              <h3 className="font-semibold text-text-primary">Puxar eventos (sem URL pública)</h3>
              <p className="text-sm text-text-secondary">
                Para scripts e agentes de IA que não recebem webhook: os mesmos eventos, lidos com um cursor em{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">GET /api/v1/events</code>{" "}
                (no MCP, <code className="font-mono text-xs">crm_poll_events</code>). Vem <strong>desligado</strong>: um
                administrador liga em Configurações &gt; Feed de eventos. Desligado, a rota responde 409{" "}
                <code className="font-mono text-xs">event_feed_disabled</code>. Os eventos ficam {EVENT_FEED_RETENTION_DAYS}{" "}
                dias e aparecem uns 5 s depois de acontecer. O que fica guardado: nome, hora e o{" "}
                <code className="font-mono text-xs">data</code> com a máscara de dados pessoais acima sempre aplicada
                (ids, situações, nomes de campos, telefone com 4 dígitos; nunca textos, nomes de quem escreveu nem
                e-mails). Busque o detalhe pela API com o id. Desligar para de guardar na hora (o já guardado sai em
                até 7 dias); religar volta a guardar dali em diante, sem o período desligado.{" "}
                <code className="font-mono text-xs">GET /api/v1/me</code> diz se está ligado
                (<code className="font-mono text-xs">eventFeed.enabled</code>).
              </p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-text-secondary">
                <li>
                  Comece com <code className="font-mono text-xs">after=now</code>, guarde o{" "}
                  <code className="font-mono text-xs">nextCursor</code> e mande em{" "}
                  <code className="font-mono text-xs">after</code> na próxima chamada (sempre, mesmo sem eventos).
                </li>
                <li>
                  <code className="font-mono text-xs">hasMore: true</code> = chame de novo na hora; senão, consulte a cada 15 a
                  30 segundos. O cursor não pula nem repete evento.
                </li>
                <li>
                  O <code className="font-mono text-xs">id</code> do evento é o mesmo do cabeçalho{" "}
                  <code className="font-mono text-xs">X-HNBCRM-Event-Id</code> do webhook: dá para deduplicar entre os dois.
                </li>
                <li>
                  A chave só recebe as áreas que a permissão dela lê (leads, conversas, tarefas e agenda exigem &quot;ver
                  todos&quot;). Chave de membro restrito à própria carteira recebe 403: use{" "}
                  <code className="font-mono text-xs">updatedSince</code> nas listas.
                </li>
                <li>
                  <code className="font-mono text-xs">message.status_updated</code> e{" "}
                  <code className="font-mono text-xs">group.message.received</code> são só webhook (volume alto).
                </li>
              </ul>
              <CodeBlock language="bash">{`curl -H "X-API-Key: $HNBCRM_API_KEY" \\
  "$HNBCRM_API_URL/api/v1/events?after=now&types=lead.created,message.received&limit=100"

# { "events": [{ "id": "evt_...", "type": "lead.created", "createdAt": 1765..., "data": { ... } }],
#   "nextCursor": "eyJj...", "hasMore": false }`}</CodeBlock>
              <h4 className="text-sm font-semibold text-text-primary">Sincronização incremental</h4>
              <p className="text-sm text-text-secondary">
                <code className="font-mono text-xs">GET /leads</code>, <code className="font-mono text-xs">/contacts</code>,{" "}
                <code className="font-mono text-xs">/conversations</code> e <code className="font-mono text-xs">/tasks</code>{" "}
                aceitam <code className="font-mono text-xs">updatedSince</code> (ms ou ISO; data sozinha = 00:00 no fuso da
                organização): só o que mudou desde o instante, do mais antigo ao mais novo, sem os outros filtros. Siga o{" "}
                <code className="font-mono text-xs">nextCursor</code> enquanto houver{" "}
                <code className="font-mono text-xs">hasMore</code>; depois, use o{" "}
                <code className="font-mono text-xs">syncedUntil</code> da resposta como o próximo{" "}
                <code className="font-mono text-xs">updatedSince</code>. A entrega é ao menos uma vez: deduplique por{" "}
                <code className="font-mono text-xs">_id</code>. <code className="font-mono text-xs">GET /handoffs</code>{" "}
                aceita <code className="font-mono text-xs">conversationId</code>, <code className="font-mono text-xs">leadId</code> e{" "}
                <code className="font-mono text-xs">since</code> (mesmo <code className="font-mono text-xs">syncedUntil</code>; id
                malformado = 400).
              </p>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                conversation.transferred (Central, v0.63)
              </h3>
              <p className="text-sm text-text-secondary">
                Disparado quando uma conversa é transferida para outro setor e/ou pessoa
                (módulo Central, opcional por organização). O campo{" "}
                <code className="text-brand-400 bg-surface-overlay px-1.5 py-0.5 rounded text-xs">data</code>{" "}
                traz:
              </p>
              <CodeBlock language="json">{`{
  "event": "conversation.transferred",
  "data": {
    "conversationId": "k57...",
    "leadId": "jd7x...",          // omitido se a conversa não tem lead
    "transferId": "m9c...",
    "fromDepartmentId": "h3a...", // ou null
    "toDepartmentId": "h4b...",   // ou null
    "fromMemberId": "t1x...",     // ou null
    "toMemberId": "t2y...",       // ou null
    "byMemberId": "t3z...",
    "note": "Cliente quer reserva em grupo" // ou null
  }
}`}</CodeBlock>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">Exemplo de payload</h3>
              <CodeBlock language="json">{`{
  "event": "lead.created",
  "timestamp": "2026-02-15T12:00:00.000Z",
  "data": {
    "id": "jd7x...",
    "title": "Novo lead via formulário",
    "boardId": "kn8y...",
    "stageId": "m2a4...",
    "contactId": "p5b7...",
    "assignedTo": null,
    "customFields": {},
    "createdAt": 1739620800000
  }
}`}</CodeBlock>
            </Card>
          </section>

          {/* Code Examples */}
          <section id="examples" className="space-y-6 scroll-mt-24">
            <h2 className="text-2xl font-bold flex items-center gap-3">
              <Code2 className="text-brand-400" size={24} />
              Exemplos de Código
            </h2>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                Criar lead a partir de formulário web
              </h3>
              <p className="text-sm text-text-secondary">
                Envie dados de um formulário de contato direto para o CRM:
              </p>
              <ul className="text-sm text-text-secondary list-disc pl-5 space-y-1">
                <li>
                  O telefone é normalizado para E.164 sem “+” (ex.: <code>+55 (11) 98765-4321</code> →{" "}
                  <code>5511987654321</code>). Sem código do país, vale o país padrão da
                  organização (Brasil se não configurado); com <code>+</code> ou <code>00</code> vale o
                  país digitado. O contato com o mesmo número ou e-mail é
                  reaproveitado — a resposta da pessoa no WhatsApp cai no mesmo contato.
                </li>
                <li>
                  <code>sourceId</code> precisa ser da sua organização (senão 400). Regras de
                  roteamento por tag enviam o lead ao pipeline/estágio configurado.
                </li>
                <li>
                  Com as boas-vindas do WhatsApp ligadas na organização, um lead com telefone e
                  uma tag de consentimento recebe UMA mensagem automática (nunca para opt-out;
                  falha de entrega vira repasse humano). A resposta traz{" "}
                  <code>welcomeQueued</code>.
                </li>
                <li>
                  <code>message</code> vira nota interna &quot;Formulário do site: …&quot; na
                  conversa do WhatsApp — nunca é enviada de volta ao cliente.
                </li>
                <li>
                  Origem do anúncio: envie <code>utm_source</code>, <code>utm_medium</code>,{" "}
                  <code>utm_campaign</code>, <code>utm_term</code>, <code>utm_content</code>,{" "}
                  <code>gclid</code>, <code>fbclid</code>, <code>fbc</code>,{" "}
                  <code>trackingCode</code>, <code>landingUrl</code> e <code>referrer</code> (textos
                  até 200 caracteres, URLs até 2048; também aceitos num objeto{" "}
                  <code>attribution</code> em camelCase). São gravados no lead como primeiro toque
                  — só preenchem o que está vazio — e o <code>utm_campaign</code> casa com o
                  investimento em mídia da Central. <code>fbclid</code>/<code>fbc</code> marcam a origem como
                  Meta (mesmo com <code>utm_source=instagram</code>); <code>landingUrl</code> e{" "}
                  <code>referrer</code> são guardados só como origem + caminho, sem query.
                </li>
              </ul>
              <CodeBlock language="javascript">{`async function createLeadFromForm(formData) {
  const response = await fetch(
    "${API_BASE}/api/v1/inbound/lead",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": process.env.HNBCRM_API_KEY,
      },
      body: JSON.stringify({
        title: \`Lead: \${formData.name}\`,
        contact: {
          firstName: formData.name,
          email: formData.email,
          phone: formData.phone, // "+55 (11) 98765-4321" é normalizado
        },
        tags: ["optin:whatsapp"], // consentimento → boas-vindas automáticas
        message: formData.message, // vira nota interna, nunca é enviada
      }),
    }
  );

  const data = await response.json();
  console.log("Lead criado:", data.leadId, "boas-vindas:", data.welcomeQueued);
  return data;
}`}</CodeBlock>
            </Card>

            <Card className="p-6 space-y-4">
              <h3 className="font-semibold text-text-primary">
                Integração com agente de IA
              </h3>
              <p className="text-sm text-text-secondary">
                Exemplo de um agente que monitora leads e solicita handoff quando
                necessário:
              </p>
              <CodeBlock language="javascript">{`async function aiAgentCheckLeads(apiKey, baseUrl) {
  // 1. Listar leads não atribuídos
  const res = await fetch(\`\${baseUrl}/api/v1/leads\`, {
    headers: { "X-API-Key": apiKey },
  });
  const { leads } = await res.json();

  for (const lead of leads) {
    if (!lead.assignedTo) {
      // 2. Verificar conversas do lead
      const convRes = await fetch(
        \`\${baseUrl}/api/v1/conversations?leadId=\${lead._id}\`,
        { headers: { "X-API-Key": apiKey } }
      );
      const { conversations } = await convRes.json();

      if (conversations.length > 0) {
        // 3. Solicitar handoff para humano
        await fetch(\`\${baseUrl}/api/v1/leads/handoff\`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": apiKey,
          },
          body: JSON.stringify({
            leadId: lead._id,
            reason: "Lead com conversas ativas sem atribuição",
          }),
        });
        console.log(\`Handoff solicitado para lead: \${lead.title}\`);
      }
    }
  }
}`}</CodeBlock>
            </Card>
          </section>

          {/* Bottom spacer */}
          <div className="h-16" />
        </main>
      </div>

      <Footer />
    </div>
    </>
  );
}
