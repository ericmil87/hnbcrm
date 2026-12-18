# Changelog

All notable changes to HNBCRM (formerly ClawCRM) will be documented in this file.

## [Unreleased]


### Segurança: limite de envios no formulário público

- **O que acontecia:** o formulário público aceitava envios sem limite. Alguém podia mandar milhares de envios num formulário (cada um vira lead, atividade e e-mail para a equipe) ou digitar o e-mail de outra pessoa várias vezes num formulário com confirmação ligada e lotar a caixa dela com e-mails do HNBCRM.
- **Agora:** cada endereço de internet pode enviar até 60 vezes por hora no mesmo formulário; acima disso a pessoa vê "Muitos envios em pouco tempo. Tente de novo mais tarde." e nada é gravado. O e-mail de confirmação vai no máximo 3 vezes por dia para o mesmo endereço, somando todos os formulários; o envio continua valendo, só a confirmação extra deixa de sair. Quem preenche normalmente não percebe diferença.
