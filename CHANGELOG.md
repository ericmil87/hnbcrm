# Changelog

All notable changes to HNBCRM (formerly ClawCRM) will be documented in this file.

## [Unreleased]


### MCP pronto para os diretórios de conectores

- **Toda ferramenta do MCP tem nome legível e dicas de comportamento:** as 117 ferramentas ganharam um título (por exemplo "Send message", "Delete lead") e dizem de forma explícita se só leem, se apagam algo e se falam com alguém fora do CRM. Claude, ChatGPT e outros clientes usam isso para pedir confirmação antes de enviar mensagem ao cliente ou excluir dados, e os diretórios de conectores exigem essas marcações. Um teste de build impede ferramenta nova sem elas.

### Eventos: lista única, eventos novos, feed para puxar e sincronização
