# Changelog

All notable changes to HNBCRM (formerly ClawCRM) will be documented in this file.

## [Unreleased]

### Login por OAuth para o MCP remoto (desligado por padrão)

- **Conectar um agente sem copiar chave:** o backend ganha o login por OAuth que os diretórios do Claude e do ChatGPT exigem para o MCP remoto. O aplicativo do agente se registra sozinho, a pessoa aprova no HNBCRM e o agente recebe uma chave de API comum, de agente, ligada a quem aprovou e só de leitura, a não ser que a pessoa escolha acesso completo. A chave aparece na lista de chaves com o nome do aplicativo, vale 90 dias e é renovada sozinha enquanto a conexão existir; revogar a chave encerra a conexão.
- **Só quem pode criar chaves de API conecta um agente**, com as mesmas regras de uma chave criada pela tela (plano, papel, permissões, auditoria). Códigos e tokens ficam guardados só como hash; o código vale 2 minutos e uma vez só, e usar o mesmo código de novo corta a chave que ele gerou.
- **Desligado até a configuração:** sem a variável `OAUTH_ISSUER` no Convex, todas as rotas novas respondem 404.
- **Tela de aprovação (`/oauth/consentir`):** mostra o nome do aplicativo e para onde a pessoa volta, avisa quando o retorno vai para um programa no próprio computador, deixa escolher a organização e o nível de acesso (só leitura vem marcado) e lembra onde revogar. Quem não está logado entra ali mesmo. A tela não pode ser aberta dentro de outro site.

### Eventos: lista única, eventos novos, feed para puxar e sincronização

### Referência para agentes de IA no endereço do produto

- **hnbcrm.com/llms.txt, hnbcrm.com/llms-full.txt e hnbcrm.com/openapi.json** passam a responder com a referência da API e do MCP, que antes só existia no endereço técnico do backend. É ali que buscadores com IA e agentes procuram, e o robots.txt agora aponta para ela.

## [0.92.0] - 2026-12-16
