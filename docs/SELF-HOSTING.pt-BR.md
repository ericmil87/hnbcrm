# Autohospedagem do HNBCRM em servidor próprio

[English](SELF-HOSTING.md)

O HNBCRM é desenvolvido sobre o Convex Cloud (backend) e a Vercel (frontend). Este guia roda o mesmo código em um servidor seu: o backend open source do Convex em Docker, o frontend estático e o Caddy na frente dos dois.

**Estado: prova de conceito.** Em 28/12/2026 o caminho abaixo foi executado de ponta a ponta em uma máquina Linux com Docker, em HTTP simples e endereços locais: backend no ar, funções publicadas, frontend construído e servido, uma conta e uma organização criadas, a tela principal carregada. Ele **não** foi executado em uma VPS de verdade com domínios e TLS, e nenhuma integração (e-mail, WhatsApp, IA) foi exercitada. Leia [Testado × não testado](#testado--não-testado) antes de depender dele. Não sabemos de ninguém que rode o HNBCRM assim em produção.

## O que você terá

| Peça | O que é | Onde roda |
|---|---|---|
| Backend Convex | Banco, funções, agendador, crons, armazenamento de arquivos | Contêiner `backend` (portas 3210 e 3211, só em loopback) |
| Dashboard Convex | Navegador de dados, logs, variáveis de ambiente | Contêiner `dashboard` (porta 6791, só em loopback) |
| Frontend | Arquivos estáticos do `npm run build` | Servido pelo Caddy a partir de `dist/` |
| Caddy | Certificados TLS e proxy reverso | Contêiner `caddy` (portas 80 e 443) |

Arquivos: [`docker/selfhost/docker-compose.yml`](../docker/selfhost/docker-compose.yml), [`docker/selfhost/Caddyfile`](../docker/selfhost/Caddyfile), [`docker/selfhost/.env.selfhost.example`](../docker/selfhost/.env.selfhost.example), [`docker/selfhost/generate-auth-keys.mjs`](../docker/selfhost/generate-auth-keys.mjs).

## Pré-requisitos

- Servidor Linux com Docker Engine e o plugin Compose. Instale o Docker pelos pacotes da própria Docker, **não pelo snap**: a máquina da prova tinha o snap e teve dois problemas com ele (veja [Problemas comuns](#problemas-comuns)).
- Três nomes de DNS apontando para o servidor, por exemplo `crm.example.com` (app), `api.crm.example.com` (API do Convex) e `site.crm.example.com` (HTTP actions do Convex: API REST, webhooks, auth). Portas 80 e 443 abertas.
- Node.js e npm na máquina que publica as funções e constrói o frontend (pode ser o servidor ou o seu computador). O repositório fixa Node 24 no `.nvmrc`; a prova usou Node 22.15 e funcionou.
- Este repositório clonado, com `npm ci` feito.

### Tamanho do servidor

Medido na prova (uma conta, uma organização, sem tráfego):

| O quê | Memória | Tempo |
|---|---|---|
| Contêiner `backend`, depois do deploy e do uso | cerca de 480 MiB | sobe em cerca de 6 s |
| Contêiner `dashboard` | 85 a 340 MiB | |
| Contêiner `caddy` | 20 a 40 MiB | |
| `npx convex deploy` (processo da CLI, sem typecheck) | pico de 680 MiB | 67 s com o banco vazio |
| `npm run build` | pico de 2,8 GiB | 56 s |
| Imagens Docker | cerca de 1,1 GB em disco | |
| Volume de dados ao fim da prova | 86 MB | |

São números de uma instalação parada em um desktop de 12 threads, não um estudo de dimensionamento. Uma leitura razoável: 2 vCPU e 4 GB de RAM se o frontend for construído no servidor; 2 GB podem bastar se você construir em outra máquina e copiar o `dist/`, mas isso não foi tentado. Como memória e disco crescem com conversas reais, mídia e execuções de IA não foi medido.

## 1. Subir a pilha

```bash
git clone https://github.com/ericmil87/hnbcrm.git
cd hnbcrm
npm ci

cp docker/selfhost/.env.selfhost.example docker/selfhost/.env.selfhost
# edite docker/selfhost/.env.selfhost: os três endereços, as duas origens e
# INSTANCE_SECRET (openssl rand -hex 32)

mkdir -p dist   # o Caddy monta esta pasta; o build do passo 5 a preenche
cd docker/selfhost
docker compose --env-file .env.selfhost up -d
docker compose --env-file .env.selfhost ps
```

O `.env.selfhost` guarda o `INSTANCE_SECRET`. A chave de administrador deriva dele, então trate o arquivo como segredo (`chmod 600`) e guarde uma cópia: com o segredo e o volume de dados dá para reconstruir o servidor. O `.gitignore` do repositório já o cobre (`.env.*`).

O que cada endereço significa:

| Variável | Exemplo | Quem usa |
|---|---|---|
| `APP_ADDRESS` | `crm.example.com` | Site do frontend no Caddy |
| `API_ADDRESS` | `api.crm.example.com` | Site da API do Convex no Caddy (proxy para a porta 3210) |
| `SITE_ADDRESS` | `site.crm.example.com` | Site das HTTP actions no Caddy (proxy para a porta 3211) |
| `CONVEX_CLOUD_ORIGIN` | `https://api.crm.example.com` | O backend: vira `CONVEX_CLOUD_URL` dentro das funções e o host dos endereços de arquivo |
| `CONVEX_SITE_ORIGIN` | `https://site.crm.example.com` | O backend: vira `CONVEX_SITE_URL` dentro das funções, o emissor do JWT e a base de todo endereço de webhook |

O backend valida os logins buscando `<CONVEX_SITE_ORIGIN>/.well-known/openid-configuration` e `/.well-known/jwks.json` **de dentro do contêiner**. O nome precisa resolver e conectar de lá também, não só do seu navegador. Com nomes públicos de DNS isso costuma funcionar sozinho; atrás de NAT sem hairpin, não.

Confira:

```bash
curl https://api.crm.example.com/version      # qualquer resposta 200 quer dizer que a API está acessível
```

## 2. Chave de administrador e alvo da CLI

```bash
docker compose --env-file .env.selfhost exec backend ./generate_admin_key.sh
```

Ponha o endereço e a chave em um arquivo **fora do repositório**, por exemplo `~/hnbcrm-selfhost-cli.env`. A chave contém `|`, então use aspas:

```bash
CONVEX_SELF_HOSTED_URL='https://api.crm.example.com'
CONVEX_SELF_HOSTED_ADMIN_KEY='<a chave de administrador>'
```

Carregue-o no shell em que você roda a CLI do Convex, na raiz do repositório:

```bash
set -a; . ~/hnbcrm-selfhost-cli.env; set +a
npx convex env list        # tem de responder do SEU servidor ("No environment variables set." na primeira vez)
```

A CLI deste repositório (convex 1.31.2) escolhe o deployment autohospedado quando as duas variáveis estão definidas. Dois cuidados:

- Se o clone também tiver um `.env.local` com `CONVEX_DEPLOYMENT` (um projeto do Convex Cloud), a CLI se recusa a rodar com os dois definidos (segundo o código-fonte dela; não exercitado na prova). Use um clone limpo para a autohospedagem.
- Sem essas duas variáveis, `npx convex deploy` mira um projeto do Convex Cloud. Na dúvida, rode `npx convex env list` antes.

## 3. Chaves de auth e variáveis de ambiente do backend

O login usa o `@convex-dev/auth`, que precisa de um par de chaves de assinatura e do endereço do frontend. O assistente de configuração dele não suporta deployment autohospedado, então as chaves saem de um script que segue a configuração manual da biblioteca:

```bash
node docker/selfhost/generate-auth-keys.mjs ~/hnbcrm-keys
npx convex env set JWT_PRIVATE_KEY < ~/hnbcrm-keys/jwt_private_key
npx convex env set JWKS < ~/hnbcrm-keys/jwks.json
npx convex env set SITE_URL https://crm.example.com
```

Guarde `~/hnbcrm-keys` com backup e em local privado. Trocar as chaves desconecta todo mundo.

Essas três foram tudo o que a prova definiu. O resto da tabela é o que o código lê; "não testado" quer dizer exatamente isso.

### Obrigatórias

| Variável | O que faz |
|---|---|
| `JWT_PRIVATE_KEY`, `JWKS` | Assinam e verificam os tokens de sessão. A `JWT_PRIVATE_KEY` também é o segredo por trás dos códigos de 6 dígitos enviados por e-mail |
| `SITE_URL` | Endereço do frontend, usado pela biblioteca de auth nos redirecionamentos |

`CONVEX_SITE_URL` e `CONVEX_CLOUD_URL` são fornecidas pelo backend a partir das origens do `.env.selfhost`; não as defina com `convex env set`.

### Necessárias assim que você passa do primeiro login (não testadas na prova)

| Variável | O que faz | Sem ela |
|---|---|---|
| `APP_URL` | Base de todo link em e-mails e notificações | Os links apontam para `https://hnbcrm.com` |
| `RESEND_API_KEY` | E-mail de saída pelo Resend (convites, redefinição de senha, códigos de verificação, notificações) | Nenhum e-mail sai. Redefinir senha e verificar e-mail não se completam |
| `RESEND_FROM_EMAIL` | Remetente, em um domínio que você verificou no Resend | O padrão é `HNBCRM <noreply@mail.hnbcrm.com>`, de onde a sua conta do Resend não pode enviar |
| `RESEND_WEBHOOK_SECRET` | Valida os eventos de entrega do Resend em `/api/v1/webhooks/resend` | O estado de entrega não é registrado |
| `CHANNEL_ENCRYPTION_KEY` | Cifra em repouso os segredos de canais e provedores (`openssl rand -base64 32`) | Salvar um canal ou a chave de LLM de uma organização falha. Perder a chave torna ilegíveis os segredos guardados |
| `PLATFORM_ADMIN_EMAILS` | Quem pode abrir o `/admin` (separados por vírgula). A conta ainda precisa confirmar o e-mail com um código, então depende de e-mail funcionando | Ninguém é administrador da plataforma |
| `ALLOWED_ORIGIN` | `Access-Control-Allow-Origin` da API REST e dos endpoints de streaming | `*` |

### Opcionais, por recurso (nenhuma testada na prova)

| Recurso | Variáveis |
|---|---|
| WhatsApp pela bridge (wuzapi) | `WA_BRIDGE_HMAC_SECRET` (valida o `POST /webhooks/bridge`), `WA_BRIDGE_DEFAULT_URL` + `WA_BRIDGE_ADMIN_TOKEN` (um gateway padrão oferecido no formulário do canal) |
| Meta (Instagram, Messenger, entrada do WhatsApp Cloud) | `META_MESSAGING_APP_ID`, `META_MESSAGING_APP_SECRET`, `META_MESSAGING_LOGIN_CONFIG_ID`, `META_MESSAGING_WEBHOOK_VERIFY_TOKEN` |
| IA (copiloto, atendente) | `OPENCODE_GO_API` (provedor padrão), `OPENROUTER_API_KEY` (reserva, e voz), `LLM_PLATFORM_ORDER` (ordem das rotas), `OPENROUTER_MANAGEMENT_KEY`, `OPENROUTER_LOW_BALANCE_USD` |
| Transcrição de voz | `WHISPER_SERVICE_URL`, `WHISPER_SERVICE_TOKEN`, `WHISPER_LOCAL_RTF`, `GROQ_API_KEY`, `GROQ_CUSTOMER_AUDIO`, `GROQ_LONG_AUDIO_SECONDS` |
| Tradução | `LIBRETRANSLATE_URL`, `LIBRETRANSLATE_API_KEY` (veja `docs/LIBRETRANSLATE-SETUP.md`) |
| Copiloto no Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` |
| Push no navegador | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Cobrança (Asaas, Brasil) | `ASAAS_API_KEY`, `ASAAS_ENV`, `ASAAS_WEBHOOK_TOKEN`, `BILLING_TRIAL_ON_SIGNUP`, `BILLING_CARD_CHECKOUT`, `NOTIFICATION_UNSUB_SECRET` |
| Alertas da plataforma por e-mail | `PLATFORM_ALERT_EMAIL`, `PLATFORM_ALERT_STUCK_OUTBOUND_MIN`, `PLATFORM_ALERT_LLM_ERROR_BURST` |
| Chaves de liga/desliga | `CRONS_DISABLED=1` (os crons não fazem nada), `RETENTION_DISABLED=1` (sem a faxina de retenção de dados), `RESEND_TEST_MODE=true` (sandbox do Resend: só destinatários `@resend.dev`), `MIN_CLIENT_BUILD` (força frontends antigos a recarregar) |

A lista completa de nomes é `grep -rhoE "process\.env\.[A-Z0-9_]+" convex | sort -u`. Os documentos de área em `docs/architecture/` explicam as variáveis de cada recurso.

### Frontend (no build)

| Variável | O que faz |
|---|---|
| `VITE_CONVEX_URL` | **Obrigatória.** O endereço da API do Convex (`https://api.crm.example.com`) |
| `VITE_SITE_URL` | Endereço canônico nas tags de SEO e no sitemap. Padrão `https://hnbcrm.com` |
| `VITE_I18N_LOCALES` | Idiomas extras da interface, por exemplo `es,en`. Sem ela, só português |
| `VITE_SUPPORT_EMAIL`, `VITE_COMMUNITY_URL` | Links do menu de ajuda e da página inicial |
| `VITE_POSTHOG_KEY` | Analytics do PostHog. Sem ela, nenhum código de analytics é carregado e não há aviso de cookies |

## 4. Publicar as funções

```bash
set -a; . ~/hnbcrm-selfhost-cli.env; set +a
npx convex env list                           # confirme o alvo mais uma vez
npx convex deploy -y --typecheck disable
```

`--typecheck disable` pula um `tsc` que ocupa cerca de 2 GB de RAM; tire a opção em uma máquina que tenha essa folga. O primeiro deploy cria cerca de 540 índices e instala o componente do Resend. As linhas que citam `dashboard.convex.dev` na saída da CLI são texto genérico; nada é enviado para lá. O deploy pode reescrever `convex/_generated/api.d.ts`; rode `git checkout convex/_generated` depois se quiser a árvore limpa.

`sharp` e `unpdf` estão declarados como pacotes externos no `convex.json`. Uma action que usa o `sharp` rodou corretamente no backend autohospedado na prova (o contêiner traz Node 24). O `unpdf` não foi exercitado.

## 5. Construir e publicar o frontend

```bash
VITE_CONVEX_URL=https://api.crm.example.com \
VITE_SITE_URL=https://crm.example.com \
npm run build
```

A saída vai para `dist/`, que o contêiner `caddy` monta (`FRONTEND_DIST` no `.env.selfhost` troca a pasta). Se você construir em outra máquina, copie o conteúdo de `dist/` para essa pasta no servidor. Na prova o build já existia quando o Caddy subiu; reconstruir com o Caddy rodando não foi tentado, então rode `docker compose --env-file .env.selfhost restart caddy` se ele servir arquivos antigos.

O que o Caddy faz (veja o `Caddyfile`):

- `/assets/*`, `/fonts/*`, o service worker e o manifesto são servidos como arquivos; o que não existe responde 404.
- Qualquer outro caminho tenta o arquivo, depois `<caminho>/index.html` (as páginas públicas pré-renderizadas), depois `spa-fallback.html` (a casca do app).
- `/llms.txt`, `/llms-full.txt` e `/openapi.json` vão por proxy para o backend.
- No host da API, `/api/v1/forms/*`, `/api/v1/public/*`, `/api/v1/embed.js`, `/api/copilot/*` e `/api/onboarding/*` vão para a porta das HTTP actions. O motivo está em [Lacunas conhecidas no código](#lacunas-conhecidas-no-código).

A raiz `/` é o site de divulgação do HNBCRM como sai deste repositório (preços, manifesto, termos). O app fica em `/entrar` e `/app`.

## 6. Primeira conta

Abra `https://crm.example.com/entrar`, digite um e-mail, crie uma senha e clique em "Criar organização". O fluxo é só esse; a prova o fez com um endereço fictício e chegou ao painel.

O que convém saber:

- **O cadastro é aberto.** Quem alcança o `/entrar` cria conta e organização. A prova não encontrou configuração que feche o cadastro; se isso importa, restrinja o acesso no proxy ou na rede.
- O e-mail não é verificado no cadastro. Redefinição de senha, convites e o `/admin` dependem de e-mail funcionando.
- Sem `BILLING_TRIAL_ON_SIGNUP`, a organização nova nasce com cobrança em estado `legacy`, que o código de planos trata como sem limites. Observado no banco da prova.

## 7. Ligar os recursos

O que configurar e onde. Nada desta seção foi executado na prova, exceto o comando do catálogo.

**E-mail (Resend).** Verifique um domínio de envio no Resend e defina com `npx convex env set` as variáveis `RESEND_API_KEY`, `RESEND_FROM_EMAIL` e `APP_URL`. Aponte um webhook do Resend para `https://site.crm.example.com/api/v1/webhooks/resend` e defina `RESEND_WEBHOOK_SECRET`. Detalhes: `docs/architecture/email.md`. (O parágrafo "Test Mode" do README da raiz está desatualizado: o envio real é o padrão e o sandbox é opcional, por `RESEND_TEST_MODE=true`.)

**WhatsApp pela bridge (wuzapi).** O HNBCRM fala com um gateway wuzapi que você roda à parte; este repositório não traz compose para ele. Defina `CHANNEL_ENCRYPTION_KEY` e `WA_BRIDGE_HMAC_SECRET` e crie o canal em Configurações → Canais. O gateway precisa enviar os eventos para `https://site.crm.example.com/webhooks/bridge`. Leia antes `docs/architecture/whatsapp-bridge.md`.

**WhatsApp Cloud API e outros canais da Meta.** Exige um app na Meta. Webhooks: `https://site.crm.example.com/webhooks/whatsapp` e `/webhooks/meta-messaging`. Passos: `docs/META-MESSAGING-SETUP.md`, `docs/architecture/meta-messaging.md`. Em autohospedagem o formulário do canal mostra o endereço do webhook no host errado (veja as lacunas); use o endereço `site.`.

**IA.** Desligada por padrão em toda organização. Defina uma chave da plataforma (`OPENCODE_GO_API` e/ou `OPENROUTER_API_KEY`) ou deixe cada organização salvar a própria chave em Configurações → IA (exige `CHANNEL_ENCRYPTION_KEY`). Depois um administrador liga a IA na organização e aceita o aviso de tratamento de dados. Diagnóstico: `npx convex run aiDiagnostics:pingChain '{}'`. Detalhes: `docs/architecture/ai-core.md`.

**Módulos que em hnbcrm.com são liberados pela plataforma.** O módulo de catálogo nasce no modo de liberação `selected`: nenhuma organização consegue ligá-lo até a plataforma liberar. No seu servidor, libere para todas:

```bash
npx convex run opsCatalog:internalSetCatalogReleaseMode '{"mode":"all"}'                   # prévia (dryRun)
npx convex run opsCatalog:internalSetCatalogReleaseMode '{"mode":"all","dryRun":false}'    # aplica
```

Os dois comandos rodaram na prova (`before: selected`, `after: all`, `applied: true`). Depois disso um administrador da organização liga o módulo em Configurações → Catálogo (esse clique não foi feito na prova). Para uma organização só: `opsCatalog:internalSetCatalogReleaseState '{"organizationId":"…","state":"released","dryRun":false}'`. Veja `docs/architecture/catalog.md`.

**Administração da plataforma (`/admin`).** Defina `PLATFORM_ADMIN_EMAILS`, entre com esse e-mail e confirme o código de 6 dígitos enviado a ele. Confira com `npx convex run opsPlatformAdmin:internalPlatformAdminStatus '{}'` (rodou na prova com a variável ausente: `envConfigured: false`). Detalhes: `docs/architecture/platform-admin.md`.

**Servidor MCP e API REST.** O endereço base é o host das HTTP actions: `HNBCRM_API_URL=https://site.crm.example.com`. Na prova, `GET /api/v1/openapi.json` respondeu 200 e uma chamada sem chave respondeu 401; criar uma chave e chamar com ela não foi feito.

## 8. Dashboard

O dashboard escuta só em `127.0.0.1:6791`. Chegue a ele por um túnel e entre com a chave de administrador:

```bash
ssh -L 6791:127.0.0.1:6791 usuario@servidor     # depois abra http://localhost:6791
```

A prova só conferiu que a porta responde; ninguém entrou nele. A chave de administrador dá leitura e escrita em todo o banco: não publique o dashboard sem pensar nisso.

## 9. Backup e restauração

```bash
npx convex export --include-file-storage --path ~/backups/hnbcrm-$(date +%F).zip
npx convex env list > ~/backups/hnbcrm-env-$(date +%F).txt     # contém segredos
```

Restaurar em um backend (isto **substitui** tudo o que há nele):

```bash
npx convex import --replace-all -y ~/backups/hnbcrm-2026-12-28.zip
```

Na prova, um backup com um arquivo enviado foi exportado (2 s) e importado em um segundo contêiner de backend, vazio (7 s); usuários, organizações e o arquivo voltaram com os mesmos ids.

O backup não contém:

- Variáveis de ambiente. Defina-as de novo a partir da sua cópia antes do deploy.
- O `INSTANCE_SECRET` e as chaves de auth. Guarde-os junto do backup.
- Funções agendadas. Depois de restaurar, rearme: `npx convex run opsMigration:internalRearmScheduledMessages '{}'`, `opsMigration:internalRearmGroupPosts '{}'` e `opsMigration:internalRedispatchStuckOutbound '{}'` (todas com `dryRun` por padrão; nenhuma rodou na prova, onde não havia nada agendado).

Restaurar um servidor novo por inteiro é: subir a pilha, definir as variáveis de ambiente, publicar as funções, importar o backup, rearmar. Só o passo de importação foi testado.

Copiar o volume do Docker com o backend rodando não é um backup suportado; use o `convex export`.

## 10. Atualizar

HNBCRM (o código deste repositório):

1. Faça um backup.
2. `git pull`, `npm ci`.
3. Leia no `CHANGELOG.md` as operações únicas das versões que você está atravessando (backfills rodam com `npx convex run`).
4. Primeiro `npx convex deploy -y`, depois `npm run build`. Backend antes do frontend: um frontend novo pode chamar funções que o backend antigo não tem.

Backend do Convex (a imagem Docker): siga as [notas de atualização do Convex](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/upgrading.md). Faça um backup, defina `CONVEX_BACKEND_TAG` e `CONVEX_DASHBOARD_TAG` mais novas, rode `docker compose --env-file .env.selfhost up -d` e acompanhe no log do backend as linhas de migração. Se a migração no lugar falhar, a alternativa deles é exportar, volume novo, importar. Fixe as tags que você testou: `latest` muda.

Nenhuma atualização, de nenhum dos dois tipos, foi testada. Reiniciar o contêiner do backend foi: dados e sessões sobreviveram e o login funcionou em seguida.

## Banco e armazenamento de arquivos

Padrão: um arquivo SQLite e arquivos locais no volume `convex-data`. É a única configuração que a prova rodou.

O backend também aceita Postgres ou MySQL (`POSTGRES_URL` / `MYSQL_URL`) e armazenamento compatível com S3 (as variáveis `S3_*` e `AWS_*` do exemplo de env). As variáveis estão ligadas no compose, mas não foram testadas com o HNBCRM. Notas do Convex: [Postgres/MySQL](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/postgres_or_mysql.md), [S3](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/s3_storage.md). Trocar de provedor de armazenamento é exportar e importar.

## O que sai do seu servidor

Conferido no código e nas imagens em 28/12/2026:

- **Sinal de uso do backend Convex.** O backend autohospedado informa ao Convex um identificador aleatório anônimo e a versão. `DISABLE_BEACON=true` no `.env.selfhost` desliga.
- **Analytics do frontend.** O código do PostHog só é carregado quando o build tem `VITE_POSTHOG_KEY`. Sem ela não há analytics nem aviso de cookies.
- **Captura de leads do próprio HNBCRM.** Em hnbcrm.com cada organização nova também vira um lead na organização interna de quem opera a plataforma. Isso depende de `HNBCRM_INTERNAL_ORG_ID`; sem ela nada é criado e `POST /api/v1/public/contact` responde 503.
- **Padrões que citam hnbcrm.com.** `APP_URL`, `RESEND_FROM_EMAIL` e `VITE_SITE_URL` têm endereços de hnbcrm.com como padrão. Não enviam nada para lá, mas os links dos e-mails e as tags de SEO ficam errados até você defini-las. As páginas públicas são o site de divulgação do HNBCRM, com os preços e os termos dele.
- **Serviços que você configurar.** Resend, provedores de LLM, Meta, Telegram, o seu gateway wuzapi, serviços de push. Este guia não auditou todas as requisições de saída do código.

Não há chave de licença nem ativação. O HNBCRM está sob a licença MIT (`LICENSE`). As imagens do backend e do dashboard do Convex têm licença própria: veja o [repositório convex-backend](https://github.com/convex/convex-backend).

## Lacunas conhecidas no código

Encontradas ao preparar este guia. Nenhuma foi corrigida aqui.

1. **O frontend supõe os nomes de host do Convex Cloud.** Ele obtém o endereço das HTTP actions trocando `.convex.cloud` por `.convex.site` (ou `.cloud` por `.site`) em `VITE_CONVEX_URL`. Com qualquer outro host a troca não faz nada, e o navegador chama as HTTP actions no host da API. Afetados: formulários públicos e o script de incorporação, newsletter e formulário de contato, o stream do copiloto, o stream do onboarding. O `Caddyfile` contorna isso encaminhando esses caminhos, no host da API, para a porta das HTTP actions. O encaminhamento foi conferido só para `/api/v1/public/*` (mesma resposta nos dois hosts); os outros caminhos usam a mesma regra, mas pedem um recurso configurado para experimentar.
2. **Endereços mostrados na interface ficam errados em autohospedagem,** pelo mesmo motivo: o endereço do webhook do WhatsApp Cloud no formulário do canal, a URL base pré-preenchida no playground de desenvolvedores (dá para editar lá) e o trecho de incorporação do formulário público mostram o host da API. Para webhooks, use o host das HTTP actions.
3. **Os players de áudio só aceitam endereços `https`** em hosts do Convex ou no host de `VITE_CONVEX_URL`. Com TLS, tudo certo; em HTTP simples eles ficam ocultos.
4. **O `vercel.json` é a única descrição mantida de rotas e cabeçalhos.** O `Caddyfile` copia as rotas à mão e uma parte dos cabeçalhos (sem o Content-Security-Policy em modo report-only e sem as regras de `X-Robots-Tag`). Os dois podem divergir.
5. **Não foi encontrada chave para fechar o cadastro público.**
6. **O `convex.json` pede Node 24** para as actions em Node. O Convex documenta que essa configuração não é suportada em backend autohospedado; a imagem testada traz Node 24.22, então as versões coincidiram, não por configuração.

## Testado × não testado

Data: 28/12/2026. HNBCRM 0.101.0, CLI `convex` 1.31.2, imagem `ghcr.io/convex/convex-backend:latest` construída em 21/12/2026 (revisão `26984c6a`), Docker 29.9, Node 22.15 na máquina do build. Uma máquina, SQLite, armazenamento local, HTTP simples em endereços locais.

| Passo | Resultado |
|---|---|
| `docker compose up` com os arquivos de `docker/selfhost/` (backend, dashboard, Caddy) | Funcionou |
| Chave de administrador, `convex env set/list` contra o contêiner, passando pelo Caddy | Funcionou |
| Chaves de auth do `generate-auth-keys.mjs`, definidas pela entrada padrão | Funcionou |
| `convex deploy` de todas as funções, do schema e do componente do Resend | Funcionou (67 s) |
| `npm run build` apontado para o backend, servido pelo Caddy (páginas públicas, casca do app, 404 para asset ausente, `/llms.txt`, `/openapi.json`) | Funcionou |
| Cadastro com e-mail e senha, organização, tela do painel | Funcionou |
| Sair, entrar de novo, reiniciar o contêiner do backend | Funcionou |
| Agendador (funções agendadas pelas mutations) e um cron de 5 minutos | Rodaram |
| Envio de arquivo ao armazenamento, action em Node com `sharp` | Funcionou |
| `convex run` de ops internas (liberação do catálogo, estado do admin da plataforma) | Funcionou |
| Backup com arquivos, restauração em um segundo backend vazio | Funcionou |
| `caddy validate` do `Caddyfile` com nomes de domínio | Válido (nenhum certificado foi pedido) |

Não testado:

- VPS de verdade, nomes de DNS reais, certificados TLS do Let's Encrypt, firewall.
- E-mail de qualquer tipo: Resend, redefinição de senha, convites, códigos de verificação e, portanto, o `/admin`.
- WhatsApp (bridge ou Meta), Instagram, Messenger, Telegram, push.
- IA: copiloto, atendente, conversa do onboarding, transcrição, visão, tradução.
- Cobrança, campanhas, grupos, formulários públicos, importação e exportação pela interface, a API REST com chave, o servidor MCP.
- Postgres, MySQL, armazenamento S3.
- Atualizar o HNBCRM ou a imagem do Convex; restaurar um servidor inteiro a partir de um backup; rearmar funções agendadas.
- Carga, concorrência, muito tempo no ar, crescimento de memória e disco. O Convex afirma que o backend autohospedado cobre os recursos do plano gratuito e que o produto em nuvem é o otimizado para escala; os limites de concorrência (`APPLICATION_MAX_CONCURRENT_*`) ficaram no padrão.
- O dashboard além de "a porta responde"; o layout no celular; a instalação do PWA e a atualização do service worker.
- Docker instalado pelos pacotes da Docker (a máquina da prova tinha o snap).

## Problemas comuns

- **`CONVEX_SELF_HOSTED_ADMIN_KEY`: "command not found" ao carregar o arquivo de env.** A chave contém `|`. Ponha o valor entre aspas.
- **O login falha logo depois do cadastro, ou toda consulta vem sem autenticação.** Confira `JWKS`, `JWT_PRIVATE_KEY` e se o documento de descoberta responde de dentro do contêiner: `docker compose --env-file .env.selfhost exec backend curl -s <CONVEX_SITE_ORIGIN>/.well-known/openid-configuration`.
- **O Caddy responde 404 em toda página e `/srv/app` está vazio.** A pasta montada não é a que tem o build. Com o Docker do snap, pastas fora do seu diretório pessoal (como `/tmp`) não são visíveis para o daemon e aparecem vazias.
- **`docker stop` ou `docker compose down` responde "permission denied".** Visto com o Docker do snap e o AppArmor. Use os pacotes da própria Docker.
- **O log de início mostra `Search indexes bootstrapping and not yet available`.** Apareceu por um instante em toda subida e sumiu sozinho.
- **`REDACT_LOGS_TO_CLIENT=false` continua escondendo os erros.** Qualquer valor não vazio liga. Deixe vazio.
