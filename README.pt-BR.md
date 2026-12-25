<p align="center">
  <img src="public/pwa-512x512.png" alt="HNBCRM" width="120" />
</p>

<h1 align="center">HNBCRM</h1>

<p align="center">
  <strong>CRM de código aberto (MIT) com WhatsApp, funil e repasse, em que agentes de IA trabalham no mesmo time que as pessoas.</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="https://hnbcrm.com">hnbcrm.com</a> · <a href="https://hnbcrm.com/manifesto">Manifesto</a>
</p>

---

O HNBCRM (Humans & Bots CRM) é um CRM multi-organização, de código aberto, para times que misturam pessoas e agentes de IA, feito em torno do WhatsApp. Leads, conversas e repasses vivem no mesmo funil e na mesma caixa de entrada, em tempo real. O número conecta pela bridge própria (QR) ou pela API oficial da Meta. **Ainda não pela Evolution API.**

Um agente de IA (o atendente embutido ou um que você traz pela API REST ou pelo servidor MCP) entra pela mesma porta que um membro do time: nome, função, permissões próprias e trilha de auditoria. Atos que só uma pessoa pode confirmar, como retomar uma campanha ou liberar um número que pediu para não ser contatado, são recusados a chaves de agente.

**Para testar:** [hnbcrm.com](https://hnbcrm.com) (30 dias de teste; os planos estão em [hnbcrm.com/precos](https://hnbcrm.com/precos)), ou rode você mesmo a partir deste repositório.

**Para quem é:** quem constrói e implanta agentes de atendimento e vendas (agências, freelancers, implantadores) e os pequenos negócios que eles atendem.

## Capturas de tela

<p align="center">
  <img src="public/screenshots/funil-wide.png" alt="Funil de vendas (kanban) no HNBCRM, com leads fictícios" width="49%" />
  <img src="public/screenshots/atendimento-wide.png" alt="Caixa de entrada do HNBCRM: o atendente de IA respondendo a uma cliente, com dados fictícios" width="49%" />
</p>
<p align="center">
  <img src="public/screenshots/atendimento-narrow.png" alt="A mesma conversa no celular, com dados fictícios" width="240" />
</p>

## Rodar localmente

Precisa de Node.js 24 (`.nvmrc`) e npm.

```bash
git clone https://github.com/ericmil87/hnbcrm.git
cd hnbcrm
nvm use
npm ci
npm ci --prefix mcp-server
```

Checagem de tipos e testes de um arquivo não precisam de conta Convex: `npx tsc -p convex` e `npx vitest run <arquivo>`. Para rodar o app inteiro (`npm run dev`) você precisa de um deployment de desenvolvimento no Convex, com as chaves do Convex Auth configuradas para o login funcionar (veja o [README em inglês](README.md#quick-start-development)). Ainda não há um passo a passo testado dessa parte, **nem um guia de auto-hospedagem em VPS**.

## Para quem constrói agentes

- **MCP:** `npx hnbcrm-mcp` ([configuração](mcp-server/README.md)); `HNBCRM_API_URL` termina em `.convex.site`.
- **REST:** `/api/v1/*` com `X-API-Key`; referência completa legível por LLM em [hnbcrm.com/llms-full.txt](https://hnbcrm.com/llms-full.txt).
- **Skill de agente:** [`.claude/skills/hnbcrm/`](.claude/skills/hnbcrm/SKILL.md).

## Contribuir

Contribuições e perguntas são bem-vindas: abra uma issue e leia o [CONTRIBUTING.md](CONTRIBUTING.md). O histórico de mudanças ([CHANGELOG.md](CHANGELOG.md)) é em português.

## Licença

[MIT](LICENSE).
