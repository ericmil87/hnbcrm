# Changelog

All notable changes to HNBCRM (formerly ClawCRM) will be documented in this file.

## [Unreleased]


### Referência para agentes de IA no endereço do produto

- **hnbcrm.com/llms.txt, hnbcrm.com/llms-full.txt e hnbcrm.com/openapi.json** passam a responder com a referência da API e do MCP, que antes só existia no endereço técnico do backend. É ali que buscadores com IA e agentes procuram, e o robots.txt agora aponta para ela.

### Segurança: biblioteca de login atualizada

- **O que acontecia:** a versão da biblioteca de login tinha falhas públicas que permitiam tentar o código de redefinição de senha e a senha muitas vezes, contornando o limite de tentativas.
- **Agora:** a biblioteca foi atualizada para a versão corrigida. Cadastro, entrada, "Esqueci a senha" e troca de senha funcionam como antes; ninguém precisa fazer nada.

## [0.92.0] - 2026-12-16
