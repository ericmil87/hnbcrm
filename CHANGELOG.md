# Changelog

All notable changes to HNBCRM (formerly ClawCRM) will be documented in this file.

## [Unreleased]

### MCP remoto (prévia)

- **Servidor MCP por HTTP:** o pacote `hnbcrm-mcp` ganha um segundo comando, `hnbcrm-mcp-http`, que oferece as mesmas ferramentas pela internet para agentes que não rodam um programa no computador. Cada pedido usa a chave de API de quem chama; chave ausente ou revogada é recusada. Ainda não está no ar: falta hospedar e, para os diretórios do Claude e do ChatGPT, entrar com login (OAuth) em vez de chave.

### Eventos: lista única, eventos novos, feed para puxar e sincronização

### Referência para agentes de IA no endereço do produto

- **hnbcrm.com/llms.txt, hnbcrm.com/llms-full.txt e hnbcrm.com/openapi.json** passam a responder com a referência da API e do MCP, que antes só existia no endereço técnico do backend. É ali que buscadores com IA e agentes procuram, e o robots.txt agora aponta para ela.

## [0.92.0] - 2026-12-16
