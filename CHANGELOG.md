# Changelog

All notable changes to HNBCRM (formerly ClawCRM) will be documented in this file.

## [Unreleased]

## [0.108.1] - 2027-01-02

### Copiloto: acabamento de voz e imagem

- **Aviso certo quando o anexo é recusado.** Se a IA ou o Copiloto estiver desligado na conta, ou o limite de gasto da IA tiver sido atingido, o painel agora diz isso e aponta onde resolver em Configurações. Antes aparecia só uma falha genérica com "Tentar de novo".
- **Limpeza garantida dos arquivos enviados.** Além do descarte em 15 minutos, uma verificação de hora em hora apaga qualquer áudio ou imagem que tenha sobrado, inclusive depois de uma falha no meio do envio.

## [0.108.0] - 2027-01-02

### Copiloto: voz e imagem no painel

- **Fale com o Copiloto.** O painel ganhou um microfone. Grave o pedido (até 5 minutos) e o texto aparece na caixa de mensagem para você conferir, corrigir se precisar e enviar. Nada é enviado sozinho.
- **Mande uma imagem.** Escolha, cole (Ctrl+V) ou arraste uma imagem para o painel, com ou sem texto junto: print de conversa, foto de anotação, tabela de preços. O Copiloto lê a imagem e responde ao que você pediu. Vale uma imagem por mensagem, em JPG, PNG ou WebP, de até 5 MB.
- **A voz usa a transcrição da sua conta.** O áudio segue o mesmo caminho de transcrição já configurado, com a mesma reserva quando o serviço principal não responde. Isso vale também para o áudio enviado ao Copiloto pelo Telegram, que antes tinha um caminho separado.
- **Os arquivos não ficam guardados.** O áudio e a imagem são apagados depois de lidos. Na conversa ficam o seu texto, a marca "Imagem" e a descrição que o Copiloto fez dela, para ele lembrar nos próximos pedidos.
- **O que está escrito numa imagem é tratado como informação, não como ordem.** Qualquer mudança continua passando pelos mesmos cartões de confirmação e limites de antes.
- **Avisos claros quando não dá.** Arquivo grande, tipo não aceito, leitura de imagens desligada (com o caminho para ligar em Configurações), transcrição fora do ar e limite de uso aparecem na própria conversa, com o que fazer em seguida.

### Agenda: a IA deixa de travar em conversas simples

- **Pedido para mais de uma pessoa.** "Para mim e Caio", "quero levar minha irmã comigo amanhã" e "somos 4 amigos… todos já fomos aí" agora são entendidos como grupo. Antes, a IA perguntava de novo e acabava passando para a equipe.
- **Vaga para todos, ou nada.** Se a IA procurou horário para uma pessoa e o cliente diz depois que são duas, ela agora procura de novo para duas. Antes, podia registrar uma vaga só e responder como se fossem duas.
- **Menos "Vou confirmar os horários com a equipe".** Frases como "hoje a clínica está fechada", "a gente atende das 9h às 12h" e "combinado, quando souber o dia me chama" não são mais confundidas com horário marcado. A proteção contra confirmar um horário que não existe continua igual.
- **A mensagem do sinal chega ao cliente.** "Aviso com menos de 12h", "de 45 minutos a uma hora" e "as duas são primeira vez", "as duas ficam juntas" eram lidos como hora marcada, e a mensagem com o Pix era trocada por um texto padrão.
- **"Hoje está cheio" só quando está.** Se não há vaga à tarde, mas há às 18h, a IA agora oferece as 18h. E, quando ela consulta só a tarde, não diz mais que as 18h estão ocupadas sem ter olhado.
- **O motivo verdadeiro quando o horário não dá.** Em cima da hora, a IA não diz mais que está ocupado: avisa que está perto demais, chama a equipe para ver um encaixe e oferece os próximos horários. Cheio, fechado e "não cabe o grupo" também são ditos como são.
- **Ninguém fica sem resposta.** Se a IA repete a mesma busca sem conseguir, o cliente recebe uma mensagem e a equipe é avisada.
- **Teste da IA com grupo e sinal.** No simulador do Atendente, a marcação agora se completa ao longo da conversa, inclusive para grupo com sinal.
- **Consulta de horários mais direta.** A IA não perde mais a primeira busca por escrever o serviço com a duração junto, como em "Sessão (1 h)".

### Agenda: mais rápida no dia a dia

- **O "+" abre a marcação rápida.** Com a marcação rápida ligada, o "+" e os outros botões "Marcar horário" abrem a folha curta no dia que está na tela, com a hora sugerida. Dia, hora e sala podem ser trocados ali mesmo.
- **Nomes das salas legíveis no celular.** Com várias colunas na tela, o nome ocupa até duas linhas, em vez de "Sal…".
- **O toque marca a hora certa.** Tocar num horário vazio preenche a hora cheia ou a meia hora, em vez de 11:15. Arrastar continua de 15 em 15 minutos.
- **Horário sugerido para o grupo inteiro.** Quando o grupo não cabe no horário pedido, as sugestões comportam todas as pessoas, e a escolhida é marcada nas salas oferecidas.
- **Agenda a um toque.** No celular, quem não vê todos os itens principais, como o perfil "Só agenda", ganha Agenda, Contatos e Tarefas nos lugares vagos da barra de baixo, conforme o que pode acessar.
- **Outros ajustes.** "Ligar a um contato" não aparece mais com o título "Marcar horário", e a tela Equipe avisa quando a pessoa não tem permissão para vê-la.

### Equipe

- **Quem não tem permissão de ver a equipe recebe só o básico dos colegas.** Nome, foto, papel e situação continuam aparecendo para escolher responsável, mencionar e filtrar. E-mail e permissões ficam para quem pode ver a equipe; cada pessoa segue vendo o próprio cadastro. Para administradores e gerentes nada muda na página Equipe.

### Para quem integra pela API ou pelo MCP

- **Pessoas dentro de leads, conversas, mensagens, repasses, tarefas e comentários vêm em formato curto.** Os campos `assignee`, `creator`, `author`, `sender`, `fromMember`, `toMember` e `acceptedBy` trazem `_id`, `name`, `type`, `role`, `status`, `removed` (novo: `true` quando a pessoa saiu da equipe) e, nos agentes de IA, `agentProfile.kind`. O `email` vem quando a chave tem a permissão de ver a equipe (`team: view`). Os nomes e o lugar dos campos que já existiam não mudaram.
- **Se a sua integração casa pessoas por e-mail, confira a chave.** Chaves de papel `agent` e `ai` não têm `team: view` por padrão e por isso deixam de receber o `email` dentro dos registros. Use ou crie uma chave com `team: view`; a pessoa dona da chave também precisa dessa permissão.
- **O que fazer se a sua integração usava outros campos.** Consulte `GET /api/v1/team-members` com uma chave que tenha `team: view` e cruze pelo `_id`. Quem usa só o nome, o papel ou o `_id` não precisa mudar nada. No MCP, a ferramenta equivalente é `crm_list_team`, e não é preciso atualizar o pacote.

## [0.107.0] - 2027-01-02

### Conversa do Copiloto mais calma

- **Uma resposta por bloco.** Cada pedido seu agora gera um bloco só de resposta. Antes, a mesma resposta aparecia em vários blocos, alguns repetidos ou vazios, e um deles sumia no fim. Acima do texto, uma linha discreta diz o que o Copiloto fez ("Consultou o funil · Criou tarefa"); quando são muitas ações, ela se recolhe.
- **O que você confirmou fica na conversa.** Proposta confirmada, cancelada ou vencida vira uma linha fixa no ponto da conversa em que aconteceu, com a hora e o resultado, e continua lá depois de recarregar a página. Antes, o cartão sumia e sobrava só um aviso de alguns segundos.
- **Nomes em português.** As ações aparecem com nome ("Propôs excluir o lead", "Criou tarefa"), em português, espanhol e inglês, no lugar de termos técnicos.
- **Validade do cartão sem confusão.** O cartão diz quanto tempo falta ("vale por mais 12 min"), e o Copiloto fala da validade como ela é, sem arredondar para "meia-noite".
- **A tela não puxa você para o fim.** Se você subiu para ler, a conversa não desce sozinha; um botão leva ao fim. O botão de copiar aparece também no celular e copia a resposta inteira.
- **Resposta interrompida não fica girando.** Se uma resposta falha no meio, o bloco mostra o que chegou e diz que foi interrompida.

### Copiloto com modelo novo e instruções mais firmes

- **Modelo padrão do painel.** O Copiloto do app passa a usar o DeepSeek Flash, que numa comparação com casos reais acertou mais e custa cerca de um sexto; as respostas podem levar uns 3 segundos a mais. O modelo anterior fica de reserva e responde se o principal falhar. Contas que tinham o modelo anterior gravado nas configurações são trocadas em seguida, uma a uma; contas com chave própria de outro provedor continuam no modelo que já usavam.
- **Aviso de disponibilidade vira proposta.** Ao contar que está lotada, fechada ou quando volta, o Copiloto já propõe o aviso para o Atendente IA, em vez de devolver um menu de opções. Ele grava só o que você disse, sem inventar data de volta.
- **"Assuma as conversas" gera uma pergunta.** Diante de uma ordem vaga sobre quem atende, o Copiloto pergunta uma vez se o Atendente IA cuida ou se é você quem assume, sem agir antes.

### Lembretes e tarefas pelo Copiloto

- **"Me lembre em 30 minutos" cria um lembrete de verdade.** Antes, o Copiloto criava uma tarefa comum, que não avisava ninguém. Agora ele cria um lembrete, que avisa na hora marcada no sino do app e, se você ativou esses avisos, no celular e no Telegram.
- **Alterar em vez de duplicar.** O Copiloto muda título, descrição, prioridade, prazo e lembrete de uma tarefa sua que já existe. Antes, ao pedir outro prazo, ele criava uma segunda tarefa igual. Se ele tentar criar uma tarefa com o mesmo título de outra criada há poucos minutos, recebe um aviso e altera a que já existe.
- **A tarefa recém-criada aparece na lista.** Ao listar suas tarefas logo depois de criar uma, o Copiloto já a enxerga.
- **Excluir lead avisa das tarefas.** O cartão de exclusão diz quantas tarefas abertas estão ligadas ao lead; elas continuam existindo, sem o vínculo.

### Correções em Tarefas

- **Lembrete reagendado volta a avisar.** Um lembrete que já tinha avisado e recebia um prazo novo não avisava de novo. Agora avisa, na tela de Tarefas, pela API e pelo Copiloto.
- **Prazo novo vale mais que o adiamento antigo.** Mudar o prazo de uma tarefa adiada limpa o adiamento, para o aviso sair na hora nova.
- **Lembrete que voltou a ser tarefa comum não avisa mais.**

## [0.106.0] - 2027-01-01

### Cartões de confirmação do Copiloto mais claros

- **O cartão diz até quando vale e o que vai acontecer.** Cada cartão mostra a hora em que vence ("Vale até 14:15") e, se a proposta vencer, for cancelada ou já tiver sido confirmada em outro lugar (no Telegram, por exemplo), o cartão diz exatamente o que aconteceu. Todo cartão começa com um título em negrito que diz o que vai ser feito, e os da agenda mostram cada informação em uma linha. O botão leva o nome do ato (Enviar, Mover, Gravar, Excluir), e o vermelho, com uma faixa lateral, fica só para o que apaga ou cancela.
- **Toque duplo não mostra mais erro.** Tocar duas vezes em Confirmar mostrava um erro numa ação que tinha dado certo. Agora os botões travam enquanto a ação é feita, e Cancelar confirma com "Proposta cancelada".
- **O resultado fica na tela.** O resultado de mover vários leads fica no lugar do cartão até você dispensar, em vez de sumir em 4 segundos. Se uma ação for recusada mas ainda puder ser feita, o cartão continua na tela com o motivo, para você tentar de novo ou cancelar.
- **Avisos da agenda em destaque.** Marcar em sala fechada ou aprovar sem o comprovante do sinal aparece num bloco de atenção no cartão.
- **Aviso de quem pediu para não receber em destaque.** Ele aparece num bloco de atenção sempre visível, nunca escondido atrás de "Ver tudo". No cartão, só o título fica em negrito.
- **Selo no botão do Copiloto.** O botão flutuante mostra quantas propostas esperam por você.
- **Textos longos do Atendente IA.** O Copiloto escreve até cerca de 5.000 caracteres por vez. Dá para trocar um texto longo por um mais curto; para mudar só uma parte de um texto maior, ele acrescenta um trecho ao conhecimento ou indica Configurações → IA, em vez de tentar e parar no meio.
- **No Telegram, o cartão diz o que aconteceu.** Se você já confirmou no app, tocar em Cancelar no cartão antigo responde que a proposta já foi confirmada, em vez de "Cancelado". Proposta confirmada, cancelada ou vencida perde os botões no primeiro toque; se o cartão ocupava várias mensagens, ele avisa que as de cima não valem mais. Tocar duas vezes em Confirmar não apaga o resultado: o cartão continua mostrando o que foi feito e quem ficou de fora. A proposta corrigida depois de várias outras agora sempre aparece, e o bot avisa quando há mais propostas do que cabe na conversa.
- **Desfazer no Telegram segue a mesma permissão da tela.** Quem só pode alterar os próprios leads e tarefas não desfaz mais uma mudança em algo que já passou para um colega. Quando nada pôde ser desfeito, o cartão diz isso com o motivo, e não conta para a pausa do modo automático.
- **Recusas dizem o próximo passo**, e os cartões falam em "modo automático", "WhatsApp" e "integrações" no lugar de termos técnicos.

### Mover muitos leads pelo Copiloto é um cartão só

- **Um cartão com a lista inteira.** Peça "mova todos os leads parados para Perdido" e o Copiloto mostra um único cartão com cada lead, a etapa em que ele está, quantos vão ser fechados ou reabertos e quem ficou de fora. Quando os leads saem de etapas diferentes, o cartão resume de onde. Nada muda antes de você confirmar. São até 50 leads por cartão; se houver mais, o Copiloto deve dizer quantos ficaram de fora, e você pede o resto em seguida.
- **A confirmação confere de novo.** Lead que foi apagado, arquivado ou mudou de etapa depois do cartão é pulado, e o resultado diz quantos foram movidos, quem ficou de fora e por quê. O motivo de fechamento só é registrado nos leads que de fato fecham.
- **O motivo padronizado também vale no lote.** Nas contas com os Relatórios novos, ao mover vários leads para uma etapa de perda o Copiloto grava o mesmo motivo padronizado que os relatórios agrupam, como já faz ao mover um lead só.
- **Até 5 mudanças diretas por pedido.** Mover, editar ou atribuir leads sem cartão vale para até 5 mudanças em cada pedido. Antes, o Copiloto podia mudar vários, um por um, e parar no meio.

### Para muita gente, o Copiloto usa campanha

- **Até 3 clientes por pedido.** Em cada pedido, o Copiloto prepara mensagem ou aciona o Atendente IA para no máximo 3 clientes diferentes, e propõe uma única publicação em grupo ou ativação de publicação programada. Para mais gente, ele monta um rascunho de campanha com os contatos e indica a tela de Campanhas, onde você revisa e lança com as proteções de sempre. Quem não pode criar campanhas é orientado a pedir a um gerente ou administrador, ou a continuar num novo pedido. Na agenda, cancelar ou remarcar vários horários continua gerando um cartão por horário.
- **Aviso de quem pediu para não receber.** Antes de propor mensagem a um contato que pediu para não receber, e que não voltou a escrever, o Copiloto avisa e pergunta. Se você quiser enviar mesmo assim, o cartão repete o aviso e o envio fica registrado na auditoria. Vale também quando ele aciona o Atendente IA: sem cartão para você confirmar, a ação é recusada.
- **O cartão diz o alcance.** Na mensagem para grupo, "184 pessoas no grupo". Na publicação programada, os grupos, os horários, o período e o texto inteiro que será publicado, com aviso quando ele tem variáveis; se a publicação mudar depois do cartão, é preciso pedir de novo.
- **Modo automático do Telegram só age no cliente do evento.** Ele nunca cria campanha, publica em grupo nem escreve a outro cliente por conta própria, e também não move etapa nem cria tarefa para o lead de outro cliente. O cartão "Resolvi sozinha" diz o que foi feito e em quem ("Movi Marta Luz para Proposta"); no modo discreto, o cliente da conversa aparece só pelas iniciais.
- **Resposta a cliente não vai mais para um grupo.** Com um grupo em foco no Telegram, "responda ao cliente" podia virar uma mensagem para o grupo inteiro. Agora o Copiloto recusa e usa a publicação em grupo.

### O Copiloto confere as datas

- **Datas conferidas antes de gravar.** Ao escrever no conhecimento ou na persona do Atendente IA, numa resposta rápida ou no título de uma tarefa, o sistema confere as datas do texto novo: dia da semana que não bate, data que já passou, data sem ano e "hoje" ou "amanhã" ao lado de uma data. O Copiloto recebe o problema para corrigir antes de gravar, no máximo uma vez por pedido. Data que não existe no calendário (31/02) também é apontada, e os rascunhos de publicação em grupo e de campanha passam pela mesma conferência. Se o erro continuar: no conhecimento e na persona, o cartão sai com o aviso e você decide; resposta rápida e tarefa são gravadas direto e o Copiloto avisa (no modo automático do Telegram, o aviso da tarefa aparece no cartão "Resolvi sozinha").
- **Cartão mostra cada data.** Nas mudanças de conhecimento e persona, o cartão lista as datas do texto com o dia da semana e a distância ("31/12/2026 · quinta-feira · daqui a 4 dias").
- **O Copiloto recebe os próximos dias com o ano**, o que ajuda a evitar data gravada com o ano errado na virada do ano.

### Corrigido

- **Dois avisos seguidos para o Atendente IA não se anulam mais.** Quando você pedia ao Copiloto para acrescentar dois avisos ao que a IA sabe e confirmava os dois, o segundo era recusado porque o texto tinha mudado. Agora cada um entra no fim do texto que existir na hora em que você confirma, mesmo que alguém tenha editado o texto na tela nesse meio-tempo. Um aviso que já está no texto não é gravado de novo, e o limite de 20.000 caracteres é conferido outra vez na confirmação. Trocar o texto inteiro continua sendo recusado se ele mudou depois do pedido.
- **O Copiloto pode retirar um pedido de confirmação que ele mesmo fez.** Se você desistir ou corrigir um pedido ainda não confirmado, ele retira o cartão antigo daquela conversa, para você não confirmar os dois por engano. Com vários cartões abertos, ele só retira quando consegue apontar qual é o errado; os outros ficam. Ele só cancela: confirmar continua sendo só com você. No Telegram, um cartão já enviado continua na conversa; no primeiro toque ele diz que a proposta foi cancelada e perde os botões.
- **O Copiloto sabe o que aconteceu com cada pedido de confirmação.** Depois de você confirmar, cancelar ou deixar vencer um cartão, ele continuava dizendo que estava pendente. Agora ele sabe se foi aplicado e quando, se venceu ou se foi cancelado, e até que horas vale um cartão ainda aberto. Também passa a ver a data de cada mensagem sua, para não tratar um pedido antigo como se fosse de hoje. Vale no app e no Telegram; as sugestões aplicadas pelo botão "Aplicar sugestão" do Telegram ainda ficam fora desse registro.
- **O cartão de confirmação do Copiloto mostra o texto inteiro.** Antes de você confirmar, o cartão cortava o que ia ser gravado no Atendente IA (120 caracteres por linha, 12 linhas), publicado no grupo (160 caracteres) ou enviado ao cliente (500 caracteres, tudo em um parágrafo só). Agora aparece tudo, com as quebras de linha, no app e no Telegram, onde um texto longo chega em mais de uma mensagem com os botões na última. Nas mudanças do Atendente IA, o cartão diz se só acrescenta um trecho ou se troca o texto inteiro, no lugar da contagem de caracteres, e mostra cada linha nova ou removida no lugar em que ela fica.
- **Cartão comprido começa recolhido.** Um texto longo aparece pelo começo, com o botão "Ver tudo" informando quantas linhas faltam; aberto, ele rola dentro do cartão e os botões Confirmar e Cancelar continuam por perto. Numa mensagem ao cliente ou ao grupo, o que será enviado fica num bloco separado, e uma lista com traços não aparece mais pintada como texto removido.
- **Sugestão no Telegram mostra o que vai ser feito.** O cartão "Sugiro" trazia só um resumo da IA. Agora mostra também a instrução ou o motivo completo que será usado quando você aplicar, e avisa quando o Atendente IA está respondendo sozinho.
- **Nome com símbolos de código não esconde outros clientes.** Um cliente ou produto com um nome fora do comum podia esconder os registros seguintes da lista que a IA lê.
- **Nome de contato não se passa por texto do cartão.** Um lead, uma campanha ou um grupo com quebra de linha no nome não cria mais uma linha falsa no cartão de confirmação.
- **Copiloto em conversas longas.** Depois de 200 mensagens na mesma conversa, o Copiloto parava de enxergar o que você escrevia e a tela deixava de mostrar as mensagens novas. Agora ele lê sempre as mais recentes, no app e na conversa "Assistente" do Telegram. Na tela aparecem as mais recentes; as mais antigas continuam guardadas.
- **Confirmações do Copiloto que venceram saem da tela.** Um pedido de confirmação que ninguém respondeu ficava no painel para sempre. Agora ele some sozinho quando vence (15 minutos no Copiloto, 30 nas sugestões do Telegram), e quem tocar em Confirmar depois disso lê "Essa confirmação venceu; peça de novo ao Copiloto", no app e no Telegram.
- **Recusa do Copiloto em português.** Quando uma ação não pode mais ser confirmada (a configuração mudou, o grupo não existe mais, você perdeu a permissão), o painel mostra o motivo em vez de um erro técnico do servidor. Uma falha ao cancelar também passa a aparecer.
- **Resposta cortada avisa que foi cortada.** Quando a resposta do Copiloto para no meio por ser longa demais, ela termina com um aviso para você pedir a continuação. Se o corte acontece no meio de uma ação, a ação não é feita e o aviso diz o que fazer (pedir em partes menores ou usar a tela). As respostas também deixam de começar com espaços em branco.
- **Copiloto não publica em grupo que não aceita mais envio.** Se o número saiu do grupo, ou se os grupos foram desligados nele, depois de o Copiloto propor a mensagem, a confirmação agora é recusada. Antes, a mensagem aparecia como enviada.
- **Copiloto respeita "só os próprios leads".** Quando um gerente ou administrador está configurado para editar só os próprios leads, o Copiloto também recusa alterar ou mover o lead de um colega, como a tela já fazia. Para atendentes nada muda.
- **Botões de tarefa do Telegram seguem a mesma permissão da tela.** "Concluir" e "Adiar" agora são recusados para quem não pode editar tarefas e para gerente ou administrador configurado para editar só as próprias, quando a tarefa é de um colega ou está sem responsável. Antes, o botão de um cartão antigo ainda funcionava.

### O Copiloto lê o conhecimento inteiro

- **O Copiloto enxerga o fim dos textos do Atendente IA.** Ele lia só os primeiros 6.000 caracteres da persona e do conhecimento. Como os acréscimos entram no fim, podia responder que um aviso ainda não tinha sido aplicado quando já estava lá. Agora lê o texto inteiro até 20.000 caracteres e, acima disso, o começo e o fim, sabendo que não viu tudo.
- **Texto grande demais não é mais trocado por inteiro pelo Copiloto.** Acima de 20.000 caracteres ele recusa substituir a persona ou o conhecimento, para não apagar a parte que não leu. A troca continua possível na tela de configurações da IA.

## [0.105.1] - 2027-01-01

### Lead perdido não recebe mais o retorno que a IA tinha agendado

- **Muda para quem usa o Atendente IA com retorno automático:** quando o lead vai para uma etapa de perda, a IA não manda mais o retorno que estava agendado. Antes, um cliente já dado como perdido ainda podia receber o "e aí, conseguiu ver?" dias depois.
- **Vale também para o que já está agendado:** depois desta versão, retornos marcados em leads que hoje estão perdidos deixam de sair.
- **Lead ganho não muda:** o retorno continua saindo (cobrar o comprovante, confirmar o horário).
- **O que acontece com a tarefa:** a que a própria IA criou é cancelada, com um comentário dizendo o motivo. Se uma pessoa criou a tarefa e a entregou à IA, ela volta para a equipe com aviso no sino. O mesmo acontece quando é a própria IA que fecha o lead como perdido logo depois de combinar o retorno, ou combina o retorno com o lead já perdido. Quando é uma pessoa que marca o lead como perdido, o retorno que a IA tinha combinado é cancelado sem aviso, só com o comentário na tarefa.
- **Lead já perdido:** quando a IA combina um retorno, a tarefa nasce para a equipe, e o botão "IA executa" é recusado com o motivo.
- **Lead perdido ou arquivado enquanto a IA está escrevendo o retorno:** a mensagem não sai. O rascunho que já está na conversa continua esperando a sua decisão. Reabrir o lead não reativa o retorno encerrado.

### Mover vários leads de uma vez respeita quem pode mexer em quê

- **"Só os próprios leads" vale também no lote.** Quem só pode alterar os próprios leads não move mais, pela seleção na lista do funil, o lead de um colega. Os papéis padrão seguem como antes.
- **Lead arquivado não é movido no lote.** Restaure antes de mover.
- O aviso na tela passa a dizer quantos leads foram movidos e quantos não foram. Se nenhum foi, ele diz por quê.

## [0.105.0] - 2026-12-29

### Veja quem na equipe tem cliente esperando (chega às contas aos poucos)

As novidades deste bloco e dos três seguintes são liberadas conta por conta. Enquanto não chegam à sua, o Painel e os relatórios de antes continuam como estão.

- **Equipe agora.** Uma tela mostra, pessoa por pessoa, o que está em aberto, quem tem cliente esperando e há quanto tempo, o que parou e as tarefas atrasadas. Está em todos os planos, para contas com duas pessoas ativas ou mais. Administradores e gerentes entram por "Ver números da equipe", no topo da página Equipe.
- **O número abre a lista.** Toque em "3 esperando" e veja quem são os três. A lista usa a mesma conta do número, no mesmo instante.
- **Ficha de cada pessoa.** Recebidos, fechados, tempo de resposta e motivos de perda dos últimos 7 ou 30 dias, com impressão e planilha. Este mês e datas à escolha fazem parte de Relatórios.
- **Pelos seus campos.** Na ficha, os leads em atendimento da pessoa divididos pelos campos de seleção que a sua conta criou. Escolha até 4 campos e toque num número para abrir a lista.
- **Sem ranking.** A tabela da equipe abre em ordem alfabética e não mostra quantas mensagens cada pessoa enviou. No celular, cada pessoa aparece com três números; o resto está na ficha.
- **Cada um vê o que é seu.** Administradores e gerentes veem a equipe. Quem atende vê só a própria ficha e, quando a conta tem gente suficiente para não revelar o número de um colega, uma comparação com o meio da equipe, sem nomes nem posição.
- **O que ainda não foi medido aparece como "não medido".** Esperas, tempos de resposta e recebidos começam a contar quando a medição é ligada na sua conta. O que for refeito do histórico aparece como aproximado, e nenhum dado que falta vira zero.

### Um Painel que começa pelo que precisa de você (chega às contas aos poucos)

- **Três partes: "Precisa de você", "Hoje" e "Tendências".** No celular, cada uma é uma aba; no computador, ficam na mesma página, nessa ordem. Quem administra abre no que está travado na conta; quem atende abre no próprio dia.
- **Personalizar.** Mostre, esconda, reordene e mude o tamanho dos cartões, só para você ou como padrão da equipe. "Restaurar padrão" desfaz.
- **O que o Painel de antes mostrava continua lá.** A agenda de hoje e os próximos compromissos, as suas tarefas, o funil com os leads ativos e o valor em aberto por etapa, os leads sem contato e, para quem tem a Loja do catálogo, as vendas do mês. A atividade recente pode ser adicionada em Personalizar, e os atalhos ficam no topo, no computador.
- **Período "Hoje".** Além de 7 dias, 30 dias e este mês, nas contas com Relatórios.
- **Quem já personalizou** recebe os cartões novos pela galeria do Personalizar, que agora também lista os cartões que precisam de algo antes, com o motivo.

### Tarefas no Painel e nos Relatórios (chega às contas aos poucos)

- **Minhas tarefas.** O que está atrasado, o que vence hoje e o que vem a seguir, com o botão de concluir na própria linha.
- **Tarefas da equipe.** Para quem administra: quantas tarefas abertas, atrasadas e para hoje cada pessoa e cada agente de IA tem, e quantas estão sem responsável. A lista vem em ordem alfabética, e o número abre a tela de Tarefas já filtrada.
- **Tarefas no período.** No Painel de quem administra e em Relatórios, em Atendimento: criadas e concluídas por dia, quantas saíram no prazo e o tempo típico até concluir. Está em todos os planos.

### Relatórios no lugar da Central (chega às contas aos poucos)

- **A antiga Central passa a se chamar Relatórios e serve a qualquer ramo.** São páginas prontas de visão geral, equipe, atendimento, origem e anúncios e, para quem usa, unidades. Os links antigos continuam abrindo.
- **Monte as suas páginas.** Crie um cartão em três passos: o que medir, como dividir e como mostrar. Dá para dividir por um campo de seleção que a sua conta criou. São até 10 páginas da conta e 5 de cada pessoa, com 30 cartões à vista em cada uma.
- **A conversão é contada de outro jeito.** Agora ela responde: das pessoas que entraram no período, quantas fecharam? Nunca passa de 100%, e por isso o número pode ser diferente do que você via. Quem usava a Central recebe um aviso na página, que pode ser dispensado.
- **Leads importados não contam como contatos novos.** O período vai até 92 dias por vez; na Central ia até um ano.
- **Gráficos também em tabela, e link do período.** Os gráficos por dia ganharam "Ver em tabela". "Copiar link deste período" leva as datas fixas: quem abrir depois vê o mesmo intervalo.
- **Contas grandes.** Quando há mais leads do que dá para ler de uma vez, a tela mostra o que coube e avisa que o número é parcial, em vez de deixar de abrir.
- **Para quem já é cliente.** Contas antigas, de antes dos planos, e contas do plano Empresa vão receber Relatórios já ligado quando a novidade chegar à conta, sem custo a mais e sem precisar fazer nada, mesmo que alguém o tenha desligado no passado. O Histórico registra a mudança. Se alguém da conta ligar ou desligar Relatórios a partir desta versão, vale a escolha da conta. Nas contas em teste e dos outros planos, quem administra passa a ver Relatórios no menu, com a explicação de que ele faz parte do plano Empresa.

### O CRM fala as palavras do seu negócio (chega às contas aos poucos)

- **Matrículas, reservas, contratos ou vendas.** O Painel, a Equipe e os Relatórios usam as palavras do seu ramo, e você troca em Configurações, em "Palavras do seu negócio". Sem ramo definido, a tela diz "vendas".
- **Motivos de perda do seu ramo.** Ao marcar um lead como perdido, a lista já vem com os motivos comuns do seu ramo, e o relatório soma os iguais.

### O que muda para todas as contas nesta versão

- **Ligar Relatórios confere o plano.** O módulo faz parte do plano Empresa. Quem já o usa continua usando, e as contas de antes dos planos não têm essa conferência.
- **A exportação de leads ganhou uma coluna no fim.** `lossReasonKey` traz o motivo de perda padronizado. As colunas de antes não mudaram de lugar.
- **A API aceita o motivo de perda padronizado.** Ao mover um lead para uma etapa de perda, dá para mandar `lossReasonKey`. Um valor fora da lista é recusado com 400; quem não manda o campo não muda nada.
- **O motivo da perda também ao mover vários leads.** Mover vários leads de uma vez para uma etapa de perda agora pergunta o motivo, que vale para todos os selecionados. O MCP registra o motivo pela mesma lista da tela; o atendente IA e o Copiloto passam a fazer o mesmo quando as telas novas chegarem à conta.
- **Leads criados já como ganhos ou perdidos** entram nos números de quem é responsável.

### Webhooks e atribuição de leads

- **O evento `lead.assigned` avisa toda troca de responsável.** Ele passa a sair também quando alguém assume a conversa, aceita um repasse, devolve a conversa à IA ou desfaz a ação pelo Telegram; antes, essas trocas não avisavam as suas integrações. O evento ganhou o campo `via`, que diz por onde a troca aconteceu, para quem quiser filtrar: `app`, `rest`, `bulk`, `copilot`, `assume`, `handoff`, `handoff_reply`, `return_to_ai` ou `undo`. E a atribuição de vários leads de uma vez passa a limpar os avisos do responsável anterior, como já acontecia ao trocar um lead só.
- **Repasse respondido pelo celular fica com a pessoa certa.** Nas contas em que responder o cliente já aceita o repasse, quem passa a aceitar é o dono efetivo do número: o único responsável por ele ou, entre vários, o único que não é administrador nem gerente. O responsável atual do lead vem antes quando é um dos donos do número. Em número compartilhado, o lead fica com quem já era o responsável, em vez de ir para um administrador.

### API

- **Números da equipe pela API, pelo MCP e pelo Copiloto.** Os mesmos números das telas de Equipe, agora ou num período, em `GET /api/v1/reports/team`, no Copiloto e na ferramenta `crm_get_team_report` do MCP (a partir da versão 0.11.0 do pacote), com a mesma regra de acesso e com permissão de relatórios: a gestão vê a equipe e cada pessoa vê os próprios. Vale nas contas com os relatórios da equipe ligados.
- **Tarefas da equipe para agentes.** A mesma rota e a mesma ferramenta aceitam `view=tasks` (quem está com o quê, agora) e `view=tasks_period` (criadas, concluídas e prazo no período).
- **O que não foi medido vem dito.** A resposta traz `notMeasured` com os números que ainda não têm medição, para o agente não ler zero onde não há dado.
- **Chave que age como agente.** Para ver a equipe inteira, a chave precisa de permissão total em Relatórios; com permissão de leitura, vê só os números do próprio membro.
- **A API mostra quando o lead veio de importação.** O lead passa a trazer `importedAt` (data e hora da importação, em milissegundos) quando foi criado por importação de planilha ou de contatos do celular; nos demais, o campo não aparece.

## [0.104.0] - 2026-12-29

### A IA retoma quando quem assumiu deixa o cliente sem resposta

- **Opção nova, que vem desligada.** A conta pode escolher em quanto tempo sem resposta uma conversa assumida volta para a IA: nunca (padrão), 1 hora, 4 horas, 12 horas ou 24 horas. Quem gerencia as configurações liga, e só em conta com a IA ativada. Sem ligar, nada muda.
- **Quando conta.** Vale para conversa assumida, com a IA pausada por uma pessoa ou com repasse aceito. O prazo começa na primeira mensagem do cliente sem resposta (ou no momento de assumir, se for depois). Qualquer resposta da equipe zera; assumir de novo recomeça. Sem mensagem do cliente esperando, nada acontece.
- **Conversas antigas não voltam.** Só conta mensagem do cliente recebida depois que a opção foi ligada.
- **No vencimento** a conversa e o lead voltam para a IA como no botão "Devolver à IA", quem estava atendendo (o responsável pelo lead e o da conversa) recebe um aviso, a troca fica registrada e a IA responde o cliente. Fora do horário de atendimento, ela espera a abertura.
- **Na dúvida, a conversa fica com quem assumiu.** Ela não volta quando: o cliente pediu para falar com uma pessoa e ainda não foi respondido; há repasse esperando uma pessoa; o mesmo lead tem outra conversa sendo atendida por alguém; há uma mensagem agendada para sair (a volta fica para depois dela); o Atendente não está em "responder sozinha"; o limite de gastos ou de conversas do mês foi atingido ou o plano está inativo; a janela de 24 h (WhatsApp oficial, Instagram, Messenger) estaria fechada; há suspeita de robô; a conversa está arquivada ou o lead fechado ou arquivado; o contato pediu para não falar com a IA ou não é cliente; a pausa foi feita por agente; a mensagem sem resposta é uma que nunca iria para a IA (por exemplo, enviada por uma integração com chave de agente). Também não volta se, na hora de responder, a última mensagem do cliente já tiver mais que o prazo escolhido somado a 12 horas.
- **Transferir a conversa** para outra pessoa, ou atribuir um responsável, recomeça o prazo para ela.
- **Para quem integra:** na volta automática, o webhook `conversation.returned_to_ai` traz `source: "assume_idle"` e não traz `memberId`.
- **Na tela.** Em Configurações, no painel de conversa do Atendente IA, o cartão "Conversa assumida sem resposta" tem o seletor "Se quem assumiu não responder o cliente". Quando há uma volta marcada, a conversa mostra abaixo do cabeçalho e no menu da IA "Volta para a IA às HH:MM se ninguém responder" (com a data quando não é hoje), e o ícone da IA na lista diz o mesmo. A linha some quando o horário passa.

### API, webhooks e MCP fazem parte do Essencial

A API, os webhooks e o servidor MCP estão incluídos em todos os planos, a começar pelo Essencial. A página de preços (cartões, calculadora e tabela "Compare os planos") e o resumo de planos da página inicial foram corrigidos: antes mostravam esses recursos só a partir do Profissional. Nada muda para quem já usava: chaves de API, webhooks e conexões MCP seguem funcionando como antes.

## [0.103.0] - 2026-12-29

### Agente de fora não passa por cima de quem está atendendo (agora por cliente)

**Muda para todos (pessoas, agentes, entrada do cliente e campanhas):** quando um contato tem dois ou mais leads e um deles está com uma pessoa (ela assumiu a conversa, ou há um repasse esperando uma pessoa), esse lead passa a valer no lugar do mais recente. Conversa assumida vem antes de repasse pendente, e pausa feita por agente não conta. A próxima mensagem do cliente, a "Nova conversa" e a campanha sem lead definido caem nele. Campanha com lead definido no público continua saindo pela conversa desse lead; se a resposta cair na conversa de quem atende, ela conta como resposta da campanha do mesmo jeito. Três exceções: o lead não puxa se a conversa dele no canal da mensagem estiver arquivada; o repasse pendente não puxa se todas as conversas do lead estiverem arquivadas; e repasse pendente há mais de 7 dias deixa de puxar (conversa assumida e repasse aceito não têm prazo). Inclui o cliente em atendimento que preenche o formulário do site: o lead do formulário é criado como antes, mas a mensagem seguinte no WhatsApp cai na conversa de quem o atende. Contato com um lead só não muda.

**Lead fechado:** lead ganho, perdido ou arquivado não puxa mais a mensagem do cliente, mesmo com a conversa ainda assumida. Para o agente a recusa de envio continua valendo enquanto a conversa estiver assumida.

**Campanha e número da conversa:** com a carteira por responsável desligada, a campanha enviada a um cliente em atendimento cai na conversa da pessoa e a passa para o número da campanha (já era assim com um lead só).

**Muda só para agente conectado por chave de API** (membro de IA, ou chave que age como agente). A equipe no app, a chave que age como pessoa e o Atendente IA nativo seguem como antes:

- Criar outro lead ou um contato com o mesmo número não libera mais a escrita: enviar, mandar template ou abrir conversa é recusado (409 `human_owns_conversation`, com `heldVia: "contact"`). A busca olha os 50 leads mais recentes de cada contato e até 5 contatos com o número.
- Não troca o telefone nem o WhatsApp de um cliente atendido por outro número, nem coloca o número dele em outro contato (409 `human_owns_conversation`). Completar com o mesmo número passa.
- Não exclui nem leva a Ganho/Perdido o lead que uma pessoa atende, ou o que tem repasse esperando uma (409 `human_owns_conversation`). Lead só atribuído, sem conversa assumida, segue podendo.
- Criar lead e `/inbound/lead` continuam respondendo 201, e nota interna continua passando.

**Para qualquer chave:** `/inbound/lead` com o e-mail de um contato e o telefone de outro não grava mais o telefone no primeiro. Quando o telefone informado em `/inbound/lead` ou `/leads/create` não fica no contato, ele vira nota no lead e a resposta traz `phoneNotSaved: true`.

**Não conta como atender:** a espera da IA por resposta da equipe (v0.102.0) vale só na conversa respondida e no lead dela. Sem "Assumir" ou repasse, ela não muda onde cai a mensagem do cliente nem barra o agente em outro lead do contato.

## [0.102.0] - 2026-12-28

### A IA espera quando a equipe responde

- **Opção nova, que vem desligada.** A conta pode escolher quanto a IA espera depois que alguém da equipe responde um cliente: não esperar (padrão), 15 minutos, 30 minutos, 1 hora, 2 horas ou até alguém devolver. Ligue em **Configurações › Comportamento na conversa › Quando a equipe responde** (quem gerencia as configurações). Sem ligar, nada muda.
- **A conversa mostra a espera.** Uma linha abaixo do cabeçalho e o menu da IA dizem até quando a IA está pausada e por quê, com o botão **Voltar agora** (quem pode responder no inbox). Na lista, o ícone da IA passa a se chamar "IA pausada até …".
- **O que pausa, quando ligada:** resposta digitada no app, encaminhamento, envio de item do catálogo por uma pessoa e resposta digitada no WhatsApp do celular. A espera vale só para aquela conversa e recomeça a cada resposta. A pausa de quem assumiu a conversa nunca é encurtada.
- **O que NÃO pausa:** template enviado por uma pessoa, a primeira mensagem de "Nova conversa", envio de uma pessoa pela API (REST), pelo Telegram ou pelo Copiloto, mensagem agendada e rascunho aprovado. Também não contam saudação e ausência automáticas reconhecidas, histórico importado, eco de outro app, nota interna, grupo e contato que não é cliente.
- **Mensagem do celular que parece a do próprio sistema não pausa:** se há um envio do CRM de até 2 minutos ainda sem confirmação com o mesmo texto (ou, em anexo, o mesmo tipo), ela é tratada como eco.
- **Agente conectado por chave de API também espera:** recebe 409 `human_owns_conversation` com `humanReplied: true` e `heldUntil` e não consegue escrever, pausar, retomar ou arquivar a conversa nesse intervalo. Vale também quando o próprio agente tinha pausado a IA antes: passado o prazo da pessoa, a pausa dele volta a ser como era. `GET /conversations/ai-state` ganhou o campo `pauseSource`.
- **Retomar a IA por `ai-pause` ou pelo botão de retomar,** com a espera ligada, passa a registrar a retomada: mensagem do celular anterior a ela, entregue depois, não pausa de novo.
- **A IA volta quando o prazo vence.** Se a última mensagem do cliente ficou sem resposta por causa da espera, a IA a retoma no vencimento, pelo caminho de sempre (rascunho no modo sugestão, tetos, anti-robô, opt-out). Fora do horário de atendimento, ela espera a abertura. Desligar a opção não interrompe isso nas esperas que já estão valendo.
- **Quando a mensagem NÃO é retomada:** com "até alguém devolver"; se ela tem mais de 12 horas (ou o atendimento só abre depois disso); se a última mensagem é uma que nunca iria à IA (um "sim" de confirmação de presença, por exemplo), mesmo que haja uma pergunta antes; e se chegou uma resposta da equipe depois dela. Uma mensagem do celular digitada antes da pergunta, mas recebida pelo sistema depois, também conta como resposta.
- **"Voltar agora"** encerra a espera de uma conversa e devolve à IA o cliente que estava sem resposta; se a IA não puder responder (opt-out, repasse pendente, janela de 24 h, mensagem antiga), a tela diz o motivo. Não desfaz "Assumir", repasse nem pausa feita por outra pessoa ou agente.
- **Follow-up da IA que cairia durante uma espera com prazo** é adiado para o vencimento, em vez de virar tarefa da equipe.

### Atendente IA: duração da sessão e quem confirma o pedido

- **Dizer quanto dura a sessão não trava mais a resposta.** Frases como "a sessão dura de 45 min a 1 h" eram lidas como horário inventado (1h da madrugada) e trocadas por um texto genérico. Agora duração é duração; horário que não foi oferecido continua barrado.
- **Dizer quem confirma o pedido também não.** "Seu pedido de terça às 10h aguarda o OK do Davi" era tratado como promessa de atendimento com aquela pessoa. Agora passa. Prometer atendimento com um profissional que não foi oferecido continua barrado.

### Agenda: sala dividida só pelo mesmo grupo e grupo em salas diferentes

- **Sala só para o mesmo grupo.** Em Configurações → Agenda, uma sala para duas ou mais pessoas ganhou a opção "Só pessoas do mesmo grupo dividem". Um casal usa junto; dois clientes que não se conhecem nunca são marcados juntos ali, nem pela equipe.
- **Grupo que não cabe junto.** No serviço, a opção "Grupo pode ficar em salas diferentes" faz a busca e a IA oferecerem também os horários em que cada pessoa fica em uma sala. Se couberem juntos, ficam juntos, e cada horário diz qual é o caso.
- **A IA conta antes.** A oferta para um grupo informa se todos ficam na mesma sala. Se a sala lotar antes da resposta do cliente, o pedido não separa o grupo sem avisar.
- **Nada muda sozinho.** As duas opções vêm desligadas e os horários já marcados ficam como estão.

### Agenda: cliente da casa e prazo do sinal

- **A vaga não fica presa por quem não paga o sinal.** Em **Configurações › Agenda › Geral** você pode definir por quantos minutos um pedido feito pela IA segura a vaga (de 5 a 720). Se o cliente não enviar uma imagem ou um arquivo na conversa até lá, a vaga volta a ficar livre e a equipe é avisada. Vale só para pessoa nova: horário marcado pela equipe não entra. Vem **desligado**.
- **Comprovante que chega segura a vaga e avisa a equipe na hora.** Vale também o que foi enviado até 15 minutos antes do pedido. Quem confere se é mesmo um pagamento continua sendo a equipe: escrever "paguei" não segura a vaga.
- **Aprovar sem comprovante pede confirmação.** A fila de pendências e o painel do horário mostram se o comprovante foi recebido, não foi recebido ou chegou depois do prazo. Neste último caso nada é remarcado sozinho: a tela pede para responder ao cliente e marcar de novo.
- **Cliente da casa.** Quem já foi atendido não paga sinal: conta um atendimento concluído ou a marca **Cliente da casa** na ficha do contato. Se você ligar **Aceitar a palavra do cliente**, a IA pergunta se a pessoa já veio e marca sozinha quem disser que sim.
- **Lembrete opcional ao cliente** antes do fim do prazo, para quem já ligou o aviso automático ao cliente.

### Agenda: uso no dia a dia

- **Marcação rápida.** Com a opção ligada em **Configurações › Agenda › Geral**, tocar num horário vazio da grade abre uma folha curta: nome, de 1 a 4 pessoas, sinal pago e observação. Basta o nome. Serve também para quem chegou na porta: horário que já passou ou fora do expediente mostra o aviso e marca com mais um toque. Sala cheia continua sem forçar. Vem **desligada**.
- **Quem ficou sem contato.** Se o nome completo for de um contato só, o horário já nasce ligado a ele. Os outros aparecem em **Pendências**, com a sugestão para ligar em um toque. Assim a IA não marca a mesma pessoa duas vezes.
- **Sinal pago.** Registre o valor recebido ao marcar ou depois, no painel do horário. Ele aparece no bloco da grade e segue junto se o horário for remarcado.
- **Três salas no celular.** A grade do dia ganhou **Todas**, que mostra as duas ou três salas lado a lado.
- **Quem acessa e quem é avisado.** O novo cartão **Acesso da equipe** mostra o que cada pessoa pode fazer na Agenda e deixa escolher quem recebe os pedidos para aprovar. Sem escolha, continuam todos.
- **Perfil "Só agenda".** Ao convidar alguém, um botão dá acesso à Agenda e à consulta de contatos, sem conversas, leads, tarefas nem relatórios. Essa pessoa entra direto na Agenda e não vê o Painel. Para quem já usa o app nada muda.

### Agenda: trazer os horários da agenda antiga

- **Importação assistida.** Quem troca de agenda pode pedir à equipe do HNBCRM para trazer os horários já marcados, com nome, sinal pago, observação e períodos fechados. A importação é simulada antes, não avisa ninguém e nunca passa da capacidade: o que não couber vem numa lista para conferir.

### Comunidade

- **Regras do projeto por escrito.** O repositório ganhou o `GOVERNANCE.md` (quem decide hoje, o que o projeto se compromete a manter livre sob a licença MIT e como uma mudança de licença, de preço ou de comportamento do atendimento seria avisada antes, sem valer para trás) e o `TRADEMARK.md` (como pedimos que o nome e o logo sejam usados). Titularidade e registro da marca continuam em definição.
- **Como contribuir.** O `CONTRIBUTING.md` passa a pedir a assinatura dos commits (`git commit -s`, DCO), explica a política para contribuição feita com IA (uma pessoa responde pela mudança e o uso relevante é dito na descrição do PR), pede PR em rascunho cedo para trabalho grande, proíbe dado real de cliente em issue, PR ou discussão e diz que tempo de resposta esperar.
- **Código de conduta.** O `CODE_OF_CONDUCT.md` passa a dizer quem recebe as denúncias hoje (o mantenedor, que é uma pessoa só) e que ainda não existe um contato externo.

### Documentação

- **Guia de autohospedagem em servidor próprio.** `docs/SELF-HOSTING.pt-BR.md` (e `docs/SELF-HOSTING.md`, em inglês) mostra como rodar o HNBCRM fora do Convex Cloud e da Vercel: backend open source do Convex em Docker, frontend estático e Caddy com TLS, com os arquivos em `docker/selfhost/`. O caminho foi executado de ponta a ponta em uma máquina local (subir, publicar as funções, construir o frontend, criar conta e organização, backup e restauração); ainda não foi executado em uma VPS com domínio e TLS, e e-mail, WhatsApp e IA não foram testados nesse formato. O guia traz a lista do que foi e do que não foi testado e as lacunas do código para esse uso.

### Caixa de entrada

- **Assumir conversa sem a IA nativa.** Com a IA do HNBCRM desligada (ou sem atendente no canal), a conversa de cliente passa a ter o botão "Assumir conversa" no cabeçalho. É o que impede um agente de IA de fora, ligado por chave de API, de escrever ao cliente enquanto você atende. Depois de assumida, o cabeçalho mostra quem assumiu e oferece "Liberar para a IA". No celular o controle é só o ícone. Quando o mesmo cliente está assumido em outra conversa, o cabeçalho diz isso, e liberar uma delas avisa que a outra continua assumida.
- **Nome longo não empurra mais os botões.** O nome do contato trunca e o menu ⋮ e o microfone ficam dentro da tela.

## [0.101.0] - 2026-12-27

### Segurança

- **Respostas parciais de formulário só para a empresa dona.** O servidor passa a conferir se o formulário é da empresa de quem está consultando antes de mostrar respostas parciais e a taxa de conversão. Antes, um usuário de outra empresa que tivesse o identificador interno do formulário conseguia lê-las. Com a carteira por responsável ligada, o corretor restrito também deixa de ver as respostas parciais, como já acontecia com as completas.

### Cobrança

- **Plano pago por fora da assinatura.** A equipe do HNBCRM passa a registrar até quando está pago o plano de uma conta que pagou por cobrança avulsa e recebe um lembrete 30 dias antes, 7 dias antes e no dia da renovação. Quando a data passa, nada é cortado e o cliente não recebe aviso automático.

### Agente de fora não passa por cima de quem está atendendo

- **Aceitar ou recusar um repasse passa a ser decisão de pessoa.** Um agente conectado por chave de API conseguia aceitar o próprio pedido de ajuda, e a auditoria registrava o ato como se fosse de uma pessoa. Agora a API recusa (403 `human_ack_required`) e o repasse continua esperando a equipe. Continua valendo o caso em que alguém passa a conversa para um agente de IA: esse agente pode aceitar ou recusar o que foi dirigido a ele.
- **Com um repasse pendente, o agente de fora não escreve ao cliente.** Entre o pedido de ajuda e o aceite, um agente conectado por chave de API ainda conseguia mandar mensagem. Agora recebe 409 `human_owns_conversation` com `handoffPending: true`. Notas internas continuam liberadas, e nada muda para a equipe nem para o Atendente IA.
- **Agente de fora não tira o lead de uma pessoa.** Bastava o agente atribuir o lead a si mesmo para voltar a escrever numa conversa que alguém tinha assumido. Agora a API recusa (409 `human_owns_conversation`) mudar ou tirar o responsável de um lead que está com uma pessoa. Lead sem responsável, do próprio agente ou de outra IA continua livre, e a equipe reatribui como sempre.
- **A auditoria mostra quem resolveu o repasse de verdade.** Aceite ou recusa feita por um membro de IA aparece como IA no registro e na linha do tempo do lead.
- **As recusas de guarda dizem o próximo passo.** Opt-out, conversa com uma pessoa, repasse pendente, contato que não é cliente, Atendente IA ativo, janela fechada, teto de envio e ato só de pessoa trazem `nextStep`, o texto que antes só aparecia pelo MCP. Nenhum campo saiu nem mudou de nome.
- **Vale para todas as conversas do lead.** Com uma pessoa atendendo o cliente em um canal, o agente não escreve a ele por outro canal ou número do mesmo lead. Ele também não arquiva a conversa da pessoa. Se a pessoa responsável saiu da equipe ou está inativa, ela deixa de contar como quem está atendendo.
- **Recusar um repasse não religa a IA por conta própria.** Quando um agente de IA recusa o que foi dirigido a ele, a pausa que uma pessoa pôs na conversa continua. A recusa feita por uma pessoa segue devolvendo a conversa à IA.
- **O que muda para quem usa a API com chave de agente:**
  - `POST /handoffs/accept` e `/handoffs/reject` de um repasse que não foi dirigido ao agente por outra pessoa ou agente: antes 200, agora 403 `human_ack_required`.
  - `POST /conversations/send` e `/conversations/send-template` com repasse esperando uma pessoa: antes 201, agora 409 `human_owns_conversation` com `handoffPending: true`. Também 409, sem `handoffPending`, em qualquer conversa do lead quando uma pessoa atende outra conversa dele. Nota interna continua 201.
  - `POST /leads/assign` num lead que está com outra pessoa ativa: antes 200, agora 409 `human_owns_conversation`.
  - `POST /handoffs/accept` de um repasse dirigido ao agente, num lead que está com uma pessoa: antes 200, agora 409 `human_owns_conversation`. Continua 200 quando quem repassou é a responsável pelo lead ou uma pessoa que pode editá-lo, se o responsável não mudou desde o pedido.
  - `POST /conversations/start`: antes 201, agora 409 `human_owns_conversation` em dois casos. Com mensagem, quando uma pessoa já atende o mesmo lead em outro canal ou há repasse esperando uma pessoa. Sem mensagem, quando a chamada trocaria o número ou desarquivaria uma conversa que uma pessoa assumiu ou que tem repasse esperando uma pessoa.
  - `POST /conversations/archive` numa conversa que uma pessoa assumiu: antes 200, agora 409 `human_owns_conversation`. Desarquivar com repasse esperando uma pessoa também.
- **Avise o cliente antes de pedir o repasse.** Depois do pedido, a mensagem do agente ao cliente é recusada até uma pessoa aceitar ou recusar. Nota interna continua funcionando.

## [0.100.0] - 2026-12-25

### Quem pode ligar o catálogo agora se decide no painel da plataforma

- **Liberação pelo painel.** A equipe do HNBCRM passa a escolher, no painel de administração, quem pode ligar o módulo Produtos e serviços: ninguém, só as empresas escolhidas (como era até aqui) ou todas as empresas. Cada empresa também pode ser liberada ou bloqueada à parte.
- **Continua opcional.** Mesmo liberado, o módulo só liga quando o administrador da conta ativa em Configurações → Produtos e serviços. Para quem não liga, nada muda.
- **Ninguém é desligado.** Fechar a liberação ou bloquear uma empresa só impede ligar de novo; quem já usa o catálogo continua usando.
- **Aviso ao desligar.** Se a empresa não puder religar o catálogo sozinha, a tela avisa antes de desligar e, depois, mostra que o catálogo não está disponível, em vez de uma mensagem de falta de permissão.
- **Uso por funcionalidade.** O painel de administração passa a contar as empresas com o catálogo ligado.

## [0.99.0] - 2026-12-23

### Catálogo de produtos e serviços (módulo opcional, liberado conta a conta)

- **Para quem é e como ligar.** O catálogo é um módulo novo e opcional para imobiliárias, clínicas e prestadores de serviço e lojas. Nesta versão ele é liberado conta a conta pela equipe do HNBCRM; depois de liberado, o administrador da conta liga em Configurações → Produtos e serviços. Para quem não liga, nada muda no sistema.
- **Catálogo e Agenda juntos no Atendente IA.** Com os dois módulos ligados, respostas como "Separei estas opções para você" ou "a Kitnet está reservada" não são mais trocadas por "Vou confirmar os horários com a equipe". Promessa de horário sem agendamento continua barrada.
- **O Atendente IA não confirma preço errado.** Quando o cliente cita um valor ("vi por R$ 99, confirma?") que não é o do cadastro, a resposta não começa mais com "Sim, confirmo": o atendente informa o preço de agora e avisa que o valor citado não confere. Também deixa de repetir a mesma busca quando não acha nada, e só fala em promoção quando ela está no cadastro do item.
- **O Atendente IA responde melhor sobre taxas, promoções e alternativas.** Condomínio, sinal e outras taxas do cadastro saem com o valor certo também em espanhol e inglês. O atendente informa o preço anterior de um item em promoção, não trata a proposta do cliente como preço errado, oferece primeiro o que está livre, mostra uma amostra quando perguntam o que vocês têm e deixa a pergunta final depois das fotos.
- **O pedido só vai para a equipe quando o cliente fecha.** O sistema não passa mais um pedido adiante só porque o atendente disse que estava fechado: sem o cliente confirmar, o atendente pergunta. Item que ficou em dúvida vai escrito no repasse, pedido já enviado não reabre quando o cliente repete "pode fechar", e nada é repassado se alguém pausou ou assumiu a conversa. Depois que o pedido vai para a equipe, o cliente sempre recebe uma resposta, mesmo se a IA falhar no meio. Para clientes em espanhol e inglês, os rótulos do pedido e do preço saem no idioma deles.
- **Catálogo para agentes de IA (MCP 0.10.0).** Nove ferramentas novas: buscar e ler itens, ver os campos do ramo, cadastrar, alterar, mudar a disponibilidade, atualizar até 100 de uma vez (com prévia), arquivar e sinalizar um problema. O servidor passa de 117 para 126 ferramentas.
- **Em espanhol e inglês.** As telas do catálogo, os avisos e as mensagens de erro fixas acompanham o idioma escolhido. O que vai para o cliente (legendas e lista de produtos) continua em português, menos o resumo do pedido no atendente IA.
- **Pedidos respeitam a Carteira por responsável.** Com a carteira ligada, o atendente restrito só vê, conclui e separa os pedidos de clientes da carteira dele (lista, detalhe, cartão da conversa, fichas do lead e do contato) e só envia produtos nas conversas dele. Os números de vendas da loja inteira ficam para administrador e gerente.
- **Produtos e serviços.** O catálogo serve também para quem vende serviço. O menu se chama "Produtos e serviços" e cada item pode ser marcado como **Produto** ou **Serviço**. O preço pode ser **fixo**, **"A partir de"** um valor ou **"Sob consulta"**, que não pede preço nenhum (consórcio, seguro, orçamento, projeto). O cliente nunca vê "R$ 0,00": vê "Valor sob consulta" ou "A partir de R$ 49,90", na resposta do atendente IA, na legenda da foto e no envio da equipe. Num item sob consulta, o atendente não fala em valor: pergunta o que a equipe precisa saber e passa a conversa para ela. No pedido, os itens sem preço fixo aparecem como "a combinar" e ficam fora do total. A lista ganha a etiqueta "Serviço", o filtro "Tipo" e a ordem por preço deixa o sob consulta no fim. Na planilha, a coluna "Produto ou serviço" marca o tipo, e a coluna Preço aceita "Sob consulta" (ou "A combinar") e "A partir de 49,90". O que já estava cadastrado continua como produto com preço fixo.
- **Filtro por etiqueta.** Os filtros da tela do catálogo ganham "Etiqueta": escolha uma etiqueta (como "Promoção" ou "Queima de estoque") para ver só os produtos marcados com ela, ou "Sem etiqueta" para achar o que ainda não foi marcado. Cada etiqueta aparece com a quantidade de produtos, e maiúsculas e acentos não importam ("Promoção" e "promocao" são a mesma). O filtro fica no endereço da página e também vale na exportação.
- **Enviar produtos pela conversa.** Com o catálogo ligado, o chat ganha o botão "Enviar produtos", ao lado do clipe. Busque por nome, marca, código ou código externo, marque até 10 produtos (e a cor ou o tamanho, quando houver) e revise antes de enviar. O cliente recebe a mensagem de abertura (se você escrever uma), uma foto por produto com nome e preço tirados do cadastro, no mesmo formato do atendente IA, e os produtos sem foto juntos numa lista. As mensagens saem uma a uma, no ritmo normal do canal.
- **Vendido por envio da equipe.** A aba Pedidos ganha o cartão "Vendido por envio da equipe": quando um pedido é concluído com um produto que a equipe enviou pela conversa nos 7 dias anteriores, a venda desse item conta ali. Se a IA já tinha oferecido o mesmo produto, ele continua contando para a IA, para o mesmo item não entrar em duas contas. Só entra venda registrada como pedido concluído.
- **Código no sistema externo.** Cada produto pode guardar o código que ele tem em outro sistema (ERP, loja virtual), para manter os dois ligados em importações e futuras sincronizações. O campo aparece no cadastro do produto, na exportação e na importação (coluna "Código externo"; numa planilha que já tem "id" ou "código", a coluna "sku" também é lida como código externo). O mesmo código não pode ficar em dois produtos: a importação aponta a linha e o produto que já usa o código. A busca da tela do catálogo acha o produto pelo código externo; o atendente não usa esse código.
- **Perfil dos produtos.** Nova aba "Perfil" no Catálogo: cada empresa define as características que descrevem o que vende (ex.: Ocasião: dia, noite, academia; Família olfativa; Tipo de pele; Porte), com sinônimos ("balada" vale como "noite"). Vale para qualquer segmento; há modelos prontos de perfumaria, cosméticos, moda e petshop para começar, e o sistema sugere características a partir dos atributos que os produtos já têm.
- **Perfil em cada produto e em massa.** No produto, o perfil se marca tocando nos valores. Nos selecionados, "Definir característica" marca vários de uma vez e "Gerar perfil com IA" lê nome e descrição e sugere os valores: você confere, ajusta e só então grava. O filtro "Sem perfil" mostra o que falta.
- **A busca do catálogo entende as características.** Procurar "amadeirado" acha os produtos com esse valor no perfil, também na busca do atendente.
- **O Atendente IA recomenda pelo perfil.** Quando a cliente descreve o que quer ("um perfume amadeirado pra noite", "algo pra pele oleosa") em vez de dizer o nome do produto, o atendente pede ao sistema os produtos com aquele perfil. O sistema escolhe e diz o motivo de cada um ("Ocasião: noite · Família: amadeirado"); a IA só apresenta e justifica com esse motivo, sem inventar característica, e o preço continua vindo do cadastro. Funciona com as características que a sua empresa criou.
- **Combinações por característica.** Uma regra pode valer para um perfil ("quando for Ocasião: noite, oferecer…"), além das palavras do nome.
- **Quanto a recomendação vende.** A aba Pedidos mostra o que foi vendido em itens que entraram depois de recomendados pelo perfil ou oferecidos por uma combinação.
- **Pedidos e vendas.** Nova aba "Pedidos" no Catálogo mostra quanto o atendimento vendeu: vendas no período (hoje, 7 dias, este mês, mês passado), pedidos vendidos, ticket médio, conversão e os mais vendidos. A lista separa os pedidos em vendidos, com a equipe, em montagem, abandonados (parados há 24 h) e descartados. Cada pedido abre com os itens, as fotos, os preços da hora da compra e a **lista de separação**: marque item por item (a equipe toda vê quem separou e quando), copie a lista para o WhatsApp ou imprima.
- **Concluir é venda confirmada.** Ao concluir um pedido (na conversa ou na aba Pedidos), a opção "Marcar o lead como ganho" já vem marcada e leva o lead para a etapa de ganho do funil com o total do pedido como valor.
- **Pedidos na ficha do cliente e no Painel.** A ficha do lead e a do contato mostram os pedidos daquele cliente e quanto ele já comprou; o Painel ganha o cartão "Vendas pelo catálogo este mês". Os valores aparecem para quem tem acesso a relatórios.
- **Exportar o catálogo para planilha.** Em Catálogo → Exportar (e em Configurações → Dados), administradores e gerentes baixam os produtos em Excel ou CSV, com filtros (categoria, marca, disponibilidade, visibilidade, cadastro incompleto, faixa de preço, busca ou só os selecionados) e colunas à escolha. Os cabeçalhos são os que a importação do próprio catálogo já entende: dá para ajustar preços e textos no Excel e importar de volta.
- **Importar com modos prontos, campos à escolha e desfazer.** Na importação do catálogo, quatro modos em um clique ("Atualizar e adicionar", "Só atualizar preços e disponibilidade", "Sincronizar com a planilha" e "Só adicionar produtos novos") e a opção de escolher exatamente quais campos a importação pode alterar nos produtos que já existem. Os produtos novos entram escondidos até você revisar, para o atendente não oferecer o que acabou de chegar. A conferência avisa quando um preço muda mais que o limite escolhido (padrão 30%) e pede confirmação, para pegar erro de vírgula. Há planilha modelo para baixar e a lista de importações recentes, com **Desfazer**: os produtos criados saem, os alterados voltam ao que eram e o que foi editado depois fica como está. As últimas escolhas ficam lembradas.
- **Importar produtos com mais controle.** Ao importar a planilha do catálogo dá para escolher o que fazer com os produtos que já existem (atualizar ou só criar os novos), com a célula vazia (manter ou apagar o que está no sistema) e com os produtos que ficaram fora da planilha (não mexer, esconder do atendimento ou marcar como indisponível; nunca excluir). A conferência mostra o que muda, com os preços de antes e depois, e o sistema guarda uma cópia dos produtos antes de gravar. A planilha exportada volta inteira, inclusive variações com preço próprio. Campo obrigatório já preenchido não é apagado por uma edição parcial (API, atualização em lote ou planilha com "célula vazia apaga"): a linha da planilha é recusada inteira e aparece na conferência.
- **Base do catálogo no sistema.** Cada organização pode ligar o módulo e guardar produtos com preço, variações, apelidos, etiquetas e atributos livres, com busca que ignora acentos e importação em lote com prévia.
- **Catálogo para qualquer ramo.** Além dos campos de sempre, cada empresa cria os campos do seu negócio (metragem, dormitórios, duração do serviço, o que for), com tipo, unidade e obrigatoriedade, e pode começar de um modelo pronto. Você escolhe quais campos a IA pode usar para filtrar e responder.
- **Itens da equipe e da gestão.** Cada item fica visível para a equipe ou só para a gestão (administrador e gerente); quem é dono pode editar o próprio. Item da gestão não vai para o atendente IA nem para webhooks, e a auditoria só mostra a quem vê o item.
- **Disponibilidade em um toque.** Marque um produto como disponível, reservado, indisponível ou sob encomenda direto na lista, com quantidade e observação. Cada mudança fica no histórico do item.
- **Sinalizar um item.** Quem vê um produto pode sinalizar um problema (preço errado, foto ruim, falta de estoque). O responsável recebe um aviso no sino e no Telegram e resolve quando corrigir.
- **Preço com data.** Programe a mudança de preço para um dia e hora (até 5 por produto). Na hora marcada, o atendente e a tela passam a usar o novo valor.
- **Extensão Loja.** Pedidos, recomendação pelo perfil, combinações e a aba Pedidos formam a Loja, que você liga ou desliga nas configurações do catálogo. Ela começa desligada.
- **API e webhooks do catálogo.** Sistemas externos cadastram, atualizam, arquivam e sinalizam produtos pela API, e recebem os eventos `catalog.item.*` (criado, alterado, disponibilidade) no webhook. A importação por planilha manda um aviso resumido por lote. Gravações simultâneas são repetidas pelo sistema e, se ainda assim não passarem, a API responde 503 ("tente de novo") em vez de um erro interno.
- **Tela do catálogo.** Menu "Produtos e serviços" (quando o módulo está ligado em Configurações): busca, cadastro, edição, exclusão e importação de CSV ou Excel com conferência antes de gravar. 
- **O Atendente IA consulta o catálogo.** Com o módulo ligado, o sistema procura os produtos citados, e é o sistema (não a IA) que escreve o preço. Resposta com valor digitado pela IA é refeita e, se insistir, vai para a equipe.
- **A busca entende erro de digitação** ("esmlate" acha esmalte) e põe o tipo do produto e os disponíveis primeiro. Também acha singular e plural ("consulta" e "consultas").
- **Mais opções na resposta.** A IA mostra até 8 produtos parecidos e avisa quando há outros.
- **Pedido salvo na conversa.** O sistema guarda os itens, o atendente só acrescenta ou tira, e a equipe vê o total ao lado da conversa, com Concluir e Descartar.
- **Produtos que combinam.** Regras do tipo "quem leva cera, oferecer lenço e gel": o sistema escolhe produtos disponíveis e o atendente oferece.
- **Fotos pela tela.** Envie fotos da câmera ou da galeria, escolha a principal, mude a ordem e remova. Arquivo enviado que não é imagem é descartado.
- **Tela do catálogo mais prática.** Preço, disponibilidade e visibilidade mudam direto na lista; filtros; alterações em vários produtos de uma vez, com reajuste de preço em %; organização de categorias e marcas. Aba "Integrações" anuncia o que vem depois.
- **Total do pedido.** O atendente monta o pedido e o sistema multiplica e soma com os preços do catálogo; o mesmo resumo vai no chamado para a equipe. Frete e descontos ficam de fora.
- **Fechamento do pedido mais seguro.** Quando o atendente diz ao cliente que o pedido foi fechado ou passado para a equipe, o chamado é aberto de fato, com o resumo. O cliente vê o pedido atualizado a cada mudança, e produto com tamanhos de preços diferentes sai "a partir de" o menor preço, ou com o preço do tamanho escolhido.
- **Foto do produto.** Quando o cliente pede para ver, o atendente envia até 4 fotos do catálogo, com nome e preço na legenda.
- **Respostas em balões.** Com o catálogo ligado, a resposta sai curta, em mensagens separadas, com até 5 produtos na lista.
- **Respostas mais claras.** O preço não se repete na mesma frase, produtos de mesmo nome aparecem com a marca ou as variações e cadastros idênticos são mostrados uma vez.
- **Registro do que foi respondido.** Cada resposta guarda os produtos e preços que o sistema escreveu, ou o motivo de ter barrado.

## [0.98.0] - 2026-12-21

### Filtro por responsável sem quem saiu por engano

- **Membro removido some dos filtros quando não tem mais nada:** no funil ("Todos responsáveis"), nas tarefas, na agenda, no público da campanha e no filtro salvo, quem foi removido da equipe só aparece no filtro de responsável se ainda tiver leads, tarefas ou eventos ali, ou se já for o filtro escolhido. Quem foi convidado por engano e removido em seguida não fica mais na lista para sempre, e os leads que ficaram com quem saiu continuam fáceis de achar.
- **Tarefas:** o filtro de responsável passa a marcar quem saiu como "(removido)", como nas outras telas.
- **Convite feito por engano (operação de suporte):** a equipe do HNBCRM agora consegue desfazer de vez o vínculo de uma pessoa convidada para a empresa errada e removida, sem apagar a conta dela nem o acesso a outras empresas. Só vale para quem não chegou a atender, receber lead, tarefa ou mensagem; o histórico de auditoria fica. Operação: `opsMemberPurge:internalPurgeMistakenMember` (dry run primeiro).

## [0.97.3] - 2026-12-20

### Menu da etapa funciona no iPhone

- **Menu da etapa no celular:** no funil, o menu de uma coluna agora abre como folha de baixo para cima no celular. Antes, no iPhone, tocar no campo de dias do aviso "sem contato" (ou no nome da etapa) fazia o menu sumir e a página rolar, sem deixar digitar.

## [0.97.2] - 2026-12-20

### Redefinição de senha e sessão mais seguras

- **Código de redefinição só vale para quem pediu:** o código que chega por e-mail em "Esqueci a senha" agora só troca a senha da conta que o pediu. Antes, em condições específicas, ele podia ser aceito para outra conta. Para quem usa a redefinição normalmente, nada muda.
- **Renovação de sessão reforçada:** o servidor confere melhor os dados de sessão que o navegador envia para continuar conectado. Ninguém precisa entrar de novo.
- **Conta travada responde na hora:** depois de muitas senhas erradas seguidas, a conta continua travada por um tempo, como antes, e a resposta agora vem sem fazer o servidor conferir a senha à toa.
- **Limite de tamanho de senha:** senhas com mais de 1.024 caracteres são recusadas no login, no cadastro e na troca de senha.

## [0.97.1] - 2026-12-20

### Entrar com senha voltou a funcionar

- Desde a tarde de 20/12, entrar com e-mail e senha dava "Não foi possível entrar" mesmo com a senha certa. Criar conta e trocar a senha pelo código do e-mail falhavam do mesmo jeito.
- A conferência da senha passou a rodar numa parte do servidor mais rápida. Ninguém precisa trocar de senha: as senhas já cadastradas continuam valendo, e o limite de tentativas erradas continua o mesmo.

## [0.97.0] - 2026-12-20

### Acabamento das telas de "sem contato"

- **Funil no computador:** o filtro novo agora diz o que filtra ("Sem contato nosso há 7+ dias"), em vez de só "Qualquer prazo".
- **Sem confusão de nomes:** lead sem contato cadastrado aparece como "Sem contato vinculado" no cartão do funil, no resumo do público da campanha e ao criar um lead, para não confundir com "sem contato há N dias".
- **Celular:** no público da campanha, o número de dias e a palavra "dias" ficam juntos; no painel, os cartões de números mostram o nome e o valor inteiros.

### API e MCP: filtro "sem contato nosso há N dias" nos leads

- API: `GET /api/v1/leads?noTeamContactForDays=N` (1 a 365) lista os leads ativos de etapas abertas sem mensagem da equipe (pessoa ou IA) há pelo menos N dias, incluindo clientes que escreveram e nunca foram respondidos. Exige `boardId` ou `stageId`, devolve uma única página com teto (50 por etapa, 200 no total; `truncated` avisa o corte; `readCapped` avisa que a leitura em si não cobriu tudo, no caso de corretor com carteira muito grande ou funil com mais de 30 etapas abertas) e não combina com `cursor`, `updatedSince`, `assignedTo` nem `contactId`.
- API: o lead passa a documentar os carimbos `lastCustomerMessageAt`, `lastHumanMessageAt`, `lastAiMessageAt`, `lastTeamContactAt` e `lastAutomatedMessageAt` (OpenAPI e llms.txt). Os webhooks de lead continuam com o payload mínimo, sem esses campos.
- MCP 0.9.0: `crm_list_leads` ganha `noTeamContactForDays`; a resposta traz `truncated` e `readCapped` nesse modo.
- Funil: filtro "Sem contato nosso há N dias" (3, 7, 15, 30 ou outro prazo), guardado na URL, mostra só os leads sem mensagem da equipe há esse tempo (inclui cliente que escreveu e ninguém respondeu). Corretor com carteira vê só os dele.
- Funil (backend): nova consulta `leads.getLeadsWithoutTeamContact` para o chip do funil; `getLeads` não mudou.

### Requer atenção: aba "Sem contato"

- Requer atenção ganha a aba "Sem contato": leads em etapas com aviso ligado que estão sem contato da equipe há X dias.
- O aviso é ligado por etapa (de 1 a 365 dias) e vem desligado. Etapas de ganho e de perda nunca entram. Cliente que escreveu e ninguém respondeu entra, contando da mensagem dele; lead sem nenhuma mensagem (criado à mão ou importado) não entra.
- Corretor com carteira vê só os leads da carteira dele.

### Campanhas: público "sem contato há N dias"

- Campanhas: filtro 'sem contato há pelo menos N dias' (conta a última mensagem do cliente ou da equipe)
- Campanhas: não dá mais para mudar o início agendado enquanto a lista do público "sem contato há N dias" está sendo montada, para o corte não variar entre os lotes.
- API: a prévia de público (`/campaigns/preview-audience`) aceita `scheduleStartAt`, o início agendado do rascunho, para o filtro "sem contato há N dias" usar a mesma referência do lançamento.

### O cartão do funil mostra o último contato de verdade

- O cartão do funil conta os dias desde o último contato de verdade (mensagem do cliente ou da equipe) e mostra quem falou por último.

### O CRM passa a registrar no lead quando foi o último contato

- Cada lead agora guarda, separadamente, quando o cliente escreveu pela última vez, quando alguém da equipe falou com ele e quando a IA respondeu. Mensagens automáticas (campanha, boas-vindas, lembretes e avisos da agenda, resposta automática do WhatsApp Business) ficam registradas à parte e não contam como contato da equipe.
- Notas internas, rascunhos da IA ainda não enviados, classificação da IA, mudança de etapa e etiquetas não mexem nesses registros.
- É a base dos próximos avisos de "lead sem contato há X dias". Nada muda na tela por enquanto; os leads antigos são preenchidos a partir das mensagens já trocadas.

### A IA não fica mais muda depois de pedir ajuda durante um follow-up

- Antes, quando a IA voltava a falar com um cliente num follow-up e decidia que precisava de alguém da equipe, ela abria um repasse e parava de responder aquele cliente até alguém resolver o repasse, mesmo que ele escrevesse várias vezes.
- **Agora ela avisa a equipe por tarefa:** a tarefa do follow-up volta para a equipe com o motivo ("A IA pediu ajuda da equipe"), aparece no sino e a IA continua respondendo o cliente normalmente.
- Se a IA também mandou uma mensagem ao cliente nesse momento, a mensagem sai uma vez só, e a tarefa continua aberta com a equipe até alguém tratar o pedido.

### Campanhas para públicos muito grandes não ficam mais paradas ao montar a lista

- Antes, em bases muito grandes, a montagem da lista de destinatários falhava e a campanha ficava "agendada" para sempre, sem explicação.
- **Pausa com motivo:** se a montagem da lista não conseguir terminar, a campanha é pausada e mostra o motivo. Ao tocar em "Retomar", a montagem continua de onde parou; nada é enviado enquanto a lista não estiver completa.
- **Prévia do público em base grande:** em vez de dar erro, a prévia mostra o recorte que conseguiu ler e avisa que o resultado foi limitado.

## [0.96.0] - 2026-12-19

### Acabamento do site em espanhol e inglês

- **Do aplicativo para o site no mesmo idioma:** quem usa o sistema em espanhol ou inglês e clicava para voltar à página inicial via uma página misturada (parte em português, e o seletor marcando "Português"). Agora abre a página inicial no idioma em uso.
- **Faixa "Usuários ilimitados, 30 dias grátis, Código aberto, Seus dados são seus"** aparecia em português nas páginas em espanhol e inglês em algumas aberturas. Corrigido, e com isso as páginas em espanhol e inglês deixam de ser redesenhadas logo depois de abrir. O mesmo defeito podia deixar em português o "horário preferido" do contato e os tipos de exceção da Agenda.
- **Pacotes de implantação com nome traduzido:** em inglês saíam "Completa setup", "Empresa setup" e "Consultoria sob medida"; agora "Complete", "Enterprise" e "Custom consulting" (em espanhol, "Consultoría a medida"). Os nomes dos planos (Essencial, Profissional, Escala, Empresa) continuam iguais em todos os idiomas.
- **Proteção contra texto novo sem tradução:** toda alteração no sistema passa por uma verificação automática que barra texto de tela escrito fora da tradução. A área administrativa e o formulário público ficam de fora, porque continuam em português.

## [0.95.0] - 2026-12-19

### Site em espanhol e inglês, com troca de idioma pela página inicial

- **Páginas públicas em três idiomas:** a página inicial, preços, funcionalidades, manifesto, desenvolvedores, Termos e Privacidade agora existem também em `hnbcrm.com/es` e `hnbcrm.com/en`. Um seletor de idioma no topo (e no rodapé das páginas internas) leva à mesma página no outro idioma. Os preços continuam em reais.
- **Entrar e criar conta:** a tela de entrada ganhou o seletor de idioma. Quem começa o cadastro a partir do site em espanhol ou inglês já cria a conta nesse idioma. Entrar numa conta que já existe nunca muda o idioma dela sozinho: a escolha continua em Configurações → Aparência.
- **Termos e Privacidade traduzidos são cortesia:** as versões em espanhol e inglês trazem o aviso de que, em caso de divergência, vale a versão em português.
- **Documentação para desenvolvedores traduzida**, incluindo a descrição de cada rota da API no playground. Exemplos de código, nomes de campos e de eventos ficam como são.

### E-mails no idioma de quem recebe

- **Avisos por e-mail** (repasse, tarefas, lead atribuído, resumo diário, publicações em grupo, canal desconectado, cobrança, suporte, código de redefinição de senha e de confirmação de e-mail) saem no idioma escolhido pela pessoa. Quem não escolheu idioma recebe em português, exatamente como antes.
- **Continuam em português:** o convite com senha temporária (a pessoa ainda não tem conta) e os e-mails enviados aos clientes da organização, como a confirmação de formulário.

### Ajustes

- **Espanhol e inglês já estão liberados** em Configurações → Aparência (a versão 0.94.0 saiu com eles ligados, ao contrário do que a nota daquela versão dizia).
- Textos que ainda apareciam em português dentro do aplicativo em espanhol e inglês (campanhas, grupos, agenda, contatos e cenas da página inicial) foram traduzidos.
- Valores em reais aparecem com "R$" também em espanhol (antes saíam como "197 BRL").

## [0.94.0] - 2026-12-18

### Espanhol e inglês prontos, ainda desligados

- **Nada muda para quem usa hoje.** O sistema inteiro continua em português, exatamente como antes. Esta versão publica a tradução do aplicativo para espanhol e inglês, que fica desligada até ser liberada.
- **O que já está traduzido:** as telas do aplicativo (Inbox, funil, contatos, tarefas, Agenda, campanhas, grupos, relatórios, configurações, copiloto), as mensagens de erro e as notificações (sino, push e Telegram), que passam a sair no idioma de quem recebe.
- **Idioma por pessoa:** a escolha fica guardada na conta de cada pessoa e acompanha qualquer aparelho, como o tema. O seletor (em Aparência) só aparece quando os idiomas forem liberados.
- **O que continua em português mesmo depois de liberar:** área administrativa, página de desenvolvedores, Termos e Privacidade, página inicial e preços, formulário público, e-mails e os nomes dos eventos de webhook.
- **Tradução automática com glossário do produto**, ainda sem revisão de um falante nativo.

## [0.93.0] - 2026-12-18

### Referência para agentes de IA no endereço do produto

- **hnbcrm.com/llms.txt, hnbcrm.com/llms-full.txt e hnbcrm.com/openapi.json** passam a responder com a referência da API e do MCP, que antes só existia no endereço técnico do backend. É ali que buscadores com IA e agentes procuram, e o robots.txt agora aponta para ela.

### MCP no registro oficial

- **Manifesto para o registro oficial de MCP** (`mcp-server/server.json`, nome `io.github.ericmil87/hnbcrm`): com ele o HNBCRM pode ser publicado no registro que Claude, VS Code e outros clientes consultam para achar servidores MCP. O pacote do npm passa a declarar o mesmo nome. Um teste de build mantém nome, versão e número de ferramentas iguais nos dois arquivos e no README.
- **README corrigido:** o servidor MCP tem 117 ferramentas (o README ainda dizia 68) e a especificação OpenAPI fica em `/api/v1/openapi.json`.

### MCP pronto para os diretórios de conectores

- **Toda ferramenta do MCP tem nome legível e dicas de comportamento:** as 117 ferramentas ganharam um título (por exemplo "Send message", "Delete lead") e dizem de forma explícita se só leem, se apagam algo e se falam com alguém fora do CRM. Claude, ChatGPT e outros clientes usam isso para pedir confirmação antes de enviar mensagem ao cliente ou excluir dados, e os diretórios de conectores exigem essas marcações. Um teste de build impede ferramenta nova sem elas.

### Segurança: limite de envios no formulário público

- **O que acontecia:** o formulário público aceitava envios sem limite. Alguém podia mandar milhares de envios num formulário (cada um vira lead, atividade e e-mail para a equipe) ou digitar o e-mail de outra pessoa várias vezes num formulário com confirmação ligada e lotar a caixa dela com e-mails do HNBCRM.
- **Agora:** cada endereço de internet pode enviar até 60 vezes por hora no mesmo formulário; acima disso a pessoa vê "Muitos envios em pouco tempo. Tente de novo mais tarde." e nada é gravado. O e-mail de confirmação vai no máximo 3 vezes por dia para o mesmo endereço, somando todos os formulários; o envio continua valendo, só a confirmação extra deixa de sair. Quem preenche normalmente não percebe diferença.

### Eventos: lista única, eventos novos, feed para puxar e sincronização

- **Lista única de eventos (104):** a tela de webhooks, a página de desenvolvedores, a referência para IA e a especificação OpenAPI mostram a mesma lista. Na tela, os eventos viram caixas de seleção agrupadas por área. Salvar um webhook com um nome que não existe é recusado, com a sugestão do nome certo; nomes inválidos que já estavam salvos continuam lá, marcados como "não existe".
- **Eventos novos:** contato criado, excluído, alterado e liberado para receber mensagens de novo; conversa criada, atribuída, arquivada e desarquivada; status de entrega da mensagem e falha de envio; canal conectado de novo; e falha no aviso de agendamento ao cliente. Nenhum traz telefone ou e-mail.
- **Status de entrega só para quem pede:** o evento de status de entrega de cada mensagem tem volume alto e só chega ao webhook que o marca pelo nome; "Todos os eventos" não o inclui. Recibos em lote chegam como um único evento com a lista de mensagens (até 200).
- **`contact.updated` também na edição de campos** do contato (pela tela ou pela API), não só na troca de tipo. O corpo continua compatível: traz `changedFields` (os nomes dos campos) e mantém `changes` e `previous` (vazios na edição de campos; preenchidos na troca de tipo). Atualização automática (foto, verificação de WhatsApp, enriquecimento pela IA) não dispara.
- **Mascarar dados pessoais nos webhooks:** a opção agora se chama "Mascarar dados pessoais (telefone, e-mail, textos)". Ligada (padrão nos webhooks novos; os antigos continuam como estavam), o aviso vai sem o texto de mensagens, notas e comentários, sem nomes de quem escreveu, e-mails e motivos digitados, com telefone só com os 4 últimos dígitos, com só os nomes dos campos alterados e, nos eventos de lead, sem o título. O detalhe se busca pela API com o identificador.
- **Feed de eventos (Configurações → Feed de eventos):** sistemas e agentes de IA sem endereço público podem buscar os mesmos eventos em `GET /api/v1/events`, com cursor e guardados por 7 dias. Vem desligado. Cada chave só recebe as áreas que pode ver. O feed guarda sempre a versão com dados pessoais mascarados. `GET /api/v1/me` diz se o feed está ligado. Cada evento traz um identificador único, o mesmo do webhook (`X-HNBCRM-Event-Id` e campo `id` do corpo), para evitar processar duas vezes.
- **Sincronização incremental:** as listas de leads, contatos, conversas e tarefas aceitam `updatedSince` (só o que mudou desde um instante; data sozinha conta da meia-noite) e devolvem `syncedUntil`, o valor a usar na próxima vez. A lista de repasses aceita `conversationId`, `leadId` e `since`. As ferramentas do MCP também.

### Chaves de API mais seguras

- **Nova consulta "quem sou eu"** (`GET /api/v1/me` e a ferramenta `crm_whoami` no MCP): mostra a conta, o membro dono da chave, o que a chave pode fazer e como a agenda trata agentes. Agentes devem começar por ela.
- **A chave nunca pode mais do que o membro.** Na criação dá para escolher o acesso: somente leitura, atendimento ou completo do membro, com o resumo do que a chave poderá fazer. Criar e revogar chaves exige a mesma permissão de gerenciar chaves.
- **Agente ou pessoa.** Toda chave de agente de IA age como agente. Chave de pessoa nasce agindo como agente; "age como eu" só a própria pessoa cria, com aviso e confirmação registrados. Chave que age como agente ("chave agente") não confirma envio para quem pediu para sair nem para número sem WhatsApp, e não muda o tipo de contato. Chaves já existentes continuam como estavam.
- **Chave de pessoa que age como agente** cai nas mesmas proteções das chaves de agente de IA: não escreve em conversa assumida por uma pessoa, respeita o teto de envio e não lança, retoma nem reenvia campanha (403): a campanha fica pronta para uma pessoa lançar.
- **Agenda pelo agente externo:** chave agente marca, remarca e cancela com a mesma política da IA da agenda (desligada, propõe para a equipe aprovar ou marca sozinha). Fechar recurso, mudar status e resolver conflito continuam só com pessoas.
- **Registro de qual chave fez** envios, exclusões e confirmações. Na agenda, marcar, remarcar e cancelar por chave agente ficam registrados com a chave e a origem "agente pela API".

### Webhooks: entrega segura, histórico e novas tentativas

- **Só endereços seguros:** webhook novo ou com endereço alterado precisa de `https://` e de um servidor público. Endereço na rede interna (IP privado, `localhost`, nomes como `.local` ou `.internal`) ou em `http://` é recusado sempre, **inclusive nos webhooks que já existem**: a entrega para esse destino não sai nem é tentada de novo, a tela mostra "Não entregue (http)" no caso do http e, depois de 10 falhas seguidas ao longo de mais de 24 h, o webhook é desativado.
- **Segredo gerado pelo HNBCRM:** o segredo de assinatura é criado no servidor, aparece uma vez ao criar e depois só em "Ver segredo". "Gerar novo segredo" troca sem derrubar a integração: por 24 h o anterior continua assinando junto. O segredo nunca aparece na lista.
- **Assinatura com proteção contra repetição:** novos cabeçalhos `X-HNBCRM-Event-Id`, `X-HNBCRM-Delivery-Id`, `X-HNBCRM-Timestamp` e `X-HNBCRM-Signature` (`v1=`), e o corpo ganhou o campo `id` do evento. O cabeçalho antigo `X-Webhook-Signature` continua igual. Exemplos de verificação em Node e Python corrigidos na página de desenvolvedores.
- **Novas tentativas e histórico:** cada aviso que falha por rede ou por erro do receptor (4xx/5xx) é tentado até 6 vezes ao longo de cerca de 8 horas; prazo de 30 s estourado e redirecionamento não se repetem. Um receptor lento não atrasa os outros. A tela mostra as entregas dos últimos 7 dias (status, duração, tentativa) com "Reenviar", e há "Enviar teste". "Reenviar" não manda o corpo completo a um webhook que passou a mascarar dados pessoais depois daquela entrega.
- **Desativação automática:** depois de 10 falhas seguidas ao longo de mais de 24 h o webhook é desativado, os administradores recebem um aviso e a tela mostra o motivo e o botão "Reativar". Resposta que demora mais de 30 segundos fica como falha na lista, mas não conta para a desativação: quem recebe por Make ou n8n e só responde no fim do fluxo não perde o webhook por isso.
- **Permissões:** gerentes veem a tela de webhooks sem erro (com só o endereço do servidor, sem o caminho, que pode ter token); criar, editar, testar e mexer no segredo continua só para quem administra as configurações, com conta de e-mail.
- **Redirecionamento:** o envio nunca segue redirecionamento, para o corpo assinado não ir a outro endereço. 302/303 contam como entregue; os demais 3xx ficam como falha ("atualize a URL para o destino final"). Nenhum é tentado de novo.

### Agentes de atendimento e SDR pela API e pelo MCP

- **Criar lead sem mandar nada ao cliente:** a nova rota `POST /api/v1/leads/create` (e a ferramenta `crm_create_lead`, que passou a usá-la) cria o lead sem boas-vindas e sem conversa. Reaproveita o contato pelo telefone ou e-mail, e a observação vira nota interna. Criar um contato novo ou completar o telefone do contato achado exige a permissão de editar contatos; sem ela, o contato existente é usado sem mudança. A captura do site (`/inbound/lead`) continua igual.
- **Procurar antes de criar:** busca exata por telefone (qualquer formato) ou e-mail (`GET /contacts/lookup`, `crm_find_contact`). Criar contato com telefone ou e-mail que já existe responde 409 com o contato existente; dá para forçar com `allowDuplicate`. A lista de leads filtra por contato.
- **Fila do inbox:** a lista de conversas filtra não lidas e por responsável (eu, ninguém ou um membro), em ordem da última mensagem e com uma visão compacta. Novas ações: marcar como lida, arquivar, assumir, ver o estado da IA na conversa e pausar a IA.
- **Arquivos:** enviar arquivo pelo MCP em base64 (até 16 MB, sem registrar o conteúdo) e mandar como anexo na mensagem. Ler arquivo do computador fica DESLIGADO até quem instala o MCP apontar uma pasta (`HNBCRM_UPLOAD_DIR`): um agente pode ser enganado por um texto para mandar um arquivo sigiloso. Dentro da pasta, só arquivos comuns, sem arquivos ocultos, e o tipo vem da extensão. O servidor confere o tamanho e o tipo reais do arquivo enviado e apaga o que passar do limite. A URL de um arquivo só sai para anexo (com acesso à caixa de entrada), documento de lead e foto de contato.
- **Pedido de aprovação humana:** quando o servidor recusa um ato que só pessoa faz (lançar campanha, ativar publicação, remover opt-out), o agente avisa quem pode decidir e vê o item, com link para ele no app. Pedir sobre uma campanha ou publicação exige que a chave veja campanhas. O texto do agente (sem links) aparece só no sino; o celular e o Telegram mostram um título fixo. Um pedido por item por hora e no máximo 10 por hora.
- **Criações sem duplicar:** criar lead, contato, tarefa, campanha, atividade e evento aceita `Idempotency-Key`; o MCP manda uma em toda criação.
- **O agente não tira a conversa de uma pessoa:** pela API, um agente não retoma a IA que uma pessoa pausou nem assume conversa que está com alguém da equipe (responde 409 e indica pedir repasse). Isso vale também depois de uma pessoa devolver a conversa à IA e desfazer. Pausar e retomar a IA por agente fica na auditoria.
- **Ajustes do terceiro teste ponta a ponta:** apagar arquivo enviado pela API passa a existir (`POST /api/v1/files/delete` e `crm_delete_file`); só tipos que a API sobe, e anexo que já está numa mensagem não sai (409). As rotas antigas com `/:id` no caminho nunca funcionaram e saíram da documentação. Chave somente leitura não grava mais preferências de notificação. Template em conversa de outra conta responde 404 como as outras rotas. Na agenda com chave agente, `contactId` diferente do contato da conversa é recusado (409) em vez de ignorado. Id malformado ao ler evento, agendamento ou fechamento diz o campo. No MCP, o erro do teto de envio do agente diz que é o teto de mensagens e quanto esperar.
- **Ajustes vindos do teste ponta a ponta:** a leitura de preferências traz os três avisos da agenda; corpo inválido responde 400; mensagem em conversa de outra conta responde 404 sem confirmar que ela existe; `qualification: null` limpa a qualificação; grupo não acompanhado avisa; erros de argumento dizem o campo; o erro de opt-out ao iniciar conversa traz o código HTTP; editar campanha recusa campo desconhecido e explica o `pacing` incompleto; pendências da agenda aceitam `limit`; tempo limite abaixo de 1 s aparece em milissegundos.

### API e MCP: o que só uma pessoa decide, e envio mais seguro para agentes

- **Atos só de pessoa:** lançar campanha, retomar campanha, reenviar falhas de uma campanha concluída (ou pausada pela franquia do plano, que volta sozinha), tirar alguém da lista de quem pediu para sair, ativar publicação em grupo, aprovar o texto de uma publicação e mudar grupos, agenda ou conteúdo de uma publicação ativa não são aceitos de chave agente, mesmo com permissão total. Recusar o texto de uma publicação continua liberado. A API responde 403 (`human_ack_required`) e diz o que fazer: deixar pronto e pedir a uma pessoa da equipe.
- **Envio de mensagem pela API com as mesmas travas das outras portas:** para quem pediu para sair a API avisa (409) e só uma pessoa confirma o envio. A lista vale para iniciar contato, não para responder a quem escreveu depois: se o cliente mandou mensagem depois de pedir para sair, a resposta passa normalmente. Chave agente não escreve para contato marcado como "não é cliente" (também ao iniciar uma conversa nova), nem em conversa que uma pessoa assumiu, nem onde o Atendente IA do HNBCRM está respondendo sozinho (a não ser que o lead seja atribuído ao próprio agente). As mesmas travas valem para o envio de template e para a primeira mensagem ao iniciar conversa. A confirmação de envio para número sem WhatsApp também só vale de uma pessoa (403). No WhatsApp oficial com a janela de 24 h fechada a API recusa na hora (409 `window_closed`) em vez de aceitar e falhar depois.
- **Teto de envio para agentes:** até 5 mensagens seguidas numa conversa sem resposta do cliente, e até 30 por minuto e 600 por hora por agente, somando todas as chaves dele. Vale também para template e para a primeira mensagem ao iniciar conversa. Ao passar, a API responde 429 (`send_cap`) com o tempo de espera.
- **Mensagem registrada pela API não conta como o cliente ter escrito:** `POST /conversations/receive` grava a mensagem marcada como vinda da API, e ela não reabre a janela de 24 h do WhatsApp oficial, não libera envio para quem pediu para sair e não zera o teto do agente. Só a mensagem que chega pelo canal conectado conta.
- **Sem mensagem em dobro:** enviar mensagem e enviar no grupo aceitam chave de idempotência. As ferramentas do MCP geram a chave sozinhas, então repetir depois de uma falha de rede não duplica a mensagem.

### API: ajustes que quem integra precisa saber

- **Chave inválida ou ausente responde 401** em toda rota (antes alguns casos davam erro 500 ou 400).
- **Erros sem detalhes internos:** a mensagem não traz mais trilha de execução, caminho de arquivo nem o valor recusado.
- **Mensagens de conversa em páginas:** `GET /conversations/messages` devolve as mais recentes primeiro, com `limit` e `cursor`. Sem `limit`, continuam até 500. Conversa inexistente ou de outra conta responde 404.
- **Datas de tarefa no fuso da conta:** `dueDate` e os filtros aceitam milissegundos ou data ISO; sem fuso, vale o horário da conta, e só a data vale 23:59 do dia.
- **Editar tarefa** passa a aplicar responsável e checklist. **Editar lead** aceita a qualificação. **Minhas tarefas** aceita `limit`. **Tarefas atrasadas** têm paginação correta (um cursor antigo responde 400).
- **Envio de template** recusa quem pediu para sair (erro 409) e aceita chave de idempotência, para um reenvio não duplicar a mensagem.

### MCP: de 87 para 117 ferramentas, roteiros e proteções

- **117 ferramentas** (eram 87). Novas: "quem sou eu" (`crm_whoami`); procurar contato antes de criar; campos personalizados; enviar arquivo, ler a URL de um arquivo e apagar um arquivo enviado por engano; marcar conversa como lida, arquivar, assumir, ver o estado da IA na conversa e pausar a IA; pedir aprovação humana; feed de eventos e lista de eventos; tarefas atrasadas e atribuir tarefa; ler mensagens de um grupo, acompanhar ou parar de acompanhar um grupo, atualizar a lista de grupos, editar e recusar publicação em grupo; fontes de lead; enviar template da Meta numa conversa; e, em campanhas, editar, excluir, simular o público, ler os limites seguros, reenviar falhas, atualizar os templates e ler o nível do portfólio da Meta.
- **Roteiros prontos** (triagem da fila, qualificar e avançar lead, marcar horário) e o recurso de fontes de lead.
- **Proteções no servidor MCP:** tempo limite por chamada, nova tentativa automática quando a API pede para esperar (só em leituras e em gravações com chave de idempotência), teto de gravações por minuto e modo só leitura (`HNBCRM_READ_ONLY`). Ações que apagam ou descartam algo (excluir campanha, recusar texto da IA, parar de acompanhar um grupo) pedem confirmação explícita.
- **Erros mais claros para o agente:** a resposta traz o código HTTP, os dados úteis (por exemplo, "número pediu para sair") e o próximo passo, sem trechos internos e sem a chave.
- **Publicação do pacote por tag** (`mcp-vX.Y.Z`), com versão conferida e publicação com proveniência.
- **Agenda no MCP e na API:** o detalhe do horário mostra se o aviso e os lembretes ao cliente foram enviados, falharam ou estão na fila; horário de grupo traz os outros do grupo; pedido que venceu sem resposta vem marcado como vencido; e dá para marcar de novo a partir de um horário, herdando a conversa.
- **Página de desenvolvedores** lista as 117 ferramentas.

### Grupos e campanhas: mais travas

- **Publicações em grupo:** mudar salas, agenda ou conteúdo de uma publicação ativa, e a opção "publicar se ninguém aprovar", exigem permissão total em campanhas. Retomar uma publicação alterada depois de pausada também.
- **Campanhas:** o botão "Reenviar falhas" some em campanha cancelada. Em campanha pausada, as falhas voltam para a fila sem retomar o envio; quem retoma é a pessoa, quando quiser.

### Mudanças incompatíveis (API, MCP e webhooks)

Quem integra pela API, pelo MCP ou recebe webhooks precisa conferir estes pontos:

- **Permissões por nível nas escritas:** editar lead, mover etapa, atribuir e registrar atividade pedem "editar próprios" em leads; enviar mensagem, enviar em grupo e pedir repasse pedem "responder"; criar e mudar tarefas pedem "editar próprios" em tarefas. Os papéis padrão não perdem nada; quem foi configurado só para ver passa a ser recusado. **"Próprio × de todos":** quem tem só "editar próprios" (por exemplo, um gerente limitado de propósito) altera apenas os próprios leads e tarefas.
- **A chave vale o que a chave E o membro podem:** o acesso efetivo é o menor dos dois. Uma chave com permissões próprias gravadas perde o que o membro não tem, e a chave criada para outra pessoa guarda o acesso do momento da criação (não cresce se o membro for promovido).
- **`GET /api/v1/team-members` reduzido:** com chave sem acesso à Equipe (o padrão de atendentes e agentes de IA) não traz mais e-mail nem permissões dos membros; continuam id, nome, tipo, papel e status.
- **Quem cria chave:** só administradores criam chave para outro membro (pessoa ou agente de IA). Quem gerencia chaves sem ser administrador cria apenas a própria. A chave deixa de valer se quem a criou for removido.
- **Guardas e tetos de envio para chave agente:** opt-out 409 `opt_out`; "não é cliente" 409 `non_customer` (também na conversa nova do `/conversations/start`); conversa de uma pessoa 409 `human_owns_conversation`; Atendente IA respondendo 409 `native_ai_active`; janela do WhatsApp oficial fechada 409 `window_closed` (qualquer chave); teto 429 `send_cap` com `Retry-After`.
- **Atos só de pessoa respondem 403 `human_ack_required`:** campanhas, publicações em grupo, remover opt-out e os aceites `optOutAck` e `notOnWhatsappAck` vindos de chave agente. Em `/conversations/start` e `/conversations/send-template` o `optOutAck` de chave agente era 400 e agora é 403 `human_ack_required`.
- **`POST /api/v1/conversations/receive`:** chave agente em WhatsApp, Instagram ou Messenger recebe 403 `human_ack_required` (as mensagens desses canais entram pelo canal conectado). Para qualquer chave, a mensagem fica com `metadata.via: "api_receive"` e não conta como resposta do cliente nas guardas de envio.
- **`POST /api/v1/contacts/create` recusa duplicado por padrão:** telefone ou e-mail que já é de um contato responde 409 `duplicate` com o `contactId` existente (para criar mesmo assim, `allowDuplicate: true`). O telefone agora é gravado normalizado (só dígitos, com DDI, como o WhatsApp), não como veio.
- **`POST /api/v1/leads/create` com `contact`:** criar contato novo ou completar o telefone de um existente exige `contacts: edit`; sem ela, o contato que precisaria ser criado responde 403 `contact_edit_required`.
- **`GET /api/v1/files/url`:** anexo de mensagem exige também `inbox: view_own` (sem ela, 404).
- **`POST /api/v1/approvals/request`** exige `inbox: reply` (antes `inbox: view_own`), e campanha ou publicação em grupo exigem `campaigns: view` (sem ela, 404).
- **`limit` inválido responde 400:** texto, zero ou negativo em qualquer rota de lista. Antes o valor era ignorado e valia o padrão. Acima do teto continua sendo cortado.
- **`cursor` inválido responde 400 `invalid_cursor`** em toda lista (leads, contatos, conversas, repasses, atividades, tarefas e as demais). Antes, nas listas de leads, contatos, conversas, tarefas, repasses e atividades, o cursor estragado devolvia 200 com lista vazia e `hasMore: false`, como se a lista tivesse acabado. Mensagens de conversa, tarefas atrasadas e o feed de eventos já davam 400 e agora trazem o mesmo `code: "invalid_cursor"`. Recomece sem cursor.
- **Chave somente leitura recebe 403 em toda rota que não é leitura**, inclusive `PUT /api/v1/notifications/preferences` (antes gravava).
- **Rotas de arquivo com `/:id` removidas:** `GET /api/v1/files/:id/url` e `DELETE /api/v1/files/:id` nunca casaram no roteador (respondiam 404 em texto puro). Use `GET /api/v1/files/url?fileId=` e `POST /api/v1/files/delete`.
- **Agenda com chave agente:** remarcar ou cancelar com as mudanças pela IA desligadas responde 409 `agent_policy` com `reason: "mudancas_desligadas"` (antes 403), como as outras recusas de política. `contactId`/`leadId` diferente do contato ou lead da conversa responde 409 `agent_policy` (`outro_contato`/`outro_lead`).
- **`POST /api/v1/conversations/send-template`** com conversa de outra conta ou fora da carteira responde 404 (antes 400).
- **`crm_create_lead` não cria mais conversa nem manda boas-vindas:** usa a criação interna. Os campos `message` e `channel` agora dão erro explicativo (nada é criado). Para falar com o cliente, use `crm_start_conversation`.
- **Upload fechado no MCP:** `crm_upload_file` não lê arquivo local sem `HNBCRM_UPLOAD_DIR` e não aceita mais `mimeType` (o tipo vem da extensão).
- **Webhooks:**
  - cada tentativa espera até **30 s** pela resposta; sem resposta nesse tempo conta como falha e **não é tentada de novo** (o receptor pode já ter recebido);
  - falha de rede ou resposta 4xx/5xx tem **novas tentativas por cerca de 8 h** (6 no total), com o mesmo `id` de evento: deduplique pelo `id`/`X-HNBCRM-Event-Id`;
  - **desativação automática** depois de 10 falhas seguidas ao longo de mais de 24 h;
  - redirecionamento **não é seguido nem repetido**: 302/303 contam como entregue (o envio chegou) e 301/307/308 como falha ("atualize a URL para o destino final");
  - destino em **`http://`, na rede interna ou em IP privado não é entregue também nos webhooks já cadastrados**, sem nova tentativa (e entra na desativação automática);
  - responder **410** encerra aquela entrega na hora, sem novas tentativas;
  - o corpo ganhou o campo **`id`**, e o `timestamp` do corpo é a hora do evento (use `X-HNBCRM-Timestamp` para a hora da tentativa);
  - **`contact.updated` chega mais vezes** (também na edição de campos);
  - **`message.status_updated` só chega a quem o marca pelo nome** ("Todos os eventos" não o inclui);
  - **webhook novo nasce com "Mascarar dados pessoais" ligado.**

### Antes de publicar (equipe HNBCRM)

Duas consultas só de leitura, para avisar os clientes afetados antes do deploy (repita com `cursor` enquanto `isDone` for falso):

- `npx convex run opsWebhookSecrets:internalListWebhooksAtRisk '{}'`: webhooks ativos com `http://`, destino na rede interna ou sem segredo (só id, conta, servidor e motivo).
- `npx convex run opsApiKeys:internalListKeysWithStoredPermissions '{}'`: chaves com permissões próprias gravadas, que passam a valer o menor entre chave e membro.
- `npx convex run opsApiKeys:internalListKeysAffectedByWriteLevels '{}'`: chaves ativas que perdem escrita pelos níveis novos (`no_write:leads|inbox|tasks`), que passam a alterar só os próprios leads/tarefas (`own_only:*`) ou cujas permissões gravadas passam do membro (`stored_narrowed`); só ids, nome da chave, papel e motivos.

## [0.92.0] - 2026-12-16

### Painel da plataforma: histórico do "1º atendimento da IA" e `except:` seguro

- **Histórico do novo passo do funil.** Empresas que já tinham atendimento da IA antes do passo existir passam a ser marcadas com a data real do primeiro atendimento, e os dias antigos do funil são preenchidos (antes apareciam zerados e distorciam as taxas de conversão). Demonstração não conta.
- **`except:` sem conta válida fica desligado.** Na configuração da coleta do painel de métricas, a opção "todas menos estas" só vale quando todas as contas da lista são válidas; lista vazia ou com qualquer erro de digitação deixa a coleta desligada, em vez de ligá-la para todas, inclusive a que se queria excluir.

### Aviso quando o funil tem mais leads do que a tela mostra

- **Funil com mais de 200 leads ativos agora avisa.** O quadro e a lista mostram os 200 leads mais recentes; antes os mais antigos ficavam de fora sem nenhum aviso. Agora uma faixa discreta diz "Mostrando os 200 leads mais recentes de N" (ou "de mais de 500" quando passa disso). Não aparece em funil pequeno nem nos arquivados.

### Medição do funil de ativação

- **Conversa da página inicial medida.** Enviar a conversa do topo ou do fim da página inicial passa a contar (texto, sugestão de ramo ou anexo), assim como os botões "Começar" de Como começa, Preços, Funcionalidades e Manifesto. Só códigos, nunca o que foi digitado.
- **Passos da configuração em conversa medidos.** E-mail confirmado, funil, atendente e conhecimento aprovados, IA ativada, teste feito e passo do canal concluído passam a contar quando acontecem, para ver em que passo as pessoas param. Reabrir a conversa com passos já feitos não conta de novo.
- **Novo passo no funil do painel da plataforma: "1º atendimento da IA".** Conta o dia em que a IA de uma empresa atende um cliente de verdade pela primeira vez (resposta ou rascunho), entre "Empresas ativadas" e "Novos pagantes". Empresas que já tinham atendimento antes ficam marcadas com a data real, sem contar de novo; demonstração não conta. O número do dia é atualizado a cada 30 minutos. Sem histórico: começa a contar no deploy.

### Segurança: webhooks e provider de IA custom só chamam endereços públicos

- **O que acontecia:** a URL de um webhook e a URL base de um provider de IA "custom" podiam apontar para endereços internos (rede privada, `localhost`, metadados da nuvem) ou usar `http`, e o servidor chamava esse endereço.
- **Agora:** as duas só aceitam `https://` em endereço público, na porta 443 ou entre 1024 e 65535 (ex.: n8n em `:5678`). Ao salvar, uma URL fora da regra é recusada com o motivo, sem repetir o endereço.
- **Entrega do webhook:** passa pela busca segura do sistema, que confere o IP de destino na hora de conectar, não segue redirecionamento e espera no máximo 30 segundos. Erro de endereço não é tentado de novo. Resposta de redirecionamento ou prazo estourado também não repetem o envio, para o receptor não processar o mesmo evento mais de uma vez; redirecionamento 302/303 depois do envio conta como recebido.
- **Atenção a webhooks antigos:** um webhook já salvo com `http://` ou endereço interno deixa de ser entregue. Para voltar, basta trocar a URL por uma `https://` pública. Editar só o nome continua funcionando.
- **Provider custom:** a URL é conferida ao salvar e de novo a cada uso, e a chamada não segue redirecionamento.

### Funil: leads novos voltam a aparecer em funis grandes

- **O Kanban mostra os leads mais recentes.** Num funil com mais de 200 leads (contando os arquivados), quem vê todos os leads enxergava só os 200 mais antigos, e os leads novos não apareciam nas colunas. Agora os arquivados não ocupam vaga e, quando o funil passa do limite, ficam de fora os mais antigos. Vale também para a lista de arquivados e para a escolha de lead ao criar tarefa ou evento.

## [0.91.0] - 2026-12-16

### Contatos fora do CRM (recurso opcional, desligado por padrão)

- **Tirar uma conversa pessoal do CRM, por número.** Com o recurso ligado em Configurações, quem pode (por padrão o responsável pelo número, além de admin e gerente; a conta pode liberar para qualquer atendente ou restringir aos gestores) tira um contato do CRM naquele WhatsApp. Antes de confirmar aparece uma prévia: quantas mensagens somem (aproximado), se o lead e o contato saem junto, se havia negócio aberto e se a conversa passou pela IA. Não dá para desfazer o que foi apagado.
- **O que acontece na hora:** a conversa some do inbox, a IA para, mensagens agendadas, lembretes da IA e pedidos de ajuda pendentes são cancelados. Em seguida o histórico daquele número é apagado: mensagens, arquivos, avisos, pedidos de ajuda, o lead (quando todas as conversas dele eram desse número) e o contato (quando não sobra nada dele na conta). Nos registros antigos de auditoria, o nome, o telefone e o e-mail da pessoa viram "contato removido".
- **Dali em diante, nada entra nem sai por aquele número:** mensagens recebidas, enviadas pelo celular, histórico importado, mídia, presença e foto de perfil daquele contato não são gravadas. O CRM não envia para ele por aquele número (envio manual, agendada, Nova conversa, IA, lembretes, campanhas, encaminhar). O mesmo contato em outro número da conta segue normal.
- **Em campanhas**, o destinatário fora do CRM no número da campanha é pulado com o motivo "Não enviado por este número".
- **Admins e gerentes são avisados** quando sai um contato com negócio aberto (o aviso mostra a etapa, o número e só os 4 últimos dígitos, nunca o nome).
- **Voltar ao CRM** reabre a entrada daquele contato naquele número; o que foi apagado não volta. Com o recurso desligado depois, a lista continua valendo e ainda dá para devolver contatos; só não dá para tirar novos.
- **Excluir um número** apaga a lista de contatos fora do CRM dele (fica registrado na auditoria quantos eram). Reconectar o mesmo número mantém a lista.
- **Excluir um lead ou uma conversa** agora apaga também o histórico de transferências daquela conversa (antes ficava guardado).
- **Telas do recurso.** Em Configurações › Números conectados, o cartão "Contatos fora do CRM" liga e desliga o recurso, escolhe quem pode tirar um contato (o responsável pelo número, qualquer atendente que vê a conversa, ou só administradores e gerentes) e o que administradores enxergam (a quantidade e o final do telefone, ou só a quantidade), com o resumo por número. Desligar com contatos já fora avisa que eles continuam fora até serem devolvidos. O cartão tem também uma explicação curta do que não dá para garantir (cartões do Telegram e e-mails já entregues, cópias já baixadas, respostas antigas do Copiloto).
- **Tirar do CRM na conversa.** Com o recurso ligado, a conversa de WhatsApp tem "Tirar do CRM" na folha "Quem é …?" (menu da IA e menu ⋮) e "Tirar do CRM…" no ⋮. A confirmação diz quantas mensagens somem (aproximado), avisa de negócio aberto, de conversa com a IA, de origem em campanha ou anúncio, e só libera o botão depois de "Entendi que não dá para desfazer". Na seleção de conversas da lista há "Tirar do CRM" para até 50 conversas, com uma confirmação só e o resultado de quantas deram certo.
- **Minha lista.** Configurações › Contatos fora do CRM mostra os números que você tirou (ou dos WhatsApp de que é responsável), com "Voltar" e "Adicionar número" (serve para quem nunca escreveu). Fica disponível mesmo com o recurso desligado enquanto houver contatos para devolver.
- **Recusas de envio:** a mensagem "Este número está fora do CRM neste WhatsApp." agora aparece como veio do servidor ao enviar, agendar, encaminhar e mandar nota de voz.
- **Também no Instagram e no Messenger.** A conversa 1:1 de Instagram ou Messenger tem o mesmo "Tirar do CRM": a pessoa é reconhecida pela conta dela na plataforma (nenhum nome, @usuário ou foto é guardado; a lista mostra "Contato do Instagram" e a data). Depois disso, mensagens recebidas e respostas dadas pelo celular ou pelo Business Suite não são gravadas, e o CRM não envia para ela por aquele canal ("Este contato está fora do CRM neste canal."). Se a pessoa também fala por WhatsApp, o contato e o histórico do WhatsApp ficam; só a conversa daquela conta some.
- **No Telegram.** Com o recurso ligado, o cartão de nova mensagem ganha "🚫 Tirar do CRM". O toque só mostra a confirmação (quantas mensagens somem, negócio aberto, "não dá para desfazer"); só o botão Confirmar tira o contato, com as mesmas regras de quem pode do app. Depois disso o cartão fica sem botões.
- **Vários de uma vez.** Dá para tirar do CRM vários telefones de um número em uma só ação (a tela mostra antes quantos têm conversa e quantas mensagens somem), e a importação de contatos do celular (.vcf) não cria contato para telefone que já está fora do CRM no número escolhido.
- **Fora do CRM na triagem dos contatos do celular.** Com o recurso ligado, a tela de importação (.vcf) tem a ação "Fora do CRM" para os contatos escolhidos: você escolhe o WhatsApp, vê quantos telefones têm conversa, quantas mensagens somem e se há negócio aberto, marca "Entendi que não dá para desfazer" e confirma. No fim aparece o resumo (tirados, já estavam, inválidos, recusados com o motivo). Quem saiu do CRM não entra na importação, e quem já estava fora no número escolhido é pulado e entra em "sem mudança".
- **Instagram e Messenger nas telas.** "Tirar do CRM" aparece também nas conversas 1:1 de Instagram e Messenger, com a confirmação própria do canal. A lista mostra "Contato do Instagram"/"Contato do Messenger" (sem telefone) e o cartão do administrador mostra o canal sem finais de telefone.
- **Ajuda "Como funciona e o que não dá para garantir"** completa, no cartão do administrador e em Minha lista: o que o recurso faz, que não dá para desfazer e o que não dá para garantir (cartões do Telegram, e-mails, webhooks e integrações, respostas do Copiloto, nomes em campanhas e tarefas de acompanhamento, conversas de vários números com a Carteira desligada).

### Contatos: folha "Quem é …?" mais clara

- **Lista de uma coluna:** cada tipo (Pessoal, Equipe, Fornecedor, Parceiro, Robô) aparece com ícone, nome e uma frase curta, no lugar da grade de botões iguais.
- **"Lead" saiu da lista de tipos.** Quem chega por "Não é cliente…" não vê mais essa opção, só a explicação de que a IA para de responder e o contato sai do funil (dá para desfazer).
- **Contato já marcado** (por exemplo, como Pessoal) ganha no topo o botão "Virar lead", com a frase "A IA volta a atender e o contato volta ao funil", e abaixo "ou trocar o tipo". O tipo atual vem marcado como "atual" e não é clicável.
- **"Trocar tipo…" e a seleção em lote em Contatos** mostram "Cliente ou lead" como primeira linha. O título muda conforme a entrada: "Marina não é cliente?" ou "Quem é Marina?".

## [0.90.0] - 2026-12-16

### Mensagens recebidas não se perdem mais em momentos de muito movimento

- **O que acontecia:** em instantes de muito movimento, a gravação de uma mensagem recebida (WhatsApp por QR code, Instagram ou Messenger) podia falhar por disputa interna e a mensagem não aparecia no CRM.
- **Agora:** a gravação é repetida na hora, até 4 vezes em cerca de 2 segundos. A mensagem continua aparecendo uma vez só, na ordem em que chegou.
- Vale também para anexos e para os avisos de entregue/lida: um aviso que falha não impede mais os seguintes do mesmo lote.

### Saúde do canal: atualiza quando você pede

- Em Configurações › Números conectados, o quadro "Saúde do canal" passa a carregar ao abrir a tela e ganhou o botão **Atualizar** (uma vez por minuto), com a indicação "Atualizado há X min". Antes ele se recalculava a cada mensagem enquanto a tela ficava aberta, o que pesava no sistema.
- Em contas com muito movimento, os números são uma amostra das mensagens mais recentes (o quadro avisa quando é o caso). O alerta de taxa de falha alta continua aparecendo sozinho.

### Segurança

- A lista de conversas de um lead (no app e na API) confere se o lead pertence à sua organização antes de ler. Um identificador de lead de outra organização devolve lista vazia.

### Atendente IA: conversa não fica mais muda por causa de uma resposta que travou

- **O que acontecia:** quando a preparação de uma resposta da IA era interrompida no meio por uma falha técnica, a conversa ficava marcada como "a IA está respondendo" para sempre. Dali em diante, toda mensagem nova daquele cliente ficava sem resposta da IA, sem nenhum aviso na tela, e o botão de pedir sugestão respondia "A IA já está preparando uma resposta".
- **Agora:** uma resposta parada há mais de 12 minutos é encerrada sozinha. A próxima mensagem do cliente volta a ser atendida normalmente, e pedir sugestão volta a funcionar.
- **Verificação automática a cada 5 minutos:** se a resposta travou e o cliente ainda está esperando (mensagem dele com menos de 30 minutos e ninguém respondeu), a IA tenta de novo. Conversa antiga nunca é respondida sozinha: ela só é destravada.
- **Sem resposta em dobro:** se a resposta antiga, dada como travada, terminar depois, ela é descartada; só a nova tentativa chega ao cliente.
- **Na conversa:** o estado da IA mostra o motivo "a preparação da resposta foi interrompida por uma falha técnica".
- Vale também para o agente de grupos e para os lembretes (follow-ups) que a IA executa: o lembrete que estava preso vira tarefa para uma pessoa.

### Administração: listas mais fáceis de ler e uso por funcionalidade

- **Tabelas redesenhadas** em Empresas, Testes e renovações, Usuários e Pagamentos: a página usa a largura da tela, não há mais rolagem lateral, cada linha tem a mesma altura e os selos ficam em uma linha só. O responsável aparece junto do nome da empresa, sem repetir o e-mail; campos vazios viram um traço em vez de "Sem registro" ou "Nenhuma".
- **Situação em um lugar só:** o selo da conta, o fim do teste ("até 10/01 · 30 dias") e os avisos "Cobrança ativa" e "Falta cancelar no Asaas" ficam juntos. A ativação virou ícone com texto, mais discreta.
- **Ações compactas:** as ações de VIP ficam no menu "⋯" da linha e "Estender" virou um botão pequeno.
- **Busca, filtros e ordem na mesma linha**, com a contagem do que está na tela.
- **Nova seção "Uso":** mostra quantas empresas usam cada recurso (canais, IA, campanhas, agenda, tarefas, integrações), com as mais e as menos usadas no topo. A medição roda uma vez por dia e a página avisa quando está desatualizada. O detalhe de cada empresa ganhou o cartão "Uso por funcionalidade".

### Medição de uso do produto

- **Eventos de uso no app** (para quem aceitou a medição): ações como conectar canal, ligar a IA, criar lead, lançar campanha e marcar horário passam a ser contadas, sempre só com códigos, nunca com nomes, telefones, mensagens ou o que foi digitado. Também são contados os sinais de interesse: limite do plano atingido e busca sem resultado (sem o termo buscado).

### Atendente IA: áudio do cliente

- **A IA espera o áudio ser transcrito mesmo quando chega outra mensagem no meio.** Antes, uma resposta enviada pelo celular (inclusive a saudação automática do WhatsApp Business) ou a própria resposta da IA fazia o atendente responder sem ter ouvido o áudio. Agora cada áudio segura a resposta até a transcrição chegar, com prazo proporcional à duração: de 1,5 a 4 minutos, e até 11 minutos em áudios longos. Na prática a espera termina assim que o texto fica pronto.
- **A IA não diz mais que o áudio do cliente chegou sem som, cortado ou embaralhado.** Quando a transcrição não fica pronta a tempo, ela responde ao que as outras mensagens já dizem e, se precisar do conteúdo, diz que não conseguiu ouvir agora e pede um resumo por escrito.
- **Rascunho pedido pela equipe continua saindo na hora.** Quem já respondeu ao cliente e pede um rascunho ou devolve a conversa à IA não espera por um áudio que já foi respondido.

### Transcrição de áudio

- **Áudio de cliente transcrito em segundos nas contas com IA ativa.** Em conversa individual com o atendente ligado, o áudio do cliente vai primeiro ao transcritor rápido (Groq) e o transcritor próprio fica de reserva. Áudios da equipe e de grupos seguem como antes. Só vale para contas com a IA ligada e o aceite de dados, como já era para áudios longos.
- **Áudio de contato marcado como equipe ou pessoal fica no transcritor próprio** também quando alguém clica em "Transcrever".
- **Texto fantasma na transcrição não engana mais a IA.** Em áudio curto ou silencioso o transcritor às vezes devolve uma frase que ninguém disse. Quando isso acontece, o áudio é transcrito de novo no transcritor rápido; se não der, a IA trata o áudio como sem fala captada em vez de responder ao texto inventado.

## [0.89.0] - 2026-12-11

### Agenda: ajustes do teste de ponta a ponta

- **Remarcar pela fila de Pendências mostra o nome certo.** Antes a folha dizia "Cliente desta conversa" para todo mundo; agora mostra o nome do cliente (ou do convidado). Quem não vê o nome do cliente continua vendo o texto genérico.
- **Densidade no celular.** O menu da barra da Agenda tem "Densidade compacta/padrão/confortável", para quem usa só o celular trocar o "Confortável" que virou padrão.

### Agenda no celular: menos toques

- **Remarcar à vista no horário.** A barra do horário agora cabe em uma linha: a ação do momento (Chegou, Confirmar, Atendido ou Aprovar), "Remarcar" e o menu "⋯". Cancelar e Recusar são os primeiros itens do menu; nenhuma ação sumiu.
- **"Marcar horário" do Painel abre a folha de marcar** direto, sem passar pela agenda antes.
- **Confirmar Cancelar e Recusar mostra qual horário é** (cliente, serviço, dia e hora), como já era no Aprovar.
- **Desfazer uma remarcação sempre termina no horário que voltou a valer**, também quando a remarcação veio de "Sem lugar".
- **Semana no celular:** o "+N" deixou de ser um botão pequeno; toque no dia (cabeçalho da coluna) para abri-lo.
- **Alvos de toque de 44 px** no link "Configurações › Dados da empresa" (fuso) e no interruptor "Ligar Telegram para a equipe" (a linha toda é o botão).
- **Aviso "Em teste" da IA** aparece junto de Remarcar e de Cancelar, na opção que ele afeta.
- **"Não entregue" na linha do tempo.** Quando o WhatsApp recusa um aviso ou lembrete, o horário mostra "não entregue" em vermelho, com o botão "Abrir conversa" para quem tem acesso; "Enviando…" aparece enquanto o canal ainda não confirmou.
- **Caixa "Pedido que venceu sem resposta"** em Aviso ao cliente (desligada; só vale com o prazo do pedido ligado).
- **Grupo no horário.** O detalhe mostra "Grupo de N" com os outros do grupo (toque para abrir), e a remarcação de um membro diz quantos ficam e a hora deles ("Só o horário de Ana muda. Os outros 2 do grupo continuam às 18:00."); com horas diferentes, não cita hora.
- **Agenda no celular abre em "Confortável"** para quem ainda não escolheu a densidade (blocos de 30 min maiores). Quem já escolheu mantém; o computador não muda.

### Agenda: fluxo mais redondo

- **"Não entregue" no histórico do horário.** Quando o WhatsApp recusa o aviso ou o lembrete depois de enviado, o histórico do agendamento passa a saber disso (antes dizia "Cliente avisado" mesmo assim), e o "Desfazer" não trata esse aviso como recebido pelo cliente.
- **Aviso opcional quando o pedido vence sem resposta.** Nova opção no aviso ao cliente, "Pedido que venceu sem resposta", desligada por padrão: quando o prazo de resposta de um pedido acaba, o cliente recebe "Seu pedido de … não foi confirmado a tempo e a vaga foi liberada. Se ainda quiser, é só pedir um novo horário por aqui." Recusar depois um pedido que já venceu não manda mais "Não foi possível confirmar" atrasado, e vencer, recusar, desfazer e vencer de novo não repete a mensagem.
- **Lembrete na ordem certa.** Se há um aviso de mudança do mesmo horário prestes a sair, o lembrete espera a passada seguinte em vez de chegar antes do aviso.
- **Lembretes não bagunçam a caixa de entrada.** O lembrete não sobe mais a conversa para o topo nem troca a prévia; aviso de mudança e "Presença confirmada" continuam como antes.
- **Grupo no detalhe do horário.** O detalhe sabe quantas pessoas tem o grupo e quem continua em qual horário.
- **Aviso de pedido para aprovar mais útil.** "A IA reservou um horário para Ana e aguarda você" (com o nome só para quem pode ver esse cliente), e o aviso sai das não lidas quando o pedido é aprovado, recusado, cancelado ou vence; desfazer a recusa traz o mesmo aviso de volta (sem duplicar).
- **Pendências em ordem.** A fila de pedidos vem pelo horário (os vencidos no fim) e o grupo aparece com a pessoa principal primeiro; com muitos pedidos, os mais próximos nunca ficam de fora da lista.
- **"Abrir conversa" só para quem pode abrir.** Quem vê o horário mas não a conversa do cliente (outra carteira, ou sem acesso à Caixa de Entrada) não recebe mais o link para a conversa no detalhe, na grade, em "Agenda de hoje" e nas pendências.
- **Interruptor de emergência (uso interno).** Um único ajuste do servidor suspende todas as mensagens automáticas da agenda ao cliente, sem mexer nos horários.

### Agenda: conversa com a IA mais fluida

- **"Sim" à pergunta de presença da IA confirma.** Quando o cliente responde o lembrete de um jeito vago ("acho que vou, anota aí"), a IA manda uma pergunta padrão ("Só para confirmar: você vem no seu horário de …?"). O "sim" a essa pergunta confirma a presença, pelas mesmas regras do "sim" ao lembrete. Se a IA perguntou outra coisa, ou houve outra conversa no meio, o "sim" não confirma. Se na mesma resposta a IA registrou algo (um pedido de troca, por exemplo), a pergunta não sai e o cliente recebe a notícia do registro. Só vale nas organizações com a confirmação por resposta ligada.
- **A IA não pergunta de novo quantas pessoas são.** Depois que o cliente respondeu "somos 2", a resposta vale até uma reserva ser confirmada, ou até ele dizer que agora é só ele ("na verdade só eu", "vou sozinha", "minha filha desistiu", "ela não vai mais", "fica só a minha"). Se o horário escolhido foi tomado, a IA busca de novo para o mesmo número de pessoas.
- **"Anotei para você e sua filha" sem reserva vira as opções de novo.** Em pedido de grupo, quando a IA dizia que anotou sem ter registrado, o cliente recebia um repasse para a equipe. Agora, quando a IA buscou horários para o grupo na mesma resposta, ele recebe esses horários de volta ("Os horários que encontrei para 2 pessoas são…") e é convidado a escolher um. Horários de uma busca anterior, ou buscados para uma pessoa só, nunca são reapresentados (o grupo pode ter mudado de tamanho); nesses casos o repasse continua.

### Agenda: IA mais assertiva, sem afirmar o que não aconteceu

- **Pedido de troca dito como é.** Com a IA remarcando ligada, "seu horário de terça continua valendo até a equipe aprovar a troca" não é mais barrado. Quando a resposta da IA cai, o texto padrão diz a verdade: "Seu pedido de troca para … está registrado; seu horário atual de … continua valendo até a equipe confirmar." "Remarquei" continua exigindo a troca feita.
- **A IA pode repetir a hora que o cliente disse para dizer que não encontrou, pedir que a equipe confira ou corrigir.** "Sobre a quarta às 9h: não encontrei nenhum horário por este número", "Vou pedir para a equipe conferir o seu horário de amanhã às 10h" e "Aqui está marcado às 14h, não às 10h" passam, desde que a frase seja só isso. Qualquer coisa a mais na frase ("…às 10h como cancelada", "…: nenhuma reserva foi cancelada") faz a resposta ser trocada pelo texto padrão. Afirmar, oferecer ou dar a entender que essa hora vale ("não houve mudança no seu horário das 10h", "não foi cancelado") continua barrado. Se a resposta cair mesmo assim, o cliente recebe "não encontrei horário por este número" ou o horário real que está no sistema, em vez do texto genérico.
- **Citar uma colega não vira pedido para duas.** "Eu e a Bia trabalhamos juntas, ela que me falou de vocês" não registra mais um pedido para 2 pessoas. Sem pedido claro de grupo, a IA pergunta se o horário é só para o cliente ou para mais alguém. "Pra minha filha e pra mim", "tem horário pra duas?" e "vou levar minha filha também, ela corta junto" seguem como grupo. Quando a IA pergunta, "sim, minha filha também" e "pra mim e pra ela" já valem como resposta, sem perguntar de novo.
- **"Já passei seu pedido" é repasse, não remarcação**, quando a frase só fala do repasse ("…para a equipe", "…e eles te respondem por aqui", "aguarde o retorno"). Com o repasse criado, a frase passa; sem ele, ou com qualquer outra coisa junto ("agora é quinta às 15h", "semana que vem tá certo"), continua barrada.
- **O lembrete não atrapalha o cancelamento.** Se o lembrete chega entre a pergunta de cancelamento e o "sim" do cliente, o "sim" cancela. Mensagem da IA ou da equipe, ou aviso de mudança de horário, nesse meio continua encerrando a pergunta.
- **Mais jeitos de confirmar presença.** "Estarei aí", "pode contar comigo", "claro que sim", "confirmadíssimo" e parecidos confirmam. "👍", "acho que sim", "vou tentar" e "sim, mas…" continuam fora. Para resposta vaga, a IA pergunta de volta em vez de passar para a equipe.

## [0.88.0] - 2026-12-11

### Admin da plataforma: VIP, quem esteve online e listas melhores

- **Conta VIP com um clique (e para desfazer).** Na empresa, o dono marca a conta como VIP (sem plano, sem cobrança, sem aviso) ou a tira do VIP para um teste do plano que escolher (3, 7, 14 ou 30 dias). Se a empresa ainda tem assinatura ativa no Asaas, o painel avisa antes e só segue com a confirmação do dono; a assinatura continua sendo cancelada à mão no Asaas. Tudo fica registrado, com o estado anterior da cobrança. Depois de virar VIP, o painel mantém o lembrete "Falta cancelar no Asaas", com o que cancelar, até o dono declarar "Já cancelei".
- **"Online agora" também mostra quem acabou de sair.** Uma lista de quem esteve online nas últimas 24 horas, 7 ou 30 dias.
- **Empresas:** ordenar por mais novas, mais antigas ou atividade mais recente; filtrar VIP, ativadas e não ativadas; buscar pelo nome.
- **Usuários:** buscar por nome ou e-mail; ordenar por mais novos, mais antigos ou último acesso.
- **Pagamentos:** filtrar por status e forma de pagamento (Pix, boleto, cartão, transferência), por empresa, e ordenar pelos pagos mais recentes.
- **Testes:** ordenar pelo fim do teste, do mais próximo ao mais distante ou o contrário.

### Correção: resposta rápida pelo celular confundida com saudação automática

- **Resposta digitada não é mais tratada como automática.** Respostas digitadas no celular logo depois de uma sequência de mensagens do cliente não são mais confundidas com a saudação automática do WhatsApp Business: voltam a contar como primeira resposta da equipe. A saudação e a mensagem de ausência enviadas juntas continuam reconhecidas como automáticas.

## [0.87.0] - 2026-12-11

### Painel: números certos e mais leve

- **"Leads ativos" e "Valor do funil" contam só o que está em aberto.** Etapas de ganho e de perda e leads arquivados ficam de fora. Em funil com mais de 500 leads, o painel conta os 500 mais recentes e mostra "500+", em vez de cortar sem avisar.
- **"Requer atenção" bate com o contador do menu.** Os dois usam a mesma regra.
- **Tarefas num cartão só.** Atrasadas, de hoje e as suas, com atalho para a lista de Tarefas e as suas 5 mais urgentes.
- **Resumo do funil com horário.** O resumo mostra "Atualizado há…" e se renova sozinho a cada 5 minutos ou no botão "Atualizar"; o painel aberto o dia todo ficou bem mais leve.
- **Menos vitrine.** Saíram os blocos "Plataforma HNBCRM", "Em breve" e "Desempenho da equipe" (que contava pelo interruptor da IA, não por quem atendeu).
- **Gráficos dos Relatórios na cor do seu tema.**

### Relatórios: saudação automática do WhatsApp Business

- **A saudação automática não conta mais como resposta da equipe.** A mensagem de saudação ou de ausência que o próprio celular envia pelo WhatsApp Business deixa de contar como primeira resposta humana. O tempo de primeira resposta dos Relatórios para de aparecer como "0 segundos" nessas conversas.

### Repasses: responder é assumir

- **Responder ao cliente assume o repasse.** Quando alguém da equipe responde, pelo app ou pelo celular, numa conversa com repasse pendente, o repasse passa a ser aceito sozinho e quem respondeu aparece como responsável. A fila de repasses deixa de acumular conversas que já foram atendidas. A IA continua fora da conversa até alguém tocar em "Devolver à IA". Saudação automática do aparelho, nota interna e mensagens automáticas não assumem repasse. A novidade entra desligada e será ligada conta a conta.

### Painel: base de dados do painel novo

- **Contadores prontos por dia e por hora.** O sistema passa a poder guardar contagens de mensagens recebidas e enviadas, quem respondeu (IA ou equipe), tempo de resposta, contatos novos, ganhos, perdas e repasses, para o painel novo abrir rápido sem reler as conversas. Nada muda na tela ainda: a contagem entra desligada e será ligada conta a conta.

## [0.86.0] - 2026-12-10

### Suporte dentro do app

- **Abrir chamado pelo Ajuda.** O Ajuda ganha "Abrir chamado" e "Meus chamados". Dá para escolher a categoria, marcar "Isso está me impedindo de trabalhar" e anexar até 5 arquivos (imagem, PDF ou texto, 10 MB cada). O chamado leva junto a tela de onde foi aberto, a versão do app e o navegador, e nunca o conteúdo das conversas.
- **Conversa com o suporte em `Ajuda › Meus chamados`.** Cada chamado vira uma conversa, com anexos e o botão "Marcar como resolvido". Cada pessoa vê os próprios chamados; quem administra a conta também vê os da empresa.
- **Aviso quando o suporte responde.** A resposta chega no sino e, se não for lida, por e-mail. Dá para desligar o e-mail em Configurações › Notificações, em "Resposta do suporte".
- **Disponível para todas as contas**, inclusive em teste, legadas e em modo leitura. Os anexos de chamado não contam no armazenamento da conta.

### Privacidade e medição de uso

- **Medição de uso do site e do app, com escolha.** O site passa a mostrar um aviso de cookies com "Aceitar" e "Recusar", e o rodapé ganha "Preferências de cookies" para mudar a escolha quando quiser. Sem resposta ou com recusa, a visita é só contada, sem cookies e sem nada gravado no navegador.
- **Gravação de sessão só nas páginas públicas.** Com o aceite, a navegação no site e na tela de entrada pode ser gravada, com os campos mascarados. Dentro do app nada é gravado: lá só registramos ações gerais, como qual aba foi aberta, e nunca conversas, nomes, telefones ou e-mails de contatos.
- **Política de Privacidade atualizada** com a seção "Medição de uso do site e do aplicativo" e o novo suboperador.

### Administração da plataforma (uso interno)

- **Painel `/admin` para a equipe do HNBCRM**, restrito a contas autorizadas com e-mail confirmado: visão geral ao vivo (cadastros, empresas, testes, assinaturas, pagamentos, receita mensal recorrente), empresas, usuários, pagamentos, quem está online e a caixa de entrada dos chamados, com notas internas e respostas prontas.
- **Gráficos e indicadores de crescimento e engajamento.** Novos usuários, empresas realmente configuradas (primeiro canal conectado), canais novos conectados, novos pagantes e usuários e empresas ativos por dia, com funil de cadastro até o primeiro pagamento e taxas de ativação, conversão do teste e cancelamento.
- **Tela de testes e renovações.** Quem está em teste, quem está com o teste acabando, quem teve o teste vencido sem assinar e quem não renovou (pagamento atrasado ou cancelado), com plano, dias restantes, canais conectados e última atividade.
- **Estender o teste.** A equipe pode prorrogar o teste de uma empresa em 3, 7, 14 ou 30 dias (até 60 no total), com o motivo registrado; teste já vencido volta a funcionar.
- **Pagamentos com plano e extras.** A lista de pagamentos mostra plano, ciclo, forma de pagamento (cartão ou fatura), valor da assinatura, desconto e extras contratados.

## [0.85.0] - 2026-12-10

### Agenda: acabamento antes de publicar

- **Ligar o prazo do pedido não vence os pedidos antigos de uma vez.** O prazo de resposta dos pedidos aguardando aprovação passa a contar a partir de quando você o liga (ou de quando o pedido chegou, o que for mais recente). Antes, ligar o prazo de 24 horas vencia na hora seguinte todo pedido que já esperava havia mais de um dia. Trocar só o número de horas com o prazo já ligado não reinicia a contagem.
- **Integração não enche o celular do profissional.** Quando uma integração (chave de API, REST ou MCP) marca, remarca ou cancela horários, o profissional continua vendo o aviso no sino, mas sem notificação no celular nem mensagem no Telegram.
- **Lembrete e aviso da agenda saem como foram escritos.** Em conversa com tradução automática, o lembrete, o aviso de mudança e a pergunta de confirmação de cancelamento não são mais traduzidos (a resposta "SIM" do cliente continua sendo reconhecida). O lembrete também não reinicia mais a suspeita de mensagem automática do cliente.
- **Sem duas mensagens automáticas seguidas.** Se o cliente acabou de receber o aviso de mudança de um horário (nas últimas 3 horas), o lembrete daquele horário não sai; o histórico de lembretes mostra o motivo "o cliente acabou de receber o aviso de mudança deste horário".
- **Textos.** O cartão do lembrete diz que a véspera sai a partir da hora escolhida (até cerca de uma hora depois) e explica o que acontece quando o cliente responde, com e sem a confirmação de presença por resposta (que aparece como "em teste" quando ligada).

### Agenda: ajustes de toque no celular

- **Terceira rodada no celular.** Detalhe aberto sobre as Pendências recebe o foco e esconde a fila de baixo para o teclado e o leitor de tela; desfazer uma remarcação é um toque só, diz "Remarcação desfeita" e abre o horário original; a remarcação não oferece o horário atual e avisa quando só um membro do grupo muda; a confirmação de aprovar diz cliente, serviço, dia e hora; título e "Fechar" das folhas ficam fixos com o teclado aberto.

- **Segunda rodada, testada no celular.** Tocar num cartão das Pendências agora abre o detalhe por cima da fila (e fechar volta à fila). Depois de remarcar, o detalhe abre o horário novo e os dois mostram "Remarcado para/de" tocável. O aviso "Desfazer" fica 10 s na tela. As folhas da Agenda mantêm o botão principal e os passos visíveis com o teclado aberto. O botão de perigo ficou legível nos temas escuros. "Chegou" e "Atendido" só aparecem a partir do dia do horário. Horários de aviso e lembrete mostram a hora, "Recusar proposta" deixou de ser verde, e vários ajustes menores de texto, concordância e área de toque.

- **Telas da Agenda mais fáceis de tocar no celular.** Históricos de aviso e lembrete sem encostar na borda, "Verificando se o cliente será avisado…" enquanto o botão espera, botões e campos de hora e data que cabem na tela, interruptores de preferências de aviso com 44 px, avisos de "Desfazer" com os botões embaixo do texto e textos de apoio onde um botão ficava desabilitado sem explicação.

### Agenda: IA, aviso ao cliente e lembrete funcionando juntos

- **A IA mudou o horário, mas a resposta dela não chegou ao cliente.** Se a IA remarca ou cancela um horário marcado a pedido do cliente e a resposta dela não sai (a conversa foi assumida ou pausada no meio, a IA atingiu o limite de respostas, deu erro), o cliente recebe o aviso automático da agenda com a mudança, como se a equipe tivesse feito. Vale só para quem ligou "Avisar o cliente quando a equipe mudar o horário"; o aviso espera alguns minutos para dar tempo de a IA responder e não sai se a resposta dela chegou. Sem o aviso ligado, a equipe continua sabendo pelo aviso "o que a IA fez sozinha na agenda".
- **Sem aviso repetido quando o cliente desiste logo depois da aprovação.** Se a equipe aprova a troca de horário pedida e, antes de o aviso sair, o cliente cancela esse horário pela IA, não sai mais "Seu horário foi cancelado" repetindo o que ele acabou de fazer.
- **Um lembrete por horário, também de manhã.** Com o lembrete da véspera já enviado, o "algumas horas antes" de um horário cedo não sai na manhã do atendimento (ele já foi descartado na noite anterior). A regra era essa; agora a verificação automática confere exatamente isso.
- **Excluir o contato apaga o registro dos avisos e lembretes dele.** O histórico de avisos e lembretes enviados (sem texto nem telefone) sai junto do contato. Excluir só o lead mantém esse histórico, porque o horário continua do cliente e é ele que impede lembrar duas vezes.
### Agenda: o cliente confirma presença respondendo ao lembrete (em teste, desligado por padrão)

- **"Responda SIM" no lembrete.** Com a função ligada, o lembrete de um horário de uma pessoa termina com "Para confirmar presença, responda SIM.". Se a primeira resposta do cliente for um sim curto e claro ("sim", "confirmo", "vou sim", "estarei lá", no máximo seguido de "obrigada", "valeu", "até amanhã"), o horário passa para **Confirmado** e o cliente recebe "Presença confirmada: Corte amanhã, sábado, 13/06, às 09:00. Obrigado!". A confirmação vale até o horário começar.
- **Nada além disso muda sozinho.** "Não vou", "cancela", "sim, mas vou atrasar", uma pergunta, um áudio ou um emoji não confirmam e não cancelam nada: a mensagem segue para a IA ou para a equipe, como hoje. Também não confirma quando alguém da equipe ou a IA escreveu depois do lembrete, quando o horário mudou, foi cancelado ou ainda aguarda aprovação, ou em horários de grupo (o lembrete de grupo sai sem a pergunta). Se a conversa estiver em andamento quando o lembrete sair (alguém escreveu nas últimas 3 horas, a IA está respondendo ou perguntou se pode cancelar), o lembrete sai sem a pergunta: um "sim" ali responde à conversa, não ao lembrete. Se a equipe já tinha confirmado, o cliente recebe a mesma resposta; se a resposta não puder sair pela mesma conversa, o horário é confirmado e a IA (ou a equipe) responde.
- **Equipe.** O painel do horário mostra "Confirmado por Cliente (resposta ao lembrete)" no histórico e o selo "Confirmado" na agenda. Ninguém recebe notificação; a conversa não é pausada e nenhum repasse é aberto. Se o cliente responder ao segundo lembrete do dia depois de já ter confirmado, esse segundo lembrete sai sem a pergunta.
- **IA.** Com a função ligada, a IA só pode dizer que a presença está confirmada quando o horário de fato está confirmado na agenda; "confirmei sua presença" sem a confirmação é barrado.
- **Ainda em teste.** Vem desligado para todas as contas e só a nossa operação liga, conta por conta, depois do teste com a IA real. Desligado, o lembrete e a IA funcionam exatamente como antes.

### Agenda: a IA remarca e cancela a pedido do cliente (em teste, desligado por padrão)

- **Remarcar pela conversa.** Quando o cliente pede para trocar de horário, a IA busca horários livres com o mesmo serviço e o mesmo profissional e oferece as opções. Se a org deixou "Remarcar" em "Propõe", ela registra um PEDIDO de troca para você aprovar e avisa o cliente que o horário antigo continua valendo até lá; em "Marca sozinha", a troca vale na hora e a equipe recebe um aviso.
- **Cancelar sempre com confirmação.** O sistema manda ao cliente uma pergunta fixa, com serviço, dia e hora ("Você confirma o cancelamento do seu horário de terça, 16/06, às 10:00 (Consulta)? Responda SIM para cancelar ou NÃO para manter."), e só cancela se ele responder um sim curto e claro. A opção da tela passou a se chamar **Cancela com a confirmação do cliente**, com uma **antecedência mínima** (padrão 24 horas, 0 = sem mínimo): mais perto do horário que isso, o cancelamento passa pela equipe. Cliente que desiste de um pedido que ainda aguardava aprovação também é atendido pela IA, e a vaga fica livre.
- **Com segurança.** A IA só mexe nos horários do próprio cliente, um por vez, nunca em horário em grupo já marcado nem em serviço que não permite troca; o sistema confere qualquer frase como "remarquei" ou "cancelei" contra a agenda e troca a resposta quando não é verdade.
- **A confirmação vale só para a resposta à pergunta.** Só cancela um sim curto ("sim", "pode cancelar", "confirmo", "isso"…, no máximo seguido de "obrigada", "por favor", "valeu"). Qualquer outra resposta, como "manter, sim", "pode manter", "vou sim", "quero remarcar", "ok obrigado", um áudio, uma pergunta de volta, ou se a conversa seguir para outro assunto, não cancela nada: a IA precisa perguntar de novo. Conversa pausada, assumida pela equipe ou com repasse aberto não tem horário mudado pela IA, e cada cliente tem no máximo duas mudanças pela IA por dia; passando disso, a equipe assume.
- **Ainda em teste.** A função vem desligada para todas as contas e só a nossa operação liga, conta por conta. Enquanto isso, a tela mostra "Em teste" e a IA continua repassando para a equipe os pedidos de remarcar e cancelar, exatamente como antes. A única mudança para todos: uma resposta da IA como "Prontinho, cancelado!" sem nada ter sido cancelado passa a ser barrada.
- **Aviso ao profissional uma vez só.** Quando a IA remarca ou cancela um horário marcado, o profissional recebe o aviso de mudança no horário dele, e o aviso "a IA remarcou/cancelou" vai para quem edita a agenda, sem repetir.
- **Avisos.** A preferência "Agenda: horários que a IA marcou sozinha" virou "Agenda: o que a IA fez sozinha na agenda" e também cobre remarcações, cancelamentos e desistências feitos pela IA.
### Agenda: lembrete ao cliente antes do horário

- **Lembrete automático (desligado até você ligar).** Novo cartão em Configurações › Agenda: "Lembrar o cliente antes do horário". Ligar pela primeira vez pede a sua confirmação no diálogo (fica registrado quem e quando), separada da confirmação do aviso de mudança de horário.
- **Véspera e "algumas horas antes", cada um por si.** A véspera sai na hora que você escolher (padrão 10:00, no fuso da organização); o "N horas antes" (de 2 a 12) é opcional. O lembrete só sai entre 08:00 e 21:00 (a hora da véspera vai de 08:00 a 20:00; um horário cedo de manhã é lembrado na noite anterior), nunca repete: se a véspera saiu, o "horas antes" só sai no próprio dia do atendimento. Ao ligar, nada dispara para o que já passou do momento do lembrete; mudar só a hora da véspera não apaga o lembrete de amanhã. Quem só vê a própria carteira não vê o lembrete de horários de outra carteira. Organizações com muitos horários no dia (até 1.000 lembretes por rodada horária) são cobertas. O texto cita o serviço, o dia e a hora e convida o cliente a responder por aqui se precisar mudar ou cancelar; em grupo, vai uma mensagem só para o titular ("para 2 pessoas").
- **Só pelo WhatsApp conectado por QR code.** Pela API oficial do WhatsApp, Instagram e Messenger o lembrete não sai (o motivo aparece na linha do tempo do horário).
- **Quem não recebe.** Horário marcado depois do momento do lembrete, pedidos aguardando aprovação, cancelados, faltas, atendidos, horários sem lugar, contatos marcados como não cliente ou que pediram para parar, conversas de grupo e números sem WhatsApp. Remarcado: o horário novo recebe o seu lembrete. Cada lembrete (ou o motivo de não ter saído) aparece na linha do tempo do horário.
- **Não confunde a IA nem a equipe.** O lembrete aparece na conversa como "Aviso da agenda", não conta como resposta da equipe e não aciona o Atendente sozinho.

### Agenda: avisar o cliente quando a equipe muda o horário

- **Mensagem automática ao cliente (desligada até você ligar).** Novo cartão em Configurações › Agendamento › Sugestões e IA: "Avisar o cliente quando a equipe mudar o horário". Ligado, quando alguém da equipe remarca, cancela, aprova ou recusa um horário (pela tela, pelo Copiloto, pela API ou pelo MCP), o cliente recebe uma mensagem curta na conversa que já tem com você pelo WhatsApp, Instagram ou Messenger, com o serviço, o dia e a hora. A mensagem nunca leva o nome do profissional, a sala, o preço nem o motivo do cancelamento. Em grupo, vai uma mensagem só, para quem marcou. Você escolhe em quais dos quatro casos avisar e vê a mensagem exata antes de ligar. Quem ligou e quando fica registrado. Nenhuma conta foi ligada automaticamente.
- **Quando não avisa.** Mudanças feitas pelo próprio cliente ou pela IA (o cliente já soube pela conversa; se a IA remarcar ou cancelar e a resposta dela não chegar ao cliente, o aviso é enviado no lugar), horários novos marcados pela equipe, fechamento de sala e "Desfazer" não geram mensagem; desfazer logo depois cancela o aviso que ainda não saiu. Também não sai mensagem quando o contato é marcado como não cliente, não tem conversa, a conversa é de grupo, o canal está desconectado, a janela de 24 horas da API oficial do WhatsApp fechou (nunca é usado modelo de mensagem), o cliente pediu para não receber mensagens ou a conta está em modo leitura. O painel do agendamento mostra "Cliente avisado pelo WhatsApp" ou o motivo de não ter avisado.
- **"Não avisar desta vez".** Ao cancelar pelo painel, a folha mostra se o cliente será avisado e por qual canal, com a opção "Não avisar desta vez". O Copiloto diz na prévia se vai avisar (peça "sem avisar o cliente"), Pela API e pelo MCP o cliente só é avisado quando a chamada pede (`notifyCustomer: true`): uma integração que sincroniza a agenda não dispara mensagens sozinha. No inbox, a mensagem aparece com o selo "Aviso da agenda"; ela não pausa a IA, não interrompe a resposta que a IA estava preparando, não conta como resposta da equipe e não esconde uma pergunta do cliente ainda sem resposta.
- **Duas mudanças seguidas, uma mensagem certa.** Se a equipe mudar o mesmo horário de novo antes de o aviso sair (cerca de 10 segundos), o cliente recebe uma mensagem só, a partir do horário que ele conhecia; se o horário voltar ao original, nada é enviado. "Não avisar desta vez" quer dizer que você avisa o cliente por outro meio: a próxima mensagem automática parte do horário que ficou depois disso (por exemplo, remarcar das 10:00 para as 14:00 sem avisar e, depois, para as 15:00 avisando manda "de 14:00 para 15:00"). O mesmo vale para mudanças pela API/MCP sem pedir aviso. Se o próprio cliente mudar esse mesmo horário (pela IA ou pelo link) antes de o aviso da equipe sair, nada é enviado; se ele só cancelar um pedido de remarcação, o aviso da equipe sobre o horário original sai normalmente. Pedidos de remarcação aprovados ou recusados seguem a mesma regra: recusar, desfazer e recusar de novo manda um aviso só. Qualquer sequência de mudanças e desfazeres nesse intervalo resulta em no máximo uma mensagem, que descreve a diferença entre o que o cliente sabia e como o horário ficou (por exemplo, remarcar, cancelar e desfazer o cancelamento avisa a remarcação; cancelar, desfazer e cancelar de novo manda um aviso só). Desfazer depois que o aviso saiu não manda correção: o Copiloto avisa que o cliente já foi informado, para combinar pela conversa, inclusive quando o aviso é de uma mudança anterior que o desfazer tornaria errada.

### Agenda e Carteira por responsável

- **Profissional restrito pela Carteira recebe os avisos do horário dele.** "A IA marcou sozinha" e "tirou da sua agenda"/cancelado/desfeito chegam mesmo quando o cliente é de outra carteira (antes o aviso era descartado).
- **Quem só vê a própria carteira não vê o nome de clientes de outras na prévia de fechamento de sala/dia**: aparece "Cliente de outra carteira" (as contagens ficam e o fechamento continua permitido). Também não resolve conflito de horário de cliente de outra carteira.
- **Aviso de pedidos vencidos** sem a contagem da organização para quem vê só a própria carteira.
- **Preço do serviço e motivo/autor do fechamento** passam a seguir a permissão de ver toda a agenda, igual no aplicativo e na API: quem tem "ver toda a agenda" ou mais, mesmo restrito pela Carteira, vê o preço do serviço na API e o motivo e o autor do fechamento na Agenda (app e API); quem só vê a própria agenda segue sem eles.

### Agenda: o profissional é avisado quando outra pessoa mexe no horário dele

- **Marcou, remarcou ou cancelou o horário de um profissional? Ele recebe o aviso.** Quando outra pessoa (um colega da equipe, o Copiloto, a API/MCP ou a IA) marca, remarca ou cancela um horário em que o profissional é o dono, ele recebe um aviso no sino e no Telegram, por exemplo "Marina remarcou: Corte, de ter, 10/12/2026 às 14:00 para qua, 11/12/2026 às 09:00". O aviso traz serviço, dia e hora (no fuso da organização) e quem fez, nunca o telefone nem o nome do cliente, e abre o agendamento. Aprovar um pedido pendente conta como marcar; se a remarcação troca de profissional, o antigo recebe "tirou da sua agenda" e o novo "passou para a sua agenda"; um grupo gera um aviso só ("grupo de 3 pessoas"); desfazer a marcação ou a remarcação avisa a reversão.
- **Quando NÃO avisa.** Quando quem fez é o próprio profissional; quando a IA marca sozinha (esse caso já tinha aviso próprio); quando o pedido ainda aguarda aprovação (também tem aviso próprio); horário que já passou; e atos em massa: fechar sala ou dia, resolver conflito, cliente excluído e vencimento de pedido. Trocar só a sala não avisa. A marcação feita pela confirmação do WhatsApp ainda não avisa o profissional (o aviso dela vai ao responsável pela conversa). Profissional removido da equipe ou sem acesso à Agenda não recebe.
- **Trocar o profissional e desfazer também avisam.** Trocar o profissional sem mudar a hora avisa o que saiu ("tirou da sua agenda") e o que entrou ("passou para a sua agenda"); desfazer um cancelamento ou uma aprovação avisa que o horário voltou ou saiu.
- **Já vem ligado**, com uma preferência própria em Configurações › Notificações: "Agenda: mudanças nos meus horários" (sino, push e Telegram, cada um com o seu interruptor), também para quem usa "Só o que é comigo". Ao publicar, os profissionais das organizações com a Agenda ligada passam a receber. Se o horário saiu da agenda do profissional, o aviso abre a Agenda no dia; nos demais, abre o agendamento.
- Ajuste de texto: "Pedidos de horário seus venceram sem resposta" agora diz "Seus pedidos de horário venceram sem resposta".

### Agenda: prazo para o pedido sem resposta

- **Pedido que ninguém aprova agora pode vencer e liberar o horário.** Em Configurações › Agenda, em **Pedidos aguardando aprovação**, escolha entre "Vence só quando o horário passar" (como sempre foi) e "Vence depois de um prazo", de 1 a 168 horas (a tela sugere 24). Passado o prazo, o pedido (da IA ou do link, inclusive o de remarcação e o de grupo) vence: a vaga volta a ficar livre para outro cliente, o pedido continua na fila de pendências como "Proposta vencida" para a equipe recusar ou marcar de novo, e nada é cancelado. Num pedido de remarcação, o horário original continua valendo. O prazo nasce desligado: sem escolher um, os pedidos continuam segurando a vaga até o horário passar, como antes.
- **A equipe é avisada quando pedidos vencem.** Um aviso por vez, com a conta ("3 pedidos de horário venceram sem resposta"), para quem tem permissão de editar a agenda e para o profissional dono do horário; vale também para o pedido que venceu porque o horário passou, e isso já vale para TODAS as organizações com a agenda ligada, com ou sem prazo (antes ninguém era avisado). O profissional que não edita a agenda recebe o texto sem número. Usa a mesma opção de "horários para aprovar" das preferências de notificação.
- **Pedido vencido não atrapalha mais o cliente.** Quem pede de novo o mesmo horário recebe uma reserva nova (antes, voltava o pedido vencido) e o pedido vencido deixa de bloquear outros horários do mesmo cliente. Tentar aprovar um pedido vencido mostra "venceu sem resposta e o horário foi liberado".

### Agenda: o aviso ao cliente aparece em toda ação da equipe

- **A tela avisa antes de o cliente receber a mensagem.** Com o aviso ao cliente ligado, remarcar, aprovar, recusar e escolher outro horário num conflito mostram, como cancelar já mostrava, a linha "O cliente será avisado pelo WhatsApp" com a opção "Não avisar desta vez". Cancelar um conflito também. Aprovar e recusar continuam de um toque para quem não usa o recurso (ou quando o cliente não seria avisado); só quando haveria mensagem aparece uma confirmação curta. O botão de confirmar espera a linha carregar, e a opção "Não avisar desta vez" volta desmarcada a cada abertura.
- **Desfazer depois do aviso.** Se o cliente já recebeu o aviso de cancelamento, recusa ou remarcação, "Desfazer" explica que desfazer não avisa de novo e oferece "Abrir conversa" para combinar com ele; se o aviso ainda não saiu, diz que ele será cancelado.
- **Configurações.** O cartão do aviso ao cliente passa a dizer que por integração (API ou MCP) o cliente só é avisado quando a chamada manda `notifyCustomer: true`, e que marcar horário novo e fechar sala não avisam.

### Agenda: serviço arquivado e cliente excluído

- **Serviço arquivado não prende mais os horários já marcados.** Depois de arquivar um serviço, a equipe continua podendo remarcar os horários futuros dele (a tela de remarcar mostra os horários livres normalmente), trocar a sala ou o profissional, desfazer e resolver conflitos, com a duração, as folgas e as exigências que o serviço tinha ao ser arquivado. Marcar um horário NOVO com serviço arquivado continua bloqueado, agora com a mensagem "Este serviço está arquivado: não dá para marcar horário novo com ele…", que explica como reativar. A IA do atendimento não remarca horário de serviço arquivado (o cliente recebe a resposta de sempre e a equipe decide).
- **Excluir um cliente libera a agenda dele.** Ao excluir um contato (sozinho ou junto do lead), os horários dele que ainda iam acontecer e os pedidos aguardando aprovação são cancelados automaticamente e a vaga fica livre para outro cliente. Num horário em grupo, os acompanhantes saem junto. Nenhuma mensagem é enviada, porque o cliente não existe mais; o cancelamento aparece no Histórico de alterações como "cliente excluído", sai pelo webhook `appointment.cancelled` e não pode ser desfeito. Se algum cancelamento não puder ser feito, o horário aparece nas pendências da Agenda para a equipe resolver. Os atendimentos que já começaram ou já passaram continuam no histórico, sem o nome nem as anotações do cliente. Excluir só o lead, mantendo o contato, não cancela nada: o horário continua do cliente.

### Agendamento: IA não marca grupo como uma pessoa só e não confirma horário que não existe

- **"Eu e a Ana, juntas" agora é pedido para duas pessoas.** Quando o cliente cita outra pessoa junto no próprio pedido ("eu e a Ana, juntas", "pra mim e pra ela", "a Ana e eu queremos", "nós duas queremos", "meu marido e eu gostaríamos", "massagem de casal"), a IA não consulta horários de uma pessoa só: se ela não disser quantas pessoas são, o sistema faz a IA perguntar antes. Quem marca só para si e só comenta outra pessoa continua sem ser perguntado ("a Ana me indicou", "eu e a Carla somos amigas", "eu e a Bia trabalhamos juntas", "eu e o pai dela vamos levar").
- **A pergunta tem saída.** Depois que a IA pergunta, a resposta do cliente vale: "Não, é pra mim" segue para os horários de uma pessoa, sem a IA perguntar de novo até passar para a equipe; "duas", "2", "eu e ela" ou "sim, as duas" fazem a IA buscar horários para esse número de pessoas.
- **A pergunta "As duas no mesmo horário?" não vira mais aviso padrão.** O sistema lia "as duas" e "para vocês três" como 2h e 3h da manhã e trocava a pergunta da IA por "Para mais de uma pessoa a equipe confirma o horário". Hora de verdade continua sendo lida ("quinta às duas", "vocês três da tarde").
- **A IA não concorda com horário que não está na agenda.** Se o cliente diz "minha sessão de quinta já está marcada" e não há nada no nome dele, a IA agora sabe disso e responde que não encontrou horário marcado por este número, oferecendo verificar com a equipe ou ver os horários disponíveis. Se ela insistir em confirmar, a resposta é trocada por "Não encontrei horário marcado por este número. Já avisei a equipe para conferir…" e a equipe recebe o repasse (o cliente pode ter marcado por outro número ou em nome de outra pessoa). Horário ligado só ao lead, compromisso da agenda antiga e atendimento de hoje (atendido ou falta) contam como horário do cliente.

### Agenda: exceções por data e cartão no Painel

- **Feriados, folgas e horários especiais agora se criam pela tela.** Em Configurações › Agenda › Feriados e fechamentos, o botão **Nova exceção** abre uma folha (no celular, de baixo para cima) com quatro opções: **Fechar** o dia, **Horário especial** (troca o horário normal só naqueles dias, como um sábado mais curto), **Dia extra** (abre um horário a mais num dia em que o recurso não atende) e **Bloquear intervalo** (fecha só um trecho, como uma reunião). Vale para uma sala, um profissional ou um equipamento; quem gerencia a agenda também escolhe todos de um tipo (todas as salas) ou a agenda inteira. Datas de um dia ou de um período de até 60 dias, com motivo opcional.
- **Sempre com prévia antes de gravar.** A folha mostra quantos agendamentos são afetados e o que acontece com cada um (muda para outra sala, fica sem lugar e vai para as pendências, ou "a definir quando fechar" acima de 40), e só grava depois da sua confirmação. Se a situação mudar enquanto você confere, a prévia é refeita e pede nova conferência. Os clientes não são avisados automaticamente.
- **Avisos úteis.** Se o dia já tem horário especial para aquele recurso, a folha avisa que os horários se somam; se o dia está fechado, avisa que o horário novo não vale enquanto o fechamento existir. Bloqueios do mesmo dia aparecem numa linha só e a remoção diz tudo o que sai, porque remover apaga todos os do mesmo tipo naquele dia.
- **A lista mostra o que está programado.** As exceções de hoje em diante aparecem agrupadas por data, com tipo, sala ou profissional, horários e motivo, e cada uma pode ser removida (também com prévia quando há horários marcados dentro). O fechamento em lotes mostra o andamento e o resultado.
- **Painel inicial com a agenda do dia.** Com o agendamento ligado e acesso à agenda, o Painel ganhou o cartão **Agenda de hoje**: próximos horários (hora, cliente, serviço e situação), a contagem de pendências (para aprovar, sem lugar, sem desfecho) com atalho para a fila e o botão **Marcar horário**. Sem o agendamento ligado, ou sem acesso à agenda, o cartão não aparece.

### Agenda: rotina horária de "sem desfecho"

- **Um agendamento com problema não trava mais os outros.** Se um agendamento específico der erro durante a rotina que marca atendimentos sem desfecho (ou que vence propostas), ele é pulado e registrado, e os demais da conta seguem normalmente; antes, todos da mesma leva ficavam sem marca a cada hora.
- **Rotina mais robusta em contas grandes.** A varredura passou a ler uma faixa por vez e continuar em seguida, respeitando o limite do banco de dados. Nada muda para quem usa a agenda.

### Agenda: ajustes de tela

- **Agendamento sem sala/profissional não oferece mais ações que não valem.** Sem lugar, o painel e o cartão rápido da grade deixam de mostrar Aprovar, Confirmar e Chegou e passam a oferecer Resolver, trocar, remarcar ou cancelar; depois do horário, Atendido e Faltou continuam (eles encerram o conflito). Num pedido de grupo, Aprovar também some quando outra pessoa do grupo está sem lugar. Quando você já resolveu "por fora", as ações seguem como antes.
- **Serviço: sem opções que ainda não funcionam.** "O link público pode oferecer", "O cliente pode remarcar", o selo "Link público" da lista e as menções ao link nos textos de ajuda saíram até a função existir; o que já estava gravado não muda ao salvar.
- **Aviso quando faltam compromissos na tela.** Se o período tem mais compromissos do que cabem, a Agenda avisa para reduzir o período, em vez de cortar sem dizer.
- **Marcar horário sem permissão diz isso.** Quem não pode marcar horário vê "Você não tem permissão para marcar horário" (e a quem pedir), em vez de "Nenhum serviço cadastrado"; com a agenda desligada, a folha diz isso. O atalho para configurar serviços só aparece para quem administra a agenda.

### Agenda: endurecimento

- **Fuso horário inválido não é mais aceito.** Em Configurações da organização e no assistente de configuração, um fuso que não existe (por exemplo "Brasilia" ou "America/Sao Paulo") agora é recusado com uma mensagem clara; antes ele era gravado e derrubava a leitura da Agenda inteira. Use o formato Região/Cidade, como America/Sao_Paulo. O fuso é gravado com a caixa corrigida ("america/sao_paulo" vira "America/Sao_Paulo"). Se a sua organização já tinha um fuso inválido salvo, o Perfil da organização avisa e pede para escolher um da lista, mas os outros campos continuam podendo ser salvos (o fuso antigo é mantido como está e a Agenda dessa organização continua com erro até alguém corrigir); a correção passa mesmo com agendamentos futuros, e a mensagem do servidor aparece no aviso em vez de um erro genérico. Ao corrigir, escolha o fuso que a empresa realmente usava: os horários já marcados não são recalculados.
- **Quem só vê a própria agenda não enxerga mais motivo e autor dos fechamentos nem o preço dos serviços** na configuração da Agenda. Quem vê toda a agenda continua vendo. Vale também para a API (`GET /scheduling/services`).

### Agendamento: aviso quando a IA marca sozinha e teto diário da IA

- **Aviso quando a IA marca sozinha.** Com "a IA marca sozinha" ligado, cada horário que ela marca sem passar pela equipe gera o aviso "A IA marcou um horário sozinha", com o dia, a hora e o serviço (sem o nome do cliente). Ele vai ao profissional daquele horário e a quem pode editar a Agenda, pelo sino e, conforme a sua preferência, no aparelho e no Telegram. Tocar no aviso abre a conversa em que o cliente escolheu o horário. Não há aviso para marcações da equipe, para pedidos que aguardam aprovação nem para o horário que alguém da equipe aprovou no rascunho da IA. O aviso tem preferência própria, "Agenda: horários que a IA marcou sozinha", ligada por padrão.
- **Teto de horários que a IA marca sozinha por dia.** Novo campo em Configurações › Agendamento › Sugestões e IA: "Teto de horários que a IA marca sozinha por dia (toda a empresa)", com padrão de 20 (de 0 a 200; 0 desliga o teto). Conta só o que a IA marcou sozinha no dia, inclusive se foi cancelado depois. Pedidos que nasceram aguardando aprovação e horários aprovados por alguém da equipe não contam. Passou do teto, a IA continua atendendo e registrando os pedidos, mas os próximos do dia aguardam a sua aprovação, como na primeira visita, e o histórico de alterações registra o motivo. A equipe recebe uma vez por dia o aviso "A IA atingiu o teto de N marcações de hoje". O dia segue o fuso da sua conta e a contagem zera à meia-noite. O cliente recebe a mesma resposta de qualquer pedido pendente e não fica sabendo do teto.

## [0.84.3] - 2026-12-10

### Cobrança

- **O dono fica sabendo na hora quando um cartão é recusado.** Assim que o Asaas avisa que o cartão de uma conta foi recusado numa cobrança, o dono recebe um e-mail com o nome da conta, o valor e o número da cobrança (um aviso por recusa nova; se o Asaas repetir o mesmo aviso, o e-mail não se repete). O nome da conta vai com os números mascarados. Antes ele só sabia 48 h depois, pelo alerta de renovação parada. O aviso ao cliente não muda, e contas legadas e em silêncio continuam fora.

## [0.84.2] - 2026-12-10

### Cobrança

- **O dono é avisado quando a cobrança automática para.** Três alertas novos por e-mail: o webhook do Asaas desligado ou interrompido (pagamentos deixam de chegar ao app), renovação parada (ciclo vencido sem pagamento processado, ou pagamento confirmado no Asaas que o app não registrou) e atraso com os 7 dias de carência vencidos. Os alertas só avisam: nenhuma conta é cortada nem alterada por eles.
- **Relatório de cobrança mostra o atraso.** Cada conta ganha a situação do pagamento, o fim do ciclo, a carência e se ela já venceu. O relatório também lista contas em teste com assinatura nunca paga, para o dono decidir o que fazer.
- **Aviso de atraso mais claro.** A mensagem diz que a conta segue funcionando, mas pode passar para modo só leitura se o atraso continuar, sem prometer prazo.
- **Contas legadas e parceiras não assinam sozinhas.** Conta legada, conta em silêncio e conta antiga sem dados de cobrança não conseguem mais abrir o checkout (cartão ou fatura): veem "Para assinar nesta conta, fale com a gente". Conta parceira também não reativa a assinatura sozinha. A assinatura dessas contas continua sendo feita pelo dono.
- **"Cobrança a caminho" espera o ajuste.** Se há um upgrade ou um checkout em andamento, o aviso é adiado para não anunciar um valor que está mudando. Na última rodada antes da cobrança ele sai com o valor atual.
- **Conferência da assinatura contra o Asaas.** Nova operação do dono, só de leitura, compara cada assinatura com o que o Asaas cobra (valor, ciclo, forma de pagamento, data) e lista as diferenças. Deve rodar antes da primeira renovação real, em 09/01/2027.
- **Correção do espelho da assinatura.** Nova operação do dono que realinha o valor e a data da próxima cobrança guardados no HNBCRM com o que o Asaas cobra, uma conta por vez e com simulação antes. Recusa os casos duvidosos (atraso, troca em andamento, cancelamento).

Esta entrada exige deploy do backend.

## [0.84.1] - 2026-12-09

### Cobrança

- **A assinatura e as cobranças no Asaas passam a mostrar o plano contratado.** Quem assinou no cartão pela página de pagamento do Asaas tinha a assinatura e as cobranças mensais sem descrição. Agora a assinatura mostra o plano, o ciclo e os adicionais (por exemplo, "HNBCRM Essencial mensal + 2 canais extras + Grupos com IA"), as próximas cobranças saem com essa descrição e ela se atualiza sozinha quando o plano, os canais ou o ciclo mudam. Uma cobrança que já tinha sido gerada fica como estava. Valor e data de cobrança não mudam.

## [0.84.0] - 2026-12-09

### Pagamento por cartão com cobrança automática

- **Assinar no cartão, sem fatura todo mês.** Em Configurações › Uso e fatura, a assinatura ganha a opção de cartão com renovação automática. O cartão é digitado na página de pagamento segura do Asaas e nunca passa pelo HNBCRM. A fatura (Pix, boleto ou cartão avulso) continua disponível para quem preferir. O cartão está sendo liberado aos poucos, conta por conta.
- **Cobrança na hora e fim do teste ao pagar.** Quem cadastra o cartão durante o teste grátis é cobrado no mesmo dia, e o plano começa assim que o pagamento é confirmado: o teste acaba nesse momento e o ciclo mensal (ou anual) conta a partir daí. Enquanto o pagamento não confirma, nada muda e o teste continua valendo.
- **Fatura no teste vence no dia.** Quem escolhe pagar por fatura durante o teste recebe a fatura com vencimento no mesmo dia da assinatura, pela mesma regra do cartão. Vale para todas as contas novas que assinarem; quem já paga não é afetado.
- **Página de pagamento já preenchida.** Nome, CPF ou CNPJ, e-mail, celular e endereço vão preenchidos para a página do Asaas. O endereço é pedido pelo CEP: cidade, estado e rua vêm da busca, e basta completar o número. Se a busca de CEP estiver fora do ar, a assinatura segue sem o endereço.
- **Canais e Grupos com IA já na assinatura.** Ao assinar, dá para escolher quantos números extras quer conectar (R$ 79 por mês cada) e ligar o adicional Grupos com IA. A página de pagamento mostra cada item numa linha. Em Números conectados, quando a conta chega ao limite de números, o botão "Adicionar canal" leva direto para a contratação.
- **Upgrade justo, sem nova página.** Subir de plano ou adicionar canais no meio do ciclo cobra só a diferença proporcional aos dias que faltam, no cartão já cadastrado (ou numa fatura da diferença, para quem paga por fatura). A data da próxima cobrança não muda e o plano novo vale assim que a diferença é paga. Diferenças abaixo de R$ 5 entram sem cobrança. Reduzir o plano, tirar canais ou trocar entre mensal e anual vale a partir do próximo ciclo, sem devolução. Se o cartão recusar, nada muda e a tela diz o valor recusado.
- **Trocar o cartão ou passar da fatura para o cartão.** Em Uso e fatura, quem paga pode trocar o cartão ou mudar a forma de pagamento sem perder o plano: a assinatura antiga só é encerrada depois que a nova é confirmada.
- **Reativar com o cartão salvo.** Quem cancelou e muda de ideia antes do fim do ciclo reativa sem abrir a página de pagamento: o mesmo cartão é usado e a próxima cobrança cai no dia em que o ciclo pago acabaria. Sem cartão salvo, abre a página de pagamento como antes.
- **Reembolso total em 7 dias.** O pedido de reembolso dos 7 dias devolve o primeiro pagamento e também as diferenças de upgrade pagas nesse período, e a tela mostra o que vai voltar antes de confirmar.
- **Cartão recusado avisa.** Quando a cobrança automática não passa, os administradores recebem o aviso "Não conseguimos cobrar o seu cartão" com o caminho para trocar o cartão. O aviso não pode ser desativado, porque protege a conta.
- **Contas legadas e parceiras não mudam.** Contas fora da cobrança pelo HNBCRM continuam sem nenhuma cobrança, aviso ou opção nova.

### Avisos de cobrança por e-mail

- **Avisos de cobrança separados em classes.** Em Configurações › Notificações, "Avisos do plano" continua cuidando só do uso (franquia, teto, fim do teste). Cobrança a caminho, pagamento confirmado (recibo) e confirmações de troca de plano passam a ser avisos próprios e podem ser desativados. Falha de pagamento, modo leitura, cancelamento e reembolso são obrigatórios: protegem a conta e não têm como desativar.
- **Desativar com 1 clique.** Os e-mails de cobrança e recibo trazem o link "Desativar" no rodapé e o cabeçalho de descadastro do próprio e-mail (Gmail e Apple Mail mostram o botão "Cancelar inscrição"). Nada muda ao abrir a página: só o clique em Desativar age, e dá para reativar na mesma tela.
- **Lembrete "cobrança a caminho".** Os administradores de quem paga por fatura recebem um aviso 3 dias antes da renovação mensal (7 dias antes da anual), uma vez por ciclo, com valor e data. Não sai quando há cancelamento ou troca de plano em andamento.
- **Recibo mais completo.** O aviso de pagamento confirmado mostra a forma de pagamento e a próxima cobrança.
- **Forma de pagamento certa para quem paga a fatura no cartão.** O aviso e o recibo de quem paga por fatura agora dizem "Fatura (Pix, boleto ou cartão)", porque a fatura também aceita cartão.
- **Mudança deliberada: quem desligou "Avisos do plano" volta a receber por e-mail os avisos de falha de pagamento, modo leitura, cancelamento e reembolso.** Antes, desligar essa opção também calava esses e-mails, e pausa ou horário de silêncio os descartava. Agora eles chegam sempre. Contas legadas e VIP (sem cobrança por aqui) continuam sem nenhum desses avisos.
- **Quem tinha "Avisos do plano" desligado passa a receber recibos e confirmações de troca.** Eles agora são a classe nova "Cobrança e recibos", ligada por padrão, e dá para desligar em Configurações › Notificações ou pelo link "Desativar" do e-mail.

### Termos de Uso

- **Termos de Uso atualizados** com as regras do cartão com renovação automática: cobrança imediata ao cadastrar o cartão ou pagar a fatura no teste, troca de cartão, upgrade, cancelamento, reembolso e avisos por e-mail. O upgrade cobra só a diferença proporcional, sem mudar a data da cobrança, e canais extras e Grupos com IA seguem a mesma regra. Quem já aceitou os Termos não precisa aceitar de novo.

### Configuração inicial

- **O assistente de configuração inicial abre só para quem criou a empresa.** O administrador convidado depois (por exemplo, o cliente de uma conta montada por um parceiro) entra direto no app. Conta já em uso (com número conectado, conversa ou mais de uma pessoa na equipe) também não abre o assistente sozinha, e quem chega por um link (por exemplo, para a tela de pagamento) vê a página pedida, com o aviso "Configuração inicial pendente" quando for o caso.

## [0.83.0] - 2026-12-08

### Carteira por responsável (base)

- **Preparação do módulo "Carteira por responsável".** Cada número conectado passa a poder ter responsáveis (até 5 pessoas). Com o módulo ligado, quem tem o papel de atendente só vê as conversas dos números de que é responsável, as conversas atribuídas a ele e as de leads atribuídos a ele: lista, busca, contadores de não lidas, mensagens, anexos, grupos e publicações programadas em grupo. Administradores e gerentes continuam vendo tudo. O módulo vem desligado e nada muda para as contas que não o ligarem; a tela para ligar e para escolher os responsáveis chega numa próxima etapa.
- **Leads, funil, contatos, tarefas e agenda entram na carteira.** Com o módulo ligado, o atendente vê no funil só os leads dos números dele (ou atribuídos a ele), só os contatos desses leads ou criados por ele, só as próprias tarefas e as dos leads dele, e só os repasses dirigidos a ele ou das conversas dele. Na agenda, o horário ocupado por outra pessoa aparece como ocupado, sem os dados do cliente.
- **Cada número tem a sua conversa com o cliente.** Com o módulo ligado, quando o mesmo cliente fala com dois números da empresa, cada número fica com o seu lead e a sua conversa. Antes a conversa mudava de número, o que mostraria o histórico de um atendente ao outro. Administradores e gerentes veem os dois leads do cliente no funil.
- **A IA continua atendendo.** A carteira é definida pelo número, não pela atribuição do lead: o Atendente IA segue respondendo normalmente nos números com responsável.
- **A carteira vale também fora da tela.** Com o módulo ligado, o atendente só recebe avisos (sino, notificação no celular, Telegram e e-mail) do que é da carteira dele, o Copiloto só responde sobre os clientes dele, e uma chave de API criada por ele só enxerga a carteira dele. Relatórios do Telegram, números do painel e campanhas seguem a mesma regra: ele só vê e opera as campanhas dos números dele. Quando o responsável de um número muda, os avisos antigos somem para quem saiu. O resumo diário por e-mail, que traz números da conta inteira, deixa de ser enviado ao atendente.
- **Exportação, importação e histórico ficam com administradores e gerentes.** Com o módulo ligado, o atendente não exporta nem importa dados da conta, não vê o histórico de alterações e não cria campanha para um segmento da conta inteira. No Copiloto, as ações de grupos também ficam com administradores e gerentes por enquanto.
- **Captura de leads do site não muda.** Formulários e integrações que criam leads continuam funcionando com a chave de qualquer membro: o lead sempre entra.
- **Corrigido: avatar de membro.** Trocar a foto de um membro não aceita mais um arquivo de outra conta nem apaga um arquivo que não seja a foto anterior.
- **Onde ligar.** Em Configurações › Números conectados há o novo cartão "Carteira por responsável". Ligar pede confirmação, porque muda o que cada atendente vê. Em cada número (WhatsApp, Instagram e Messenger) aparece "Responsáveis", onde o administrador escolhe até 5 pessoas. Número sem responsável mostra um aviso: com o módulo ligado, só administradores e gerentes veem as conversas dele.
- **Filtro por número na lista de conversas.** Administradores e gerentes veem, no filtro por conta, o nome dos responsáveis de cada número. O atendente que ainda não é responsável por nenhum número vê um aviso próprio em vez de uma lista vazia sem explicação.
- **Filtro por número no funil.** Com o módulo ligado, administradores e gerentes ganham no funil o filtro "Número", com o nome dos responsáveis ao lado de cada um: dá para ver a carteira de um atendente de cada vez. Os contadores dos funis acompanham o filtro.
- **O Copiloto fala "na sua carteira".** Para o atendente com a carteira ligada, os totais que o Copiloto informa são os da carteira dele, e agora ele diz isso em vez de "na organização".
- **Aviso do atendente sem número.** O texto passou a ser "Nenhum número ativo na sua carteira", que também vale para quem só é responsável por um número desativado.

### Segurança

- **Corrigido: histórico de alterações só para quem tem a permissão.** O Histórico de alterações e o quadro de atividade recente do painel liam o histórico da conta para qualquer membro. Agora só quem tem a permissão de ver o histórico (administradores e gerentes, por padrão) recebe os registros; para os demais, o quadro do painel deixa de aparecer. Vale para todas as contas, com ou sem a Carteira por responsável.
- **Histórico diz qual módulo mudou.** Ao ligar ou desligar um módulo, o histórico de alterações mostra o módulo e o estado novo (por exemplo, "Carteira por responsável: ligado") em vez da lista de todos os módulos.

### Atendente IA: modo "Só classificar"

- **Novo modo: a equipe conversa, a IA só classifica.** Em Configurações › IA, o Atendente IA ganhou uma terceira opção ao lado de "Sugerir respostas" e "Responder sozinha": **Só classificar**. A IA acompanha a conversa, classifica o lead (temperatura quente/morno/frio, qualificação, valor estimado e os campos que você pediu para capturar) e move de etapa no funil. Quem responde ao cliente é a equipe: nesse modo a IA não envia mensagem e não deixa rascunho por conta própria.
- **Acompanha os dois lados da conversa.** A classificação roda quando o cliente escreve e também quando a equipe responde, pelo sistema ou pelo WhatsApp do próprio celular: o que o corretor diz ("te mando a proposta", "visita sábado") conta tanto quanto a fala do cliente. Uma troca rápida de mensagens vira uma análise só (a IA espera a conversa dar uma pausa de pelo menos 1 minuto). Nota interna, campanha, boas-vindas automáticas e grupos não disparam nada, e a IA só começa a classificar depois que o cliente falou pelo menos uma vez. Para não gastar atendimento à toa, a fala da equipe só dispara a análise quando o cliente escreveu nos últimos 30 dias, e respostas enviadas por outro aplicativo no Instagram ou Messenger (robôs de resposta, respostas automáticas do Business Suite) não contam como fala da equipe.
- **Não atrapalha quem está atendendo.** A classificação continua mesmo com a conversa assumida por uma pessoa, com o lead atribuído a alguém da equipe ou com repasse aberto. Ela não abre repasse (nem por palavra-chave, nem por falha, nem por limite de uso), não marca follow-up e não fecha negócio: mover para etapa de ganho ou perda continua sendo decisão da equipe.
- **Rastro e integrações.** Cada mudança de temperatura, qualificação ou etapa aparece no histórico do lead e no Histórico de alterações, e sai pelos webhooks `lead.updated`, `lead.qualification_updated` e `lead.stage_changed`.
- **O que continua valendo.** IA ligada na conta, contato marcado como "não é cliente", pedido do contato para não ser atendido por IA, plano em modo leitura, franquia de atendimentos e teto de gastos: em qualquer um desses casos a classificação simplesmente não roda. Um contato que a IA analisou conta como um atendimento IA no mês (uma vez por contato, mesmo quando a análise conclui que nada mudou).
- **Na tela.** A lista e o cabeçalho da conversa mostram "IA só classificando". Nas configurações do atendente, o que não se aplica ao modo (follow-up, resposta por voz, limites de resposta, palavras de repasse, proteção contra robôs e horário) aparece com um aviso em vez dos campos. "Pedir resposta sugerida" continua disponível quando alguém da equipe quiser um rascunho.
- **Copiloto e integrações** aceitam o novo valor (`classify`) ao ler ou trocar o modo do atendente.

### Cobrança

- **Corrigido: pagamento confirmado depois não encurta mais o ciclo.** No cartão, o aviso de "recebido" chega semanas depois do de "confirmado". Se o de um ciclo anterior chegasse depois do atual, a data de fim do ciclo voltava um mês. Agora o fim do ciclo nunca recua, e o aviso de recebimento de um pagamento que já abriu o ciclo só atualiza a fatura, sem reabrir o período nem avisar de novo. Um pagamento atrasado de um ciclo anterior também não apaga mais o aviso de fatura vencida do ciclo atual, mas pagar a fatura vencida sempre tira a conta do atraso. Na troca de plano anual para mensal, a primeira mensal paga antes da data da troca já fecha o ciclo em um mês.

### Atendente IA: "hoje" e "amanhã" no dia certo

- **A IA não repete mais um "amanhã" escrito na véspera.** Cada mensagem do histórico que o Atendente IA lê agora traz dia da semana, data e hora no fuso da sua conta (por exemplo "dom 22/11 22:29"). Antes ele via só um número, então, quando o cliente agradecia no próprio dia do horário marcado, a IA respondia "te espero amanhã às 10h". Só isso não bastou: com a data em cada mensagem a IA ainda errava o caso do "obrigada" depois do horário (agora dizia "te espero hoje às 10h", 5 de 6 respostas erradas na medição estrita; sem data eram 4 de 4), e "amanhã" continua certo quando é mesmo amanhã.
- **A IA sabe o que já passou.** No fim da mensagem que a IA lê, o sistema agora calcula e cola uma linha com o dia e a hora de agora, quando foi a última mensagem do cliente e a última nossa (IA ou equipe: "ontem, há 14 h"), e a regra de que "hoje", "amanhã" e dias da semana valem para o dia em que foram escritos e que o que já passou é passado. Vale também no turno de follow-up e no turno com menção dos grupos (com "Última mensagem do grupo"; o resumo do grupo não leva a linha) e acompanha o carimbo de data e hora do atendente: com ele desligado, nada disso é enviado. Medido em laboratório com 414 respostas reais do modelo: sem a linha, 38 erros em 100 conversas difíceis (cliente agradece depois do horário, confirmação feita pela equipe, virada de dia, conversa retomada dias depois); com a linha, 1 em 100; nos controles ("amanhã" certo na véspera, "hoje" de manhã, remarcação), 0 erros. Nos grupos, medido com 141 respostas: erros de tempo (dizer "amanhã" para um encontro que já começou, tratar um sábado passado como o próximo) 5 em 33 sem a linha e 0 em 35 com ela.
- **O mesmo vale para grupos e para o Telegram.** A IA nos grupos de WhatsApp, o resumo do grupo e o contexto do Copiloto no Telegram também viam a hora das mensagens como um número ilegível (ou em UTC, o que fazia 22:29 virar o dia seguinte). Agora cada mensagem traz dia da semana, data e hora no fuso da IA (no Telegram, no da conta), as notas da equipe nos grupos mostram quando foram escritas e o resumo recebe a data de hoje e passa a citar datas reais ("sex 20/11") em vez de "amanhã".
- **Notas da equipe com data.** As informações que a equipe passa à IA ("Devolver para a IA" com instrução) agora entram no prompt com a data em que foram escritas ("[dom 22/11 22:29] ..."), para um "amanhã 10h" antigo não valer hoje.
- **Teste de conversa com datas.** No simulador, cada mensagem pode levar a hora em que foi enviada, para reproduzir esse tipo de caso; o simulador agora monta a mesma linha de "agora" e a mesma instrução final do atendente real (sem a hora das mensagens, a linha leva só o "agora").

### Agendamento: Copiloto, API e MCP

- **Peça ao Copiloto.** "O que tenho hoje?", "tem buraco na quinta?", "marca a Maria quinta às 10 na sala 2", "fecha a sala 2 amanhã": o Copiloto consulta a agenda e prepara a ação, mostra exatamente o que vai acontecer e só executa quando você confirma no botão (no sistema ou no Telegram). Ele respeita a sua permissão de Agenda e nunca envia nada ao cliente.
- **O Copiloto não leva o cliente para sala fechada.** Ao remarcar ou marcar sem você citar a sala, ele mantém o profissional e, se a sala estiver fechada ou cheia no horário novo, propõe outra sala equivalente livre e diz isso no cartão ("Sala 1 não serve nesse horário; ficaria em Sala 2"); sem sala equivalente, recusa com horários próximos. Só mantém a sala fechada se você pedir aquela sala, e o cartão mostra "ATENÇÃO" antes de confirmar.
- **Resumo da manhã com a agenda do dia.** Quem recebe o resumo diário passa a ver quantos atendimentos há hoje e o que está pendente.
- **API e MCP da agenda.** Novas rotas em `/api/v1/scheduling/…` para consultar serviços, salas, horários livres e agendamentos, marcar (com chave de idempotência), remarcar, cancelar, mudar status, fechar e reabrir sala e resolver conflitos, com as mesmas regras das telas; conflito de regra responde 409 com alternativas. O servidor MCP (0.6.0) ganhou as ferramentas correspondentes. Webhooks `appointment.*` e `calendar_event.*` documentados.
- **API: sala pedida não é trocada em silêncio.** Em marcar, prévia, remarcar e resolver conflito, `resourceIds` agora fixa o recurso (como a tela); remarcar sem `resourceIds` mantém os recursos atuais. Novo campo opcional `allowResourceFallback: true` aceita o plano alternativo.
- **Vagas do dia consideram os compromissos do profissional.** O resumo de vagas da Agenda desconta reuniões e folgas de quem atende.

### Agendamento: a IA consulta horários e a confirmação pelo WhatsApp vira sugestão

- **O Atendente IA consulta a agenda e registra o pedido de horário.** Com o agendamento ligado e a IA ativa, ela oferece até três horários livres calculados pelo sistema e, quando o cliente escolhe, registra o pedido para a equipe aprovar com um toque. Ela nunca vê nome de sala, de profissional ou de outro cliente (a única exceção é o nome do profissional que o próprio cliente pediu e que o sistema conseguiu confirmar), e não pode dizer "marcado" sem um agendamento de verdade. Para marcar sozinha é preciso ligar a opção em Configurações › Sugestões e IA (com aviso); a primeira visita de cada cliente continua pedindo aprovação.
- **"Confirmado quinta 10h" vira sugestão de um toque.** Quando alguém da equipe confirma um horário com o cliente pelo WhatsApp (pelo sistema ou pelo celular) e o cliente tinha proposto aquele dia e hora, aparece em Pendências uma sugestão já preenchida para marcar. Nada é marcado sozinho por padrão e nada é enviado ao cliente. "Marcar sozinho quando tiver certeza" existe como opção experimental.
- **A IA respeita o profissional que o cliente pediu.** Se o cliente pede "com o Léo", a IA só oferece horários dele e o pedido fica com ele; se o Léo está de folga, ela diz isso e oferece as alternativas reais sem dizer que são com ele. Antes ela prometia o profissional sem poder garantir.
- **A IA acha o horário que o cliente pediu.** "Quinta às 14h" agora é consultado de verdade: se está livre, é a primeira oferta; se não está, ela diz que está indisponível e oferece os mais próximos, sabendo quantos horários livres existem.
- **Pedido para duas ou mais pessoas é registrado como grupo.** A IA registra o pedido para todas as pessoas no mesmo horário (sempre aguardando a equipe, e só se a sala comportar o grupo todo).
- **Menos respostas padrão desnecessárias.** A IA deixa de ser barrada ao dizer "ainda não está marcado", ao se despedir depois de registrar o pedido, ao falar dos horários fixos das turmas ou ao avisar que passou o pedido para a equipe. Quando a resposta é barrada de verdade, o texto padrão agora combina com o que o cliente queria (remarcar, cancelar, grupo, pedido aguardando) e o repasse para a equipe diz o motivo.
- **Quem pede para remarcar ou cancelar vai para a equipe.** A IA não oferece horários novos nesses casos.
- **Mensagens sem código interno.** A IA não deixa mais escapar para o cliente códigos internos nem o raciocínio ("O cliente escolheu…").
- **Menos sugestão fora de hora, e a correção vale.** Pergunta de funcionamento ("Vocês abrem segunda às 10h?") e entrega ou pagamento deixam de virar sugestão de agendamento; horário para outra pessoa ("minha mãe pode ir quinta às 10h?") vira sugestão com o aviso "para outra pessoa: confira o nome", e nunca é marcado sozinho. Se a equipe corrige logo depois ("ops, terça 14h"), o horário errado que o sistema tinha marcado sozinho é desfeito e o novo vira sugestão de um toque; no modo "marcar sozinho" a marcação passou a esperar 1 minuto, para a correção imediata chegar antes.
- **Duas confirmações seguidas valem as duas.** Se o cliente pede um segundo horário ("quero marcar quarta às 10h também") e a equipe confirma, a primeira marcação ou sugestão continua como estava; só vira correção quando a mensagem parece correção ("ops", "corrigindo", "desconsidera"…).
- **Atendente IA, qualquer org:** quando a IA pede ferramentas demais numa rodada, a rodada é descartada e refeita uma única vez (antes o atendimento falhava e a fila repetia). Vale também para quem não usa agenda; o aviso à IA é neutro nesse caso. É a única mudança de comportamento para quem não usa o módulo.
- **Novo aviso "horários para aprovar".** A equipe é avisada quando a IA registra um pedido ou quando há uma sugestão de confirmação; dá para desligar nas preferências de notificação.
- **A IA erra menos ao confirmar horário.** A trava que impede a IA de dizer "marcado", "remarcado" ou "cancelado" sem ser verdade passou a pegar mais jeitos de falar ("fechou", "tá na mão", "é com a gente", "tá bom?" no fim) e a liberar o que é legítimo ("ainda não avisei a equipe"). Pedido para duas ou mais pessoas é reconhecido em mais frases ("pra nós três", "somos um casal"), e quem responde "sou eu mesma" depois da pergunta não fica mais em laço. Na fila, aprovar um grupo só aparece quando nenhum membro tem conflito.
- **Segunda conferência nas respostas da IA sobre horário.** Antes de a resposta da IA ir ao cliente, um leitor separado confere o que ela afirma ("marcado", "remarcado", "cancelado", "presença confirmada", "já passei para a equipe", "pedido registrado") com o que o sistema realmente tem, sem depender de palavras específicas. Se a afirmação não tem lastro, a IA refaz a resposta; se repetir, sai o texto padrão e a equipe é avisada. Se esse leitor falhar ou demorar mais de 6 segundos, a conversa segue normalmente. Custa cerca de US$ 0,0001 por mensagem conferida. Dá para desligar por negócio (`schedSettings.ai.claimJudge`); nada muda para quem não usa a IA na agenda.
- **A IA acompanha a decisão da equipe sobre o pedido.** Quando a equipe aprova, recusa ou deixa vencer um pedido de horário, a IA agora sabe e responde certo se o cliente perguntar ("e aí, confirmou?", "que dia é o meu?"): confirma o dia e a hora quando foi aprovado; pede desculpas e oferece consultar outros horários quando foi recusado ou venceu. Antes ela continuava dizendo "ainda aguardando" ou caía numa resposta padrão sem o dia. A resposta padrão também passou a dizer a situação real. Ela não revela o motivo da decisão nem quem decidiu.
- **Menos falhas quando a IA pede muitas ações de uma vez** (por exemplo, em pedidos para mais de uma pessoa): a rodada é refeita uma vez em vez de falhar.
- **Nova opção em Configurações › Agendamento › Sugestões e IA:** "Conferir as respostas da IA contra a agenda (recomendado)", ligada por padrão.

### Agendamento com salas e profissionais (módulo opcional)

- **Marque horário com cliente direto da conversa.** Em três toques: serviço, horário e confirmar. O sistema sugere os horários livres e destaca os que ficam encostados em outros atendimentos, para o dia não ficar cheio de buracos. Ligue em Configurações › Agendamento; quem não ligar não vê nada de novo.
- **Salas, profissionais e equipamentos, cada um com seu horário.** Uma sala pode atender mais de uma pessoa ao mesmo tempo (ex.: sala dupla), e o sistema nunca deixa passar da capacidade. Serviços têm duração, folga entre atendimentos e o que exigem (por exemplo, um profissional e uma sala).
- **Assistente em 3 passos.** Escolha o tipo de negócio (clínica com salas, profissional solo, barbearia ou salão, consultoria), ajuste nomes e horários e pronto.
- **Agenda por sala ou por profissional.** Grade do dia com as vagas de cada sala, lista do dia no celular, semana e mês com os horários dos clientes e os compromissos e tarefas da equipe.
- **Fechar uma sala ou a agenda de alguém no dia.** Antes de fechar, você vê quem é afetado. Quem cabe em outra sala no mesmo horário é movido; quem não cabe vai para a fila "sem lugar" para você resolver. Profissional nunca é trocado sozinho. Nada é cancelado e nada é enviado ao cliente.
- **Fila de pendências.** Propostas aguardando aprovação, atendimentos sem lugar e atendimentos que terminaram sem registro (atendido ou faltou), com aviso diário para a equipe. Falta nunca é marcada sozinha.
- **Sugestão inteligente de horários.** Três modos: desligada, destacar os melhores ou oferecer só os melhores. A equipe sempre pode marcar fora da sugestão; avisos podem ser aceitos, capacidade não.
- **Desfazer.** Marcou errado? Dá para desfazer na hora (até 10 minutos) sem contar como cancelamento. Mudanças de status também têm desfazer.
- **Permissão própria "Agenda".** Níveis: nenhum, ver a minha, ver todas, marcar e editar, configurar. Quem tinha permissões personalizadas herda o acesso a partir do que já tinha em Tarefas.

### Agenda mais densa, no estilo do Google Agenda

- **Uma barra só no topo.** Hoje, setas, o período ("26 de novembro de 2026", "23 – 29 de nov. de 2026"), Sala/Profissional, Dia/Semana/Mês/Lista, Pendências com contador, menu e "Marcar horário" ficam numa linha. No celular a barra tem uma linha e a visão vira um menu.
- **A grade usa a altura da tela.** Só a grade rola, com o cabeçalho das colunas fixo. Ela abre no começo do expediente (ou em "agora", com a linha vermelha), mostra as horas fora do expediente esmaecidas e cabem bem mais horas na tela.
- **Blocos que dizem do que se trata.** Cliente em negrito, horário, serviço e sala ou profissional, conforme o espaço; os curtos viram uma linha "11:00 Cliente · Serviço". Ícones mostram confirmado, chegou, aguardando aprovação e marcado pela IA. No computador, passar o mouse abre um cartão com o resumo e os botões Confirmar (ou Chegou) e Abrir.
- **Semana de verdade.** Sete colunas com os agendamentos dos clientes e os compromissos e tarefas da equipe juntos, lado a lado como no Google (o bloco ocupa o espaço livre ao lado; o que passa de 3 vira um "+N" pequeno). No celular, 3 dias por tela. Blocos com fundo colorido, proposta hachurada, nomes sem palavra quebrada. Dá para filtrar por sala ou profissional, marcar horário clicando num espaço livre e arrastar compromissos da equipe para outro dia ou hora.
- **Mês como no Google.** Cada dia lista os horários ("09:00 Maria") e o "+N mais" abre a lista do dia. Dias de outros meses ficam esmaecidos. No celular, pontos nos dias e a lista do dia escolhido logo abaixo.
- **Cores e densidade à escolha.** No menu ⋯: colorir por situação, por sala ou profissional, ou por serviço (com legenda, 10 cores), e densidade compacta, padrão ou confortável. Sua visão, agrupamento e escolhas ficam lembrados neste aparelho. Atalhos: T (hoje), D, S, M, L e as setas.

- **Semana e Mês mais completos.** Um atendimento que começa antes da meia-noite (dom 23:00 até seg 01:00) aparece na primeira coluna a partir de 00:00; cancelados e remarcados deixam de ocupar a leitura; os dias de outros meses no Mês mostram seus horários; o cadeado de dia fechado vale também para dias passados e considera a reabertura parcial. O compromisso que cruza a meia-noite agora também arrasta pelo segundo pedaço. No cartão ao passar o mouse e no painel do atendimento aparece o telefone do cliente, com "Abrir conversa" quando há conversa.

- **Acabamento do teste visual da Agenda.** Os botões do cartão ao passar o mouse (Confirmar, Chegou, Abrir) não abrem mais "Marcar horário" por baixo. "Resolver" na faixa "Sem lugar" e no painel do atendimento abre o resolvedor do conflito. Quando o horário é recusado ou traz aviso, a tela leva até o aviso. Na Semana, blocos estreitos mostram o primeiro nome e a inicial do sobrenome, e homônimos lado a lado se distinguem. Remarcar abre no dia do atendimento, com a sala e o profissional atuais. Marcar pelo clique no vazio mostra a hora clicada e a oferece primeiro quando está livre. Profissional de folga aparece desabilitado no seletor. No celular, "Desfazer" do aviso e o botão do passo do Marcar horário têm 44 px de toque. "Abrir conversa" só aparece para quem pode ver a Caixa de entrada.

### Agenda: segurança, permissões e recorrência

- **A agenda tem permissão própria.** Quem tem "ver a minha" enxerga só os compromissos em que é criador, responsável ou participante; "ver todas" enxerga todos sem alterar; "marcar e editar" cria e altera qualquer compromisso da organização. Administrador nasce com "configurar"; gerente, atendente e IA com "marcar e editar". Tarefas mostradas na agenda continuam seguindo a permissão de Tarefas. Na API, as rotas de `calendar/events` passam a exigir `agenda` (leitura: ver a minha; escrita: marcar e editar); chaves antigas herdam o acesso a partir do que tinham em Tarefas.
- **Evento não aponta mais para dados de outra organização.** Lead, contato, tarefa e participantes precisam ser da mesma organização (e participante removido é recusado), no app e na API. Mesmo que um vínculo cruzado já exista gravado, a leitura não devolve nada dele, e lead, contato e responsável saem só com o essencial (nome/título).
- **Validações com mensagem clara.** Título obrigatório, término não anterior ao início, duração de até 31 dias, e evento só pode ser concluído, cancelado ou reagendado uma vez (concluir duas vezes não duplica mais a próxima ocorrência).
- **Eventos recorrentes mais certos.** A próxima ocorrência respeita o fuso da organização (sem deslocar a hora no horário de verão), mensal em dia 29–31 cai no último dia do mês (31/01 vira 28/02) e concluir pela API gera a próxima igual ao app. Excluir um evento recorrente apaga a cadeia inteira.
- **Agenda mais leve e completa.** O calendário mostra também eventos que começaram antes do período e terminam dentro dele, tem teto de leitura (com aviso de truncamento) e a paginação da API segue a ordem por horário de início, sem pular nem repetir eventos. A API ganhou `POST /api/v1/calendar/events/cancel`, e o `update` aceita responsável, lead, contato, participantes, cor e recorrência.
- **Reagendar ou arrastar evento concluído ou cancelado agora é recusado** (antes passava em silêncio).
- **Calendário do dia lê menos.** Eventos curtos são buscados só 1 dia para trás e eventos de vários dias têm índice próprio (`longStart`); os longos gravados antes desta versão só aparecem na janela certa depois do backfill `opsCalendar:internalBackfillCalendarLongStart` (rodar em DEV e PROD, com `dryRun` antes).
- **Excluir um evento recorrente preserva o histórico.** Só o evento e as ocorrências seguintes ainda agendadas são apagados; as já concluídas ou canceladas ficam. Cadeias muito grandes (mais de 400 ocorrências) não são apagadas de uma vez.
- **Recorrência mensal fiel ao dia original.** Série no dia 31 vai 31/01, 28/02, 31/03 (séries antigas seguem como antes).
- **Quem não tem acesso a Tarefas recebe a agenda vazia** em vez de erro, e o servidor informa `canEdit` em cada evento para a tela esconder botões.
- **Contrato da API.** `calendar/events` e `calendar/events/get` devolvem lead, contato e responsável em formato reduzido, e `calendar/events` passa a incluir `truncated`. O cursor tem formato novo; cursores antigos retornam erro 400.

### Agenda: datas, filtro e grade corrigidos

- **Evento salvo no dia escolhido.** Antes o evento era gravado um dia antes e cada "Editar > Atualizar" o empurrava mais um dia. Agora data e hora seguem o horário do seu aparelho.
- **Filtro por vários tipos, cabeçalho do mês e navegação.** Com dois ou mais tipos marcados todos aparecem; os dias da semana do mês batem com a grade (começa na segunda); avançar ou voltar mês não pula de mês em dia 31 e a última linha do mês mostra os eventos.
- **Eventos no mesmo horário lado a lado** (até 3 colunas e um "+N" que abre a lista), eventos de madrugada ou de noite e os que passam da meia-noite aparecem na grade. O formulário "Novo evento" abre limpo, aceita fim depois da meia-noite e "Data de término", e avisa se o fim é antes do início. Navegar não pisca mais a tela e os botões da agenda têm 44 px. Evento de vários dias aparece por inteiro só depois da correção do servidor.

### Contatos que não são clientes ("Não é cliente" / "Virar lead")

- **Marque quem não é cliente e a IA deixa a pessoa em paz.** Família, equipe, fornecedor, parceiro ou robô que escreve no mesmo WhatsApp pode ser marcado como não-cliente. A partir daí a Atendente IA nunca responde nem lê essas conversas (sem transcrição de áudio, leitura de imagem ou PDF, tradução), não há follow-up, campanha, repasse nem aviso de "mensagem nova", e nada disso conta no limite mensal de atendimentos da IA. O lead dessa pessoa sai do funil (fica arquivado) e a conversa continua na lista, para você ler quando quiser.
- **Virar lead em um toque.** Se marcou errado ou a pessoa virou cliente, "Virar lead" traz de volta o lead mais recente para o funil (ou cria um na etapa inicial do atendente). Também pelo Telegram, com os botões "Pessoal" e "Virar lead" nos cartões de mensagem nova e de repasse.
- **Sem tipo continua como hoje.** Contato que ninguém marcou é tratado como cliente: nada muda para quem não usar o recurso.
- **Importar e exportar o tipo.** A planilha de contatos ganhou a coluna "Tipo de contato" (Lead, Pessoal, Equipe, Fornecedor, Parceiro, Robô), e a importação aceita esses nomes.
- **Filtrar conversas e contatos por tipo.** A lista de conversas ganhou os filtros "Leads" (clientes e quem ainda não tem tipo) e "Pessoais" (todos os não-clientes), além de Equipe, Fornecedores, Parceiros, Robôs e Sem tipo; "Todas" continua mostrando todas as conversas. A página de Contatos filtra pelos mesmos tipos e permite marcar vários contatos de uma vez (até 100), com Desfazer.
- **Campanhas e Painel sem não-clientes.** A prévia de campanhas para membros de grupos, por segmento e por planilha já tira quem foi marcado como não-cliente e mostra quantos ficaram de fora por isso. O Painel da Central não conta conversas nem leads de não-clientes.
- **Importar contatos do celular (recurso opcional).** Em Contatos › "Do celular" (ou Configurações › Dados), envie o arquivo .vcf exportado do Google Contatos ou do iPhone (a tela explica como tirar o arquivo em 3 linhas). O arquivo é lido no seu aparelho: só os contatos que você escolher vão para o CRM. Na triagem dá para buscar, filtrar ("A decidir", "Parecem família", "Já no CRM"), selecionar todos ou nenhum e marcar em massa como Lead, Pessoal, Equipe, Fornecedor, Parceiro ou Não importar; nomes como "Mãe", "Tio Zé" ou com o seu sobrenome já vêm sugeridos como Pessoal, e quem já existe no CRM aparece com o tipo atual. Contatos repetidos no arquivo viram um só, e quem já existe (mesmo com o número gravado com ou sem o 9º dígito) é completado em vez de duplicado. Quem entra como Lead vira só contato, sem negócio no funil, a não ser que você ligue "Criar lead no funil". Nenhuma mensagem é enviada, todos ganham a etiqueta "importado-celular" e a importação pode ser desfeita.
- **Desfazer uma importação de planilha com "Tipo de contato" não cria mais lead.** Ao desfazer, o contato que tinha sido marcado como não-cliente volta ao que era e só os leads que a importação arquivou voltam ao funil. Leads criados pela importação saem pela exclusão normal (ficam no Histórico de alterações, com as conversas que tiverem ganhado depois).
- **Importação travada não bloqueia mais as próximas.** Uma importação que para de avançar por 15 minutos é encerrada sozinha quando outra começa (ou por um administrador em Configurações › Dados), e o que ela já gravou pode ser desfeito. "Desfazer" não roda duas vezes: o histórico mostra "Desfazendo…" até terminar.
- **Na importação do celular, mexer em leads de outras pessoas precisa da permissão de editar todos os leads.** Sem ela, "Criar lead no funil" fica desligado e quem já tem lead aberto ganha os dados que faltam, mas mantém o tipo.
- **API e MCP.** `POST /api/v1/contacts/update` aceita `relation` e passa a exigir a permissão `contacts: edit` (antes bastava `contacts: view`; chaves só de leitura que atualizavam contatos precisam da permissão nova). `GET /api/v1/contacts?relation=` filtra pelo tipo; chaves de membros de IA não mudam o tipo. O evento de webhook `contact.updated` passa a ser emitido quando o tipo muda. Servidor MCP 0.5.0: `crm_update_contact` com `relation` e `crm_list_contacts` com filtro.

### Novidades

- **A IA passa a usar o modelo `deepseek-flash-latest` por padrão.** O Atendente IA e a classificação das conversas deixam o `deepseek-v4-flash` e passam a usar o `deepseek-flash-latest`, que em testes com o modelo real não deixou escapar raciocínio interno para o cliente (0 em 918 mensagens, contra 3 em 245 do anterior). O custo por conversa sobe cerca de um terço (na ordem de US$ 0,0003 por conversa). Se o provedor principal falhar, a IA tenta sozinha o modelo anterior antes de desistir. Os modelos antigos saem da lista de Configurações › IA; quem ainda os tinha escolhido continua funcionando (passam a rodar com o novo) e o histórico de custos não muda. Quem usa a própria chave de IA (BYO) de outro provedor que não o OpenRouter segue no modelo anterior.

- **Áudios longos transcritos em segundos.** Mensagens de voz longas (a partir de uns 2 minutos) passam a ser transcritas por um serviço externo rápido, com retenção zero de dados, nas organizações que ativaram a IA. Áudios curtos continuam no nosso servidor, e se um dos dois falhar o outro assume. A Atendente IA responde ao que o cliente falou sem esperar minutos.
- **Dá para ouvir a voz da IA antes de ligar a resposta em áudio.** Em Configurações › Comportamento na conversa › Responder em áudio, o botão "Ouvir amostra" fala o aviso de voz sintética (mesmo antes de salvar) e uma saudação curta com a voz escolhida. O aviso segue as mesmas regras de quando é salvo: sem números, links, valores, endereços ou códigos.
- **Testar conversa com voz.** No mesmo bloco, o botão abre o teste da Atendente IA já no modo áudio: escreva como se fosse o cliente (como nota de voz) e veja a resposta em texto, ouça o áudio gerado com a voz configurada e veja o que iria por escrito logo depois (valores, links, Pix, endereços, telefones). Quando a regra manda a resposta em texto (o cliente escreveu, grupo, resposta longa, quase só dados), a conversa de teste diz o motivo. O teste do atendente em "Atendente IA" ganhou a opção "Ouvir as respostas em áudio". Nada chega a um cliente nem fica salvo no CRM; para não gastar à toa, cada pessoa pode gerar até 6 áudios de teste por minuto, e repetir a mesma frase com a mesma voz não gera um áudio novo.

- **A equipe do HNBCRM é avisada na hora quando algo crítico da plataforma falha.** Crédito ou chave da IA recusados, serviço de transcrição ou de tradução fora do ar, servidor do WhatsApp inalcançável, mensagens que não saem, cobranças do Asaas sem processar e números desconectados geram um alerta por e-mail para a equipe, com o que aconteceu e como resolver, e um aviso de "resolvido" quando volta ao normal. Nenhum dado de cliente vai no alerta.

### Correções

- **Conversa sem lead não derruba mais a tela e pode ser excluída.** Conversas antigas cujo lead já não existia (por exemplo, testes de integração) quebravam a página ao abrir "Excluir". Agora o diálogo avisa que o lead não existe mais e a conversa pode ser excluída por quem tem permissão total em leads (as mensagens saem junto e a exclusão fica no log de auditoria).
- **Áudio não faz mais o cliente parecer robô.** Quem mandava várias mensagens de voz seguidas podia ser marcado como "possível robô" e a IA parava de responder. A proteção contra robôs agora julga o áudio pelo que foi falado (a transcrição) e ignora fotos, arquivos e chamadas que não têm texto.
- **Áudios longos voltam a ser transcritos.** Mensagens de voz com mais de uns 2 minutos falhavam na transcrição. O tempo de espera agora acompanha o tamanho do áudio, e uma falha passageira (serviço lento ou sem rede) é tentada de novo automaticamente.
- **A Atendente IA espera a transcrição de áudios longos.** Antes ela esperava no máximo 1 minuto e, num áudio de vários minutos, respondia que não tinha conseguido ouvir. Agora a espera acompanha o tamanho do áudio (até 11 minutos) e ela responde ao que o cliente falou.

## [0.82.0] - 2026-11-13

_Conversas no padrão do WhatsApp no celular e no computador, foto de perfil, a IA lendo PDF e a configuração por conversa mais fluida._

### Conversas: acabamento no padrão do WhatsApp

- **Áudio gravado no app volta a chegar e a tocar para o cliente.** A nota de voz gravada pelo navegador ou pelo app instalado (inclusive no iPhone) falhava em números conectados por QR code: primeiro não saía, depois chegava ao cliente sem tocar. Corrigido: ela sai como mensagem de voz normal, com duração e forma de onda, e toca no celular e no WhatsApp Web. Áudios enviados antes da correção continuam sem tocar; é preciso gravar de novo.
- **A conversa só é marcada como lida quando você está olhando a tela.** Com a aba em segundo plano ou a janela sem foco, o cliente não vê mais "lido" no WhatsApp antes da hora, e a notificação não some do celular do número.
- **Divisor "Mensagens não lidas".** Ao abrir uma conversa com mensagens novas, a tela começa no ponto em que você parou, como no WhatsApp.
- **Botão para ir às mensagens mais recentes,** que aparece ao rolar para cima e conta as mensagens que chegaram enquanto você lia o histórico.
- **Colar e arrastar para anexar.** Cole uma captura de tela ou imagem (Ctrl/Cmd+V) direto no campo de mensagem, ou arraste arquivos para a conversa e solte.
- **Lista de conversas mostra "Rascunho:" e "digitando…".** O texto que você começou e não enviou aparece na prévia da conversa, e dá para ver quem está escrevendo sem abrir a conversa.
- **Novo filtro "Minhas".** Mostra só as conversas em que você é o responsável. Fica junto dos outros filtros (chip no celular, botão no computador) e combina com eles.
- **Áudios em 1,25× e 1,75×.** A velocidade de reprodução ganhou dois passos, e o app lembra a última que você escolheu.
- **A Atendente IA lê PDF.** Quando o cliente manda um PDF (um comprovante, por exemplo), a IA lê o texto do arquivo antes de responder, em vez de pedir um print. PDF escaneado (uma foto dentro do PDF) é lido como imagem nas organizações com a leitura de imagens ligada; quando não dá para ler, ela diz isso com clareza. Ela continua confirmando só o recebimento, nunca o pagamento. Vale para arquivos de até 5 MB. PDFs enviados pela equipe também entram no contexto da IA.
- **Lista de conversas do computador no padrão do WhatsApp.** A lista do computador ficou igual à do celular: foto do contato com o canal no canto, nome e hora, a mensagem na segunda linha e as informações de CRM numa terceira linha discreta (título do lead, conta, unidade e setor, "Pediu ajuda" e o responsável). Os filtros viraram uma fileira só de chips (Todas, Não lidas, Minhas, Grupos, etiquetas, Etapa, IA). "Selecionar conversas" e o filtro por tipo e canal estão no menu ⋯ da coluna, e "Arquivadas" é a primeira linha da lista.
- **Foto dos grupos e dos contatos do Instagram e do Messenger.** Grupos acompanhados mostram a foto do grupo na lista e no cabeçalho. Contatos que chegam pelo Instagram ou pelo Messenger também ganham a foto de perfil, quando a Meta a entrega.
- **Imagens não empurram mais a conversa.** Fotos e figurinhas novas já aparecem com o tamanho final reservado, então a tela não pula enquanto elas carregam (era o que acontecia no iPhone ao rolar o histórico).
- **Filtro "Não lidas" também no computador,** e o filtro por etapa passa a alcançar conversas antigas (até os 200 leads mais recentes da etapa).
- **Foto de perfil do WhatsApp na lista e na conversa.** Em números conectados por QR code, a foto do contato aparece na lista de conversas do celular, no cabeçalho da conversa e na busca, no lugar das iniciais. A foto chega aos poucos: quando o contato escreve ou quando você abre uma conversa com mensagens novas, sem buscar tudo de uma vez (para não chamar atenção do WhatsApp). Quem esconde a foto continua com as iniciais. A foto que você envia na ficha do contato tem prioridade. Excluir o contato apaga a foto. Ainda não vale para grupos nem para o WhatsApp oficial (Meta), que não entrega a foto.
- **A lista fica na ordem do tempo.** As conversas aparecem pela hora da última mensagem, como no WhatsApp. A conversa não lida continua em destaque (nome, hora e contador), mas não pula mais de lugar quando você a abre.
- **Mais espaço para ler a mensagem na lista (celular).** A segunda linha de cada conversa é toda da última mensagem. O título do lead, a conta e os chips de unidade e setor ficam numa terceira linha discreta, só quando há o que mostrar.
- **Filtro por etapa do funil.** Novo filtro "Etapa" na lista de conversas (chip no celular, botão no computador): escolha uma etapa, agrupadas por funil, e veja só as conversas dos leads que estão nela. Como o "Minhas", olha as conversas mais recentes.
- **Dá para ver onde a IA está atendendo.** Cada conversa 1 a 1 mostra um ícone discreto: colorido quando a Atendente IA responde ou sugere respostas, riscado quando ela está desligada naquela conversa (pausada, com pessoa no comando, pedido de ajuda pendente). Novo filtro "IA" para ver só umas ou só outras. O ícone e o filtro só aparecem em organizações que usam a IA; grupos não entram.
- **O cabeçalho da conversa não diz mais "IA ativa" quando ela não atende.** Em conversa com lead de uma pessoa, pedido de ajuda pendente ou organização sem IA, o menu da IA mostra "IA desligada nesta conversa".
- **A conversa abre no lugar certo no celular.** Sem mensagens novas, abre na última mensagem; com mensagens novas, abre no divisor "Mensagens não lidas". Antes, fotos que terminavam de carregar empurravam a tela para o meio da conversa, principalmente no iPhone.

### Campanhas e grupos: pausa automática quando o WhatsApp pede para desacelerar

- Quando o WhatsApp sinaliza limite de envio num número conectado por QR code, as campanhas e as publicações agendadas em grupo desse número pausam por alguns minutos e retomam sozinhas. Se o sinal se repetir, a pausa aumenta, até 1 hora. As conversas do dia a dia e as respostas da IA não são seguradas.

### Aplicativo instalado (PWA)

- **Ícone do app com mais cor.** O ícone do HNBCRM na tela inicial ficou com o logo maior e em duas cores (balão da pessoa em branco, balão da IA em verde vivo) sobre o verde da marca. Assim ele continua colorido também quando o iPhone está com os ícones no modo escuro, que antes o deixava preto e branco. No Android e no computador o Chrome atualiza o ícone sozinho nos próximos dias. No iPhone é preciso remover o app da Tela de Início e adicioná-lo de novo pelo Safari.

### Comece conversando: configuração mais fluida

- **Cada cartão tem "Está bom, seguir" e "Ajustar".** Ao aprovar, o Copiloto continua sozinho para a próxima parte, e o cartão aprovado recolhe. O mesmo cartão não aparece mais repetido na conversa.
- **O funil explicado e em movimento.** O cartão do funil diz para que ele serve e mostra clientes de exemplo andando pelas etapas, com todas as etapas legíveis também no celular.
- **Seis etapas claras que não voltam:** Negócio, Funil, Atendente, Ativar, Testar e Conectar. Há sempre um botão com o próximo passo acima do campo de mensagem.
- **"Ativar a sua IA" num cartão só,** no momento de montar a operação: um resumo curto do que acontece com os dados, o texto completo em "Ver detalhes", a caixa de confirmação e a escolha de como a IA responde. "Responder sozinha (24h)" vem sugerido, com "Sugerir respostas" a um toque; nada liga sem o seu clique. Se a organização já tinha um atendente, ele continua em "Sugerir respostas".
- **A IA nasce pronta para atender 24h,** com os recursos opcionais do pacote recomendado ligados. Se preferir horário comercial, é só dizer.
- **Código do e-mail sem cliques a mais.** O código de 6 dígitos é enviado sozinho, o cartão mostra para qual endereço foi (mascarado), e ao digitar o sexto dígito ele já confirma. Também dá para colar o código no campo de mensagem.
- **Link enviado antes de confirmar o e-mail fica guardado** e é lido assim que você confirma. Arquivos ficam na fila do navegador e são enviados depois da confirmação.
- **Origem certa de cada informação:** "Você contou", "Do site", "Do áudio".
- **Fim da conversa com caminho claro:** "Sua operação está pronta", com Testar a sua IA, Conectar o WhatsApp e Abrir o meu CRM.
- **Criar a organização pede só o nome.** O identificador é gerado automaticamente.

### Comece conversando: para quem já usa o HNBCRM, e ajustes depois do primeiro teste

- **Se você já tem uma empresa e abre "Começar",** o Copiloto pergunta o que você quer fazer: abrir o seu CRM, continuar de onde parou, ajustar a operação conversando (nada muda sem o seu clique) ou criar outra empresa (avisamos antes como fica o teste grátis). Com várias empresas, você escolhe para qual, entre as que administra. A mensagem que você escreveu na página inicial só é usada depois da sua escolha.
- **Quem não administra a empresa** recebe uma explicação clara e pode abrir o CRM ou criar a própria empresa. Com o plano em modo leitura ou o teto de IA atingido, a tela diz o motivo e leva ao plano ou ao uso.
- **Novo "Recomeçar a conversa"** no menu da conversa: ela volta ao começo, mas o que já foi criado no seu CRM, o aceite de IA e o e-mail confirmado continuam valendo.
- **O botão do próximo passo** agora sempre leva você ao cartão certo e o destaca, e some quando o cartão já está na tela. A conversa rola sozinha para mostrar o que você abriu, sem atrapalhar quando você está lendo mais acima.
- **O código do e-mail não trava a conversa:** pode seguir conversando, e o cartão fica discreto até você precisar dele.
- **O teste da sua IA abre numa tela própria,** no visual do WhatsApp, com sugestões de perguntas e "Recomeçar teste". Ele não fecha mais depois da primeira resposta.
- **"Abrir o meu CRM" leva ao Painel.** Quem configura pela conversa não vê mais o assistente de formulário abrir sozinho. No assistente, "Configurar conversando" leva à conversa de configuração.
- **"O que a IA sabe do seu negócio" mostra só o seu texto,** sem marcação técnica. A proteção contra instruções escondidas em materiais continua, aplicada na hora de montar a resposta da IA.
- **WhatsApp por QR code com a IA ligada:** ao conectar o número, a mesma confirmação do aviso de risco já libera a IA nele. Se a IA estiver sem responder num número por QR code, aparece um aviso com o botão que resolve, em Recursos da IA, no cartão do número e na Visão geral.
- O primeiro número conectado depois da conversa de configuração nasce com a transcrição de áudios ligada.
- Na página inicial, quem já entrou vê "Abrir o meu CRM".
- Corrigidos textos repetidos na configuração e a criação de um funil duplicado ao montar de novo um funil igual ao atual.

### E-mails com a marca nova

- Todos os e-mails do HNBCRM agora usam o logo novo e o verde da marca. O e-mail de boas-vindas chama você pelo nome e traz os primeiros passos atuais.
- Os textos dos e-mails foram revisados: acentuação corrigida e os termos atuais do produto (por exemplo, "pedido de ajuda" no lugar de "repasse").

### Site

- Ao abrir outra página do site (Manifesto, Funcionalidades, Preços), ela começa do topo. Clicar no logo leva ao início; se você já está no início, volta ao topo.

### Site: acabamento da página inicial

- **"A máquina funcionando" sem pulos.** A cena animada agora tem altura fixa: as mensagens entram dentro da janela, o cartão desliza de uma etapa do funil para a outra e o resto da página não se mexe mais. No celular a cena cabe numa tela só.
- **"O que muda no seu dia".** Cenas mais completas em Corretor, Comunidade e Rede com várias unidades (que agora mostra um painel da Central com primeira resposta, conversas por unidade e conversões), sem espaços vazios e sem o rótulo "Exemplo ilustrativo" em cada cartão.
- **"Um dia com o HNBCRM".** A antiga seção "Como é usar no dia a dia" virou uma linha do tempo, da mensagem da manhã ao áudio da noite, mostrando quem fez cada coisa: a IA, a equipe ou os dois.
- **Calculadora de preço** num bloco só, com as perguntas de um lado e o plano recomendado do outro.
- O aviso sob o campo do topo da página ficou mais leve.

### Site: funcionalidades, manifesto, quem faz e novidades por e-mail

- **Página de funcionalidades (`/funcionalidades`).** Tudo o que o HNBCRM faz hoje, organizado por área, com a situação de cada item: pronto, pronto mas desligado até você ligar, em liberação, em breve ou no radar. O que ainda não existe fica num bloco separado, "O que vem depois". A página inicial ganhou um resumo com oito destaques e o link para a lista completa.
- **Manifesto (`/manifesto`).** Por que o HNBCRM existe, por que junta pessoas e IA no mesmo time, por que o código é aberto e por que tudo acontece em tempo real.
- **Quem faz.** A página inicial agora apresenta o autor do HNBCRM e a Inovaway, com um trecho do manifesto.
- **Comunidade com novidades por e-mail.** A seção de comunidade aparece sempre e traz três caminhos: o grupo no WhatsApp (quando configurado), a inscrição para receber novidades por e-mail e o código no GitHub. A inscrição pede só o e-mail (nome opcional); para sair, basta responder a qualquer e-mail pedindo.
- **Título novo no topo da página inicial:** "Seu WhatsApp atende na hora. Até quando você não pode."
- O link "Roadmap" do rodapé, que estava quebrado, agora leva à página de funcionalidades.

## [0.81.0] - 2026-11-12

_Landing e preços novas, configuração por conversa (`/comecar`), entrada por e-mail e PWA atualizado._

### Aplicativo instalado (PWA)

- **Ícone novo no Android e no computador.** Os ícones do app agora têm nome versionado, então o Chrome atualiza o ícone instalado nos próximos dias (pode aparecer um aviso pedindo para confirmar a atualização do app).
- **No iPhone, é preciso reinstalar o app para ver o ícone novo.** O iOS guarda o ícone da Tela de Início: remova o HNBCRM da Tela de Início e adicione de novo pelo Safari (Compartilhar > Adicionar à Tela de Início). Faça o login de novo dentro do app reinstalado.
- **Tela de abertura no iPhone** com o logo, clara ou escura conforme o aparelho (em vez de tela em branco).
- **Instalação mais completa no Android e no computador:** capturas de tela de exemplo (organização fictícia), descrição atualizada e atalho novo para o Funil (Conversas, Requer atenção, Tarefas e Funil).

### Landing e preços novas

- **Página inicial refeita.** Nova identidade visual (logotipo "Encaixe" e títulos em Plus Jakarta Sans, fontes hospedadas no próprio site), mensagem renovada e cenas animadas que mostram o atendente, o Copiloto e a equipe trabalhando juntos. As animações pausam fora da tela, têm botão de pausa e respeitam a opção "reduzir movimento" do aparelho. As cenas são exemplos ilustrativos e dizem isso; depoimentos só aparecem quando forem reais.
- **Comece digitando.** O campo do topo da página inicial leva o que você escrever direto para a conversa de configuração (veja "Comece conversando"). Nada do que você digita ali é enviado a um servidor antes de você criar a conta.
- **Página de preços nova.** Quatro planos em cartões de mesma altura, abas no celular, tabela "Compare os planos" recolhível, definições, perguntas frequentes e a unidade explicada: "pessoas atendidas pela IA no mês". O selo "Mais escolhido" ganhou mais contraste nos quatro temas.
- **Calculadora de preço em formato de conversa.** Escolha o volume de atendimentos com uma barra (que também anda pelo teclado), ajuste canais e opções com botões e veja o resultado numa frase, fixa no rodapé no celular.
- **Implantação e consultoria.** Pacotes de implantação (Express, Completa e Empresa, parcelados em até 3 vezes), acompanhamento mensal e consultoria sob orçamento. Para pedir, use o formulário de contato da página.
- **Comunidade.** Quando o grupo da comunidade estiver configurado, a página inicial e o menu Ajuda levam até ele (no computador, também com QR code).
- Os botões "Testar 30 dias grátis" e "Começar" abrem a conversa de configuração e preservam o plano escolhido na página de preços.

### Comece conversando: configure o HNBCRM por uma conversa

- **Nova tela `/comecar`.** Em vez de preencher formulários, você conta sobre o seu negócio numa conversa e o Copiloto de configuração monta uma proposta de operação. Quem ainda não tem conta cria a conta na própria conversa; quem prefere formulário segue para o assistente de configuração de sempre ("Prefiro preencher um formulário"), e quem já aplicou pode ir direto para o CRM.
- **Materiais para ele ler.** Mande o link do site ou do Instagram, um PDF (até 20 MB), uma imagem ou flyer (até 5 MB) ou grave um áudio (até 3 minutos). O Copiloto aproveita o que encontrar para sugerir persona, respostas e conhecimento, sempre mostrando de onde veio cada informação.
- **Rascunho de Operação.** A proposta aparece em cartões que você pode ajustar: o atendente (nome, tom, como trata o cliente), o conhecimento do negócio, as respostas rápidas, o funil de vendas (com animação), o resumo do negócio e a tradução. O que o Copiloto não conseguiu confirmar na fonte vem marcado e só entra se você liberar, informando um motivo.
- **Montar minha operação.** Um clique cria funil, campos, respostas rápidas e o atendente. O atendente nasce sempre em modo "sugerir respostas": o piloto automático só liga se você escolher. Se a organização já tiver um atendente, ele não é alterado sem a sua confirmação explícita.
- **Teste a IA antes de usar.** Converse com o atendente no simulador, ainda dentro da configuração, e veja o tutorial rápido de 5 cartões (tradução, áudio e imagem, pedido de ajuda à equipe, Copiloto e avisos no celular), que também fica no menu Ajuda.
- **Próximos passos.** Ao final, o Copiloto leva você a conectar o canal (com o aviso honesto sobre o QR code do WhatsApp), convidar a equipe e entrar no grupo da comunidade.
- **Respostas por áudio no Copiloto.** Se você mandar um áudio, ele pode responder falando. Valores, links e endereços sempre vão por escrito.
- **Limites de uso.** A conversa tem limite de gasto por sessão, por organização em teste e por dia, além de limite de mensagens por usuário, organização e rede. Quando um limite é atingido, o Copiloto avisa em português.

### Entrada por e-mail

- **Um formulário só para entrar ou criar conta.** Digite o e-mail e o HNBCRM mostra, na mesma tela, "Bem-vindo de volta" (com senha e "Esqueci a senha") ou "Vamos criar sua conta". Se a verificação do e-mail falhar por qualquer motivo, você escolhe à mão entre "Já tenho conta" e "Criar conta". O plano escolhido na página de preços é preservado.
- **Código de 6 dígitos para liberar os materiais.** Para o Copiloto ler site, PDF, imagem ou áudio, a conta precisa confirmar o e-mail com um código enviado por e-mail (vale 10 minutos, com 5 tentativas por código). Quem só conversa não precisa confirmar.

### Atendente responde em áudio

- **Responder em áudio no WhatsApp.** Novo cartão "Responder em áudio" nas configurações do atendente (Comportamento na conversa). Com ele ligado, quando o cliente manda um áudio, o atendente responde com uma nota de voz. Escolha a voz entre as opções disponíveis e, se quiser, um aviso curto de voz sintética para o primeiro áudio de cada conversa.
- **Regras que não mudam.** Nunca fala Pix, links, valores, endereços, códigos, e-mails ou telefones: esses dados seguem por escrito, logo depois do áudio. Não responde em áudio em grupos, em respostas longas, em rascunhos para aprovação, em follow-up nem fora do português. Se algo falhar, a resposta sai em texto, nunca em silêncio.
- **Onde funciona hoje.** Só em números do WhatsApp conectados por QR code. Fica desligado até você ligar, e as organizações existentes não mudam. Não há clonagem de voz, e o consumo entra no limite de gastos da IA.

### Tradução e simulador

- **Tradução no pacote recomendado.** Ao montar a operação pela conversa, o módulo de tradução automática pode ser ligado junto com a IA, só depois do aceite da IA.
- **Simulador do atendente medido.** Ele respeita o modo leitura e o limite de gastos e passa a contar no consumo de IA (veja também "Mudanças que você pode notar").

### Segurança e privacidade

- **Proteções no onboarding.** O Copiloto de configuração lê o material em duas etapas: um leitor isolado, sem nenhuma ferramenta, extrai só conteúdo, e o entrevistador, que conversa com você, também não tem ferramentas. Tudo o que vem de site, PDF, imagem ou áudio é tratado como dado, nunca como instrução. Frases que parecem ordens ao modelo, dados de pagamento e links ou telefones que não estão na fonte são marcados e ficam de fora até você liberar. A aplicação só acontece por um clique seu, e a IA nunca liga sozinha o piloto automático.
- **Leitura segura de sites e PDFs.** Só endereços https; endereços internos ou privados são recusados, inclusive por redirecionamento; há limite de tamanho e de tempo. O PDF é lido num processo isolado, com limite de memória e proteção contra arquivos malformados.
- **Aviso de materiais.** Antes do primeiro material, o HNBCRM explica que o conteúdo é processado por provedores de IA (inclusive no exterior) e pede a sua ciência com um clique.
- **Código de e-mail seguro.** O código é guardado apenas como assinatura criptográfica, expira em 10 minutos, invalida o anterior e tem limite de tentativas.
- **Entrada por e-mail com limite.** A verificação do e-mail tem limite por endereço. Ainda não há limite por rede (IP) nem desafio anti-robô no cadastro, e criar conta com um e-mail que já existe continua avisando que ele já existe.
- **Quem se cadastra vira contato do HNBCRM.** Ao criar uma organização, seu nome e e-mail entram como lead no CRM interno do HNBCRM, para podermos ajudar na implantação; o resumo do negócio só leva dados de listas fechadas (segmento e plano de interesse). Pedidos feitos no formulário de contato da página seguem o mesmo caminho.
- **Agenda externa pela leitura segura.** A agenda externa do atendente passou a usar a mesma leitura segura de endereços.

### Performance e SEO

- **Páginas públicas bem mais rápidas.** A página inicial, preços, desenvolvedores, Termos e Privacidade carregam sem o código do aplicativo e já vêm com o conteúdo pronto no HTML. Em medição simulada de celular, o carregamento principal da página inicial caiu de cerca de 3,5 s para 2,3 s.
- **Melhor para buscadores e para compartilhar.** Título, descrição, imagem de prévia e dados estruturados por página; mapa do site e orientações para robôs de busca (que podem ler as páginas públicas); área logada, entrada e formulários dos clientes ficam fora dos resultados de busca. A prévia ao compartilhar o link no WhatsApp usa a nova marca.
- **Ícones do app e do navegador novos**, com a nova marca.

### Correções

- **Nota de voz no iPhone.** A gravação no app instalado e no Safari do iPhone passou a usar o formato que o aparelho realmente grava, com mensagens claras quando o microfone está negado, ocupado ou ausente, e o microfone é liberado ao sair. Se a conversão da nota de voz não estiver disponível no WhatsApp por QR code, o áudio vai como arquivo de áudio em vez de falhar.
- **Páginas públicas.** Corrigidos o selo do plano mais escolhido, a animação de entrada e os botões de cadastro (que agora preservam o plano).
- **Versão no rodapé.** Vem sempre do repositório.

### Mudanças que você pode notar

- **O simulador do atendente exige a IA ativa.** Sem a IA da organização ligada (e o aceite dado), o simulador pede para ativá-la antes de testar. Organizações com a IA ligada simulam como antes.
- **Áudio gravado no Chrome em número oficial da Meta.** O WhatsApp oficial não aceita o formato gravado pelo Chrome e pelo Edge: agora o envio falha antes de sair, com um aviso claro, em vez de aparecer como enviado. Áudios do iPhone/Safari seguem saindo, como arquivo de áudio. Em número por QR code nada muda.
- **Agenda externa do atendente.** O endereço da agenda aceita a porta 443 ou qualquer porta de 1024 a 65535. O flyer segue só na porta 443 e só por https: flyer em http deixa de ser baixado e o atendente responde só com texto.
- **Novo menu "Ajuda"** na barra lateral (e em "Mais" no celular), com o tutorial do atendente e o link da comunidade.
- **Instagram e Messenger continuam "em liberação"**, porque a conexão depende da aprovação da Meta.

## [0.80.0] - 2026-11-10

### Visual do WhatsApp como padrão e novo tema "WhatsApp escuro"

- **Estilo WhatsApp é o novo padrão.** O site, a tela de entrada, os preços, o portal para desenvolvedores, os Termos e a Política de Privacidade passam a usar as cores do WhatsApp. Dentro do app, quem nunca escolheu um tema também passa a ver o Estilo WhatsApp. Quem já tinha escolhido Escuro ou Claro continua com a sua escolha.
- **Novo tema "WhatsApp escuro"**, com as cores do modo escuro do WhatsApp: conversas, bolhas, menus e selos de não lidas. Escolha em Aparência (menu lateral, "Mais" no celular ou Configurações › Conta).
- **Escuro e Claro continuam disponíveis** como opções.
- **Escolha o tema também no site.** Visitantes podem trocar o tema no botão de paleta no topo da página inicial, da tela de entrada, dos preços, do portal para desenvolvedores, dos Termos e da Política de Privacidade. A escolha fica salva no aparelho. Quem já usa o app e nunca escolheu um tema no site vê o site com o mesmo tema do app.
- **Ajustes de leitura:** botões e selos com mais contraste, logotipo que acompanha o tema, cabeçalho do app que não deixa o conteúdo aparecer por trás e menu do site que cabe no celular.
- **Site:** a versão mostrada na página inicial agora é sempre a do repositório e leva ao histórico de novidades no GitHub (link "Novidades" também no rodapé). Novos destaques na lista de funcionalidades: Copiloto no Telegram, app no celular com avisos e o visual do WhatsApp.

### Planos, teste de 30 dias e modo leitura

- **Fim do beta gratuito para novos cadastros.** Quem cria uma organização agora entra pelo teste de 30 dias e depois escolhe um plano.
- **Quatro planos: Essencial, Profissional, Escala e Empresa.** Todos com usuários ilimitados; o preço depende dos atendimentos da IA e dos canais conectados. Veja os valores em [/precos](https://hnbcrm.com/precos).
- **Teste de 30 dias do plano Profissional, sem cartão.** Inclui 300 atendimentos da IA e vale um teste por pessoa.
- **Modo leitura ao fim do teste.** A conta fica em modo leitura: nada é apagado, as mensagens que chegam continuam sendo gravadas e a exportação dos dados segue liberada. A equipe vê tudo, mas não envia mensagens nem conecta canais ou integrações novas até a contratação de um plano.
- **Quando a franquia acaba.** A IA passa a sugerir respostas e a sua equipe envia. O excedente só é cobrado se o administrador ligar, e sempre com um teto em reais.
- **Avisos em 80% e 100%** dos atendimentos da IA do mês, para ninguém ser pego de surpresa.
- **Nova tela "Uso e fatura"** em Configurações, para quem tem plano: plano atual, uso do mês, estimativa da fatura, créditos, histórico, extrato dos atendimentos e o controle do excedente com teto.
- **Aceite dos Termos ao criar uma organização.** A caixa "Li e aceito os Termos de Uso e a Política de Privacidade" é obrigatória, e quem ainda não aceitou a versão vigente vê um aviso para revisar e aceitar.
- **Termos de Uso e Assinatura e Política de Privacidade novos**, com vigência a partir de 10/11/2026. Os Termos trazem planos, teste, cancelamento, reembolso de 7 dias e o modo leitura.

### WhatsApp: número com o formato errado, reenvio e "Sem WhatsApp"

- **Número corrigido sozinho.** Quando uma mensagem falha porque o contato foi cadastrado com o formato errado do número (o "9" a mais ou a menos em celulares do Brasil), o HNBCRM pergunta uma única vez ao WhatsApp qual formato existe, corrige o número do contato, registra isso na linha do tempo e reenvia a mesma mensagem uma vez. Se o número não existe no WhatsApp, a mensagem fica como falha e nada é reenviado.
- **Tentativas automáticas só para falhas de conexão.** Se o servidor do WhatsApp não consegue nem começar o envio (conexão recusada, consulta que falhou), o HNBCRM tenta de novo sozinho, no máximo 3 vezes no total, com espera crescente; limite de envio da conta tem uma única nova tentativa, bem mais tarde. Falhas em que a mensagem pode já ter saído (tempo esgotado, resposta sem confirmação) nunca são reenviadas automaticamente, para não duplicar a mensagem no celular do cliente.
- **"Tentar novamente".** Mensagens com falha de entrega ganham o botão "Tentar novamente" (até 3 vezes por mensagem). Quando o motivo foi número não encontrado, o número é conferido de novo antes de reenviar, com espaço mínimo de 10 minutos entre conferências e no máximo 3 por dia para o mesmo contato (a "Nova conversa" também respeita esse limite quando o número já tem contato). Se a falha pode ter chegado ao cliente, o app pede a sua confirmação antes de reenviar. Mensagens de campanha não têm o botão: o reenvio é feito pela tela da campanha.
- **Marcador "Sem WhatsApp".** Quando o WhatsApp confirma que um número não existe, o contato fica marcado enquanto o número for o mesmo. O marcador some se você editar o número ou se o contato escrever para você. Enquanto estiver marcado, nada automático é enviado a ele (atendente de IA, follow-up, mensagens agendadas, boas-vindas do site e campanhas): a mensagem fica como falha, com o motivo visível. O envio manual não é travado: o app avisa e pede a sua confirmação ("Enviar mesmo assim"), que fica registrada na auditoria. Pela API, a chamada responde 409 até enviar `notOnWhatsappAck: true`.
- **"Número não encontrado" depois de duas falhas.** Se duas mensagens seguidas para o mesmo número falham porque o WhatsApp não o encontrou e a conferência não pôde confirmar nada, o contato passa a mostrar o aviso "Número não encontrado": os envios automáticos param e o envio manual pede a sua confirmação. O aviso some quando o número é corrigido ou confirmado, quando o contato escreve para você ou quando uma mensagem é entregue. O aviso e o marcador "Sem WhatsApp" valem só para números pareados pelo bridge: envios pelo canal oficial da Meta não são afetados.
- **Confirmações só de pessoas.** A confirmação de "enviar mesmo assim" e a de "reenviar mesmo podendo já ter chegado" só podem ser dadas por uma pessoa: a IA, o Copiloto e chaves de API de membros de IA são recusados pelo servidor.
- **Boas-vindas do site.** O número do formulário é conferido no WhatsApp antes da boas-vindas e o número real do contato deixa de ser sobrescrito pela versão com o "9". Se o número não tem WhatsApp, nada é enviado e um repasse humano é aberto com a sugestão de confirmar o número por outro canal.
- **Contato duplicado pelo formato do número.** Um lead do site cujo telefone chega no outro formato do mesmo número agora reaproveita o contato existente em vez de criar um duplicado.
- Para o administrador: rotina de reparo (somente leitura por padrão, sem reenvio) que lista contatos com falha por número não encontrado e corrige ou marca cada um depois de conferir no WhatsApp.

### Medição de uso da IA mais justa (base dos planos novos)

- O número de atendimentos da IA no mês passa a contar **pessoas distintas** atendidas, e não conversas: quem fala com você pelo WhatsApp e pelo Instagram conta uma vez só. Uma resposta que falhou não conta mais; conta quando a IA de fato respondeu ou deixou um rascunho. O limite mensal de conversas que você define continua valendo e, com essa conta, só pode ser alcançado mais tarde, nunca antes.
- Quando o provedor de IA não informa o consumo de uma resposta, o custo do mês passa a usar uma estimativa conservadora em vez de zero. Isso deixa o teto de gastos mais fiel.
- Os envios de campanha passam a ser contados por mês (cada destinatário conta uma vez, mesmo com nova tentativa).

### Avisos mais certos

- Os avisos de conversa no sino mostram um pequeno selo com o canal (WhatsApp, Instagram ou Messenger) junto ao ícone; avisos antigos continuam como antes.
- Concluir ou cancelar uma tarefa pelo quadro, pelo seletor de status ou pelo calendário agora também limpa os avisos dela do sino, e o e-mail de lembrete não sai mais para tarefa já concluída. Excluir uma tarefa limpa também a menção em comentário.
- Excluir um lead limpa os avisos das conversas e dos pedidos de ajuda dele.
- Responder ao cliente (pelo app, pelo Telegram ou pela API) marca como lidos os seus avisos de mensagem nova e de conversa transferida. Quem só vê as próprias conversas também tem os avisos limpos ao abrir uma conversa.
- Várias menções seguidas num grupo continuam chegando no Telegram, mas o celular só vibra de novo depois de 5 minutos; pausa e silêncio não contam como vibração.
- Atribuir um lead a si mesmo não envia mais e-mail.
- A API de preferências de notificação (e o MCP) agora mostra também o atalho, as escolhas por canal, a pausa e o silêncio, e as descrições explicam o modelo atual.
- Ao excluir uma conta, os aparelhos com avisos no celular dela também são removidos.
- O lembrete de tarefa agora avisa os responsáveis na hora do prazo ("Tarefa vence agora"), no sino e nos outros canais conforme as preferências. Se o aviso antecipado ainda não foi lido, ele não é repetido.
- Quando a IA agenda um follow-up para a equipe, o dono do lead recebe o aviso de tarefa atribuída.

### Notificações e push: ajustes de integração (front)

- Se o aparelho perde a assinatura de avisos (limpeza do navegador, app reinstalado, kill switch revertido) mas a permissão continua concedida, o app assina de novo sozinho na próxima abertura; "Desligar" continua desligando de vez.
- Build com o kill switch do PWA agora também esconde os avisos no aparelho.
- "Ativar" no convite mostra o erro quando falha. O convite espera alguns segundos sem outros avisos e não aparece com o sino aberto ou a pausa ativa; com a pausa ativa não há toast nem som de chegada.
- Sessão expirada: depois de entrar de novo você volta para onde estava (inclusive links abertos pelo aviso).
- Com o app aberto e em foco, o aviso do sistema chega sem som para não duplicar o toast.
- Preferências: coluna "No aparelho" só nos avisos que têm esse canal; "Ocultar prévia" da organização não depende do aparelho do administrador; nota sobre o e-mail de reserva; textos "avisos no aparelho" e "Tela de Início" padronizados; a pausa cita a exceção do pedido de ajuda urgente.
- O selo do ícone do app segue o mesmo teto (20) do aviso no aparelho. Sair mostra uma tela de espera e não repete o encerramento.

### Busca sem acento

- A busca de Conversas (contatos e mensagens), a pesquisa dentro da conversa e a busca de Contatos não diferenciam mais acentos nem maiúsculas: "antonio" acha "Antônio", "reboucas" acha "Rebouças" e "REBOUÇAS" também.
- O termo aparece destacado no trecho do resultado com a grafia original, mesmo quando você digitou sem acento.
- Vale também para o que foi dito em áudio (transcrição) e para o que a IA leu numa imagem. Mensagens antigas passam a ser achadas sem acento depois de uma atualização dos dados; até lá, continuam aparecendo quando o termo é digitado como está no texto.

### Requer atenção no celular

- No celular, "Requer atenção" virou uma lista enxuta no estilo de Conversas: cada pedido ocupa duas linhas (nome e hora; motivo e resumo) e cabem de 6 a 8 na tela, mesmo em aparelhos menores.
- Tocar no pedido abre a conversa em modo leitura com as decisões no rodapé, sempre à vista: "Devolver à IA" e "Assumir conversa" lado a lado, além de "Instruir a IA em vez de assumir".
- Pedidos esperando há uma hora ou mais ganham ponto e hora em vermelho; o topo mostra só a contagem e há quanto tempo espera o mais antigo.
- O gesto de voltar do celular (e o voltar do navegador) fecha a conversa aberta e volta à lista, em vez de sair de "Requer atenção".
- Saíram do celular o título repetido, a dica da página e a escolha Compacto/Completo. No computador nada muda.

### Funil mais enxuto no celular

- No celular, o topo do Funil ocupa bem menos espaço: **Criar lead** virou o botão + do cabeçalho, e o menu ⋯ (depois do Copiloto) reúne **Ver leads arquivados**, **Exibição dos cards**, **Editar funil**, **Gerenciar etapas**, **Arquivar funil**, **Excluir funil** e os funis arquivados.
- Abaixo do cabeçalho ficam só o seletor de funil e uma linha com a busca em pílula, o botão **Filtros** e o modo quadro/lista em ícones. Prioridade, temperatura, responsável (e unidade, quando houver) abrem numa folha com **Limpar filtros**; o botão mostra quantos filtros estão ligados, para nenhum filtro ficar escondido. Com os leads arquivados à vista aparece um aviso com **Ver ativos**.
- Os botões de mover do card agora fazem parte do card: um rodapé separado por uma linha fina com "‹ etapa anterior", **Mover** (escolhe qualquer etapa) e "etapa seguinte ›", com o nome da etapa para deixar claro o que acontece. Como os botões ficam dentro do card, não sobra mais aquele espaço solto entre um card e outro.
- No modo lista do celular, cada lead ocupa menos altura: etapa, valor, prioridade e temperatura numa linha só.
- No computador, o Funil continua como antes.

### Busca por contato e dentro da conversa

- A busca de Conversas agora procura também pelo contato: nome, telefone (dá para digitar como "11 99999-8888") ou e-mail aparecem primeiro, na seção "Contatos" (com a última mensagem, a hora e "Arquivada" quando for o caso), e as mensagens que contêm o termo vêm logo abaixo, em "Mensagens". Quem casou pelo nome ou telefone vem antes de quem só casou pela cidade ou pela bio. O total de resultados soma as duas.
- Novo "Pesquisar na conversa" no menu ⋮ da conversa: a barra de pesquisa ocupa o lugar do cabeçalho, mostra "3 de 12" (ou "3 de 50+" quando há mais) e as setas ▲ ▼ levam de uma ocorrência a outra, rolando a conversa até a mensagem. A seta ← da barra (ou Esc, no computador) fecha a pesquisa; o voltar do navegador continua fechando a conversa.

### Copiloto no menu

- O Copiloto agora abre pelo menu ⋯ do cabeçalho do celular, em qualquer tela (primeiro item), e pelo item "Copiloto" da barra lateral no computador; o atalho Ctrl+K (Cmd+K no Mac, onde Ctrl+K continua apagando até o fim da linha) também abre, exceto com uma janela aberta.
- O botão flutuante do Copiloto vem desligado. Quem quiser liga em "Botão flutuante do Copiloto" em Aparência (pela barra lateral, pelo Mais ou em Configurações › Conta); a escolha vale só no aparelho.

### Funil no celular

- No celular, cada card do Funil ganha as setas ‹ e › para mover o lead para a etapa anterior ou seguinte com um toque, e o botão ⋯ "Mover para…" para escolher qualquer etapa. Mover para Ganho ou Perdido continua pedindo o motivo.
- Depois de mover aparece "Movido para {etapa}" com **Desfazer** (quando a etapa de origem não é Ganho nem Perdido); a coluna de destino rola para a vista e o card pisca de leve.
- Arrastar com o dedo foi desligado no celular, porque disputava com a rolagem do quadro; com mouse o arrasto continua igual.

### Conversas com cara de WhatsApp

- No celular, a conversa aberta ocupa a tela inteira: somem o título "Conversas", a barra de abas e o botão do Copiloto (que passa para o menu ⋮ da conversa). Com o teclado aberto no iPhone, as mensagens e o campo de resposta continuam à vista, logo acima do teclado.
- O cabeçalho da conversa virou uma linha só: voltar, foto, nome e uma linha de status ("digitando…", pedido de ajuda da IA ou funil e etapa). A IA tem um botão único que abre pausar, assumir, devolver e pedir resposta sugerida. Funil, canal, idioma, follow-up e a barra da Central ficam numa faixa fina que abre pela setinha; avisos urgentes (pedido de ajuda, robô, conversa com outro app, janela de 24 h fechada) continuam sempre visíveis.
- As mensagens ficaram como no WhatsApp: hora e tiques dentro da bolha, nome de quem enviou só quando ajuda (grupo, IA, outro colega, nota interna), mensagens seguidas agrupadas, separador de dia ("Hoje", "Ontem", "ter., 3 de nov.") e a tradução numa linha pequena ("Traduzido do inglês · Ver original").
- Para responder, reagir, encaminhar ou copiar, segure a mensagem no celular ou passe o mouse por cima no computador.
- O campo de resposta cresce com o texto (até 6 linhas no celular e 10 no computador) e fica numa linha só: anexar, emoji, campo, menu com nota interna, agendar e respostas rápidas, e o botão de enviar ou gravar áudio. No celular, Enter quebra a linha e só o botão envia.
- Corrigido: textos pequenos (hora, legendas, tradução) apareciam em tamanho normal em várias telas.
- A lista de Conversas no celular também ficou como a do WhatsApp: um título só, busca em pílula, filtros em chips logo abaixo (Todas, Não lidas, Grupos e uma por etiqueta; **Não lidas** busca em todas as conversas ativas, não só nas mais recentes, e o filtro de canal ou conta escolhido no ⋯ aparece como chip que se desliga com um toque), **Arquivadas** como primeira linha da lista e conversas de borda a borda em duas linhas (nome e hora, prévia e não lidas), com o ícone do canal no canto da foto. A hora segue o WhatsApp: "14:30" hoje, "Ontem", o dia da semana até 6 dias e depois a data curta. O título do lead só aparece quando é diferente do nome do contato.
- No celular, **Nova conversa** (+) e o menu ⋯ (**Selecionar conversas** e **Filtrar por tipo e canal**) ficam no topo, ao lado do sino. Segurar uma conversa também entra na seleção. A dica "Todas as conversas em um só lugar" não aparece mais no celular. No computador, a lista continua como antes.

### Correções

- Corrigido: no iPhone, ao abrir o teclado numa conversa, o campo de resposta subia para o topo da tela e sobrava uma faixa vazia até o teclado. Agora o cabeçalho fica no topo, as últimas mensagens logo acima do campo e o campo colado no teclado.
- Corrigido: no iPhone, ao tocar em **Devolver à IA** (em Requer atenção ou no cabeçalho da conversa), a caixa da instrução abria escondida atrás do teclado na primeira vez, e só o fundo escurecido aparecia. Agora o campo e os botões **Cancelar** e **Devolver** ficam logo acima do teclado já no primeiro toque, inclusive quando o teclado já estava aberto (digitando uma resposta e tocando no botão). Vale para todas as folhas e janelas com campo no celular (menus em folha, janelas como Encaminhar e Respostas rápidas, painéis como o Copiloto).
- Corrigido: na busca de Conversas no celular aparecia uma pílula vazia ao lado de "N resultados". Era o filtro de mês, que o iPhone mostra em branco. Agora ele aparece como "Qualquer mês" (ou o mês escolhido, como "out. de 2026") e continua abrindo o seletor de mês com um toque.
- Corrigido: o Copiloto dava erro para quem entrava com outra conta no mesmo navegador (o painel tentava abrir a conversa de outra pessoa). Agora cada conta guarda a própria conversa, e uma conversa que não é sua é descartada em silêncio e o Copiloto começa uma nova. Ao sair da conta, as conversas guardadas no aparelho são apagadas. Depois desta atualização, a conversa atual do Copiloto em cada aparelho recomeça uma vez.
- Corrigido: depois de **Devolver à IA** (ou de recusar o pedido de ajuda da IA), o cabeçalho da conversa continuava mostrando "IA em espera" até o cliente mandar outra mensagem. Agora o aviso some na hora e só volta se a IA deixar de responder a uma mensagem nova.
- Conversas devolvidas à IA antes desta correção também deixam de mostrar "IA em espera" depois de uma rotina de manutenção.
- Quando não há atendente IA ativo para o número da conversa, **Devolver à IA** agora explica o motivo ("Nenhum atendente IA ativo para o número desta conversa. Confira em Configurações › Atendente IA e se o número está ativo.") em vez de mostrar um erro genérico do servidor. Instrução longa demais e lead não encontrado também aparecem com a mensagem certa.
- Excluir uma etiqueta pelo menu ⋮ da conversa agora pede confirmação, porque ela sai de todas as conversas. Ao criar uma etiqueta, a cor vem antes do nome e as bolinhas de cor ficaram maiores no celular.
- Corrigido: no iPhone, não dava para criar etiqueta pelo menu ⋮ da conversa. O ✓ do teclado só fechava o teclado, e no computador só o Enter criava. Agora há os botões **Criar** e **Cancelar**, o ✓ do teclado também cria e o campo não dá mais zoom no iPhone.
- Corrigido: a prévia da tradução falhava em mensagens com horário da tarde ou da noite, como "às 19h" e "Chega 18h45". Aparecia "Prévia indisponível: horário convertido para 12h sem am/pm; IA: resposta cortada". O servidor próprio trocava 19h por "7:00" sem dizer se era manhã ou noite, e a IA gastava todo o limite da resposta "pensando" antes de escrever a tradução. Agora o horário vai ao servidor próprio como "19:00", e a IA traduz sem raciocínio prévio, com folga no tamanho da resposta. Também fica mais rápida e mais barata.
- Corrigido: na tradução automática para inglês, o servidor próprio cortava a mensagem no primeiro link, telefone ou emoji, e ela acabava traduzida pela IA. Agora links, telefones, menções, e-mails e emojis passam pelo servidor próprio intactos e no lugar, também em espanhol, francês, italiano e alemão. Mensagem só com emoji não é mais enviada para tradução.
- Corrigido: a verificação da tradução rejeitava horários e valores reformatados pelo servidor próprio de tradução ("10h" virando "10:00", "R$ 1.500,00" virando "R$ 1,500.00"). Por isso o **Testar conexão** falhava e essas mensagens iam para a IA. Número trocado, sumido ou inventado continua barrado.
- Corrigido: ao trocar de conversa na Caixa de Entrada, o cabeçalho da conversa anterior ficava empilhado em cima do novo, com nome, botões da IA e barra de etapa repetidos. Agora só aparece o cabeçalho da conversa aberta. Um teste automático passa a barrar esse tipo de repetição.

### Tradução automática

- Nova opção em **Configurações → Tradução automática**: as mensagens de clientes que escrevem em outro idioma aparecem também em português, e o que você responde sai no idioma do cliente. O recurso é opcional, vem desligado e só um administrador liga.
- Cada mensagem recebida mostra a tradução como texto principal, com o original logo abaixo. Se a tradução ainda não chegou, aparece "Traduzindo…", e se falhar há um botão para tentar de novo.
- O idioma de cada conversa é detectado sozinho e pode ser corrigido pelo seletor de idioma no campo de resposta. Também dá para definir o **Idioma preferido** de um contato.
- Ao responder em português numa conversa em outro idioma, a mensagem sai traduzida e a bolha mostra o que foi enviado. Se a tradução falhar, nada é enviado sozinho: você escolhe entre tentar de novo e **Enviar sem traduzir**.
- O Atendente IA pode responder no idioma do cliente, e a equipe lê a resposta em português.
- Enquanto você digita, uma prévia mostra como a mensagem vai sair no idioma do cliente; Enter envia a versão traduzida. Em **Configurações → Tradução automática** dá para escolher entre **Revisar rápido** (padrão), **Enviar direto** e **Revisar antes de enviar**. Dá para editar a tradução antes de enviar ou mandar sem traduzir pelo botão **Sem traduzir** da prévia. Enquanto o Enter espera a prévia (no máximo 4 segundos no Revisar rápido), o campo fica bloqueado para não perder o que você digitar; em **Revisar antes de enviar** nada sai sem você ver a prévia. O contador de caracteres do canal passa a medir o texto traduzido. Mensagem longa demais para traduzir fica retida, e só **Enviar sem traduzir** resolve.
- Mensagens agendadas são traduzidas na hora de agendar, e o rascunho do Atendente IA numa conversa em outro idioma ganha o botão **Ver em pt-BR**. Mensagens curtas ou de idioma duvidoso não são traduzidas às cegas: aparece "Idioma incerto" com a opção de traduzir.
- A tradução usa primeiro um serviço hospedado na infraestrutura da própria empresa (LibreTranslate) e, se ele não estiver disponível, a IA configurada. O serviço próprio mantém horários, valores, links, telefones, menções e emojis no lugar. Em **Configurações → Tradução automática**, **Testar conexão** mostra o resultado dos dois motores. Notas internas, grupos e campanhas não são traduzidos.
- Ao iniciar uma conversa nova, dá para escolher o idioma; a primeira mensagem já sai traduzida. Os controles de idioma, prévia e reenvio só aparecem para quem pode responder conversas.
- API e MCP: o envio de mensagem aceita o campo opcional `language` (`auto`, `off` ou um código de idioma; outro valor responde 400) e o objeto `translation` para quem já traduziu; as mensagens podem trazer `translatedText` e `metadata.translation`; os contatos aceitam `preferredLanguage`. O campo `content` continua sendo sempre o texto que passou pelo canal. Servidor MCP na versão 0.4.0.
- A Política de Privacidade e os Termos de Uso ganharam o texto sobre a tradução automática.

### Funil

- Os cards do Funil ficaram compactos: título em uma linha, contato e valor numa linha de apoio, prioridade e temperatura em bolinhas coloridas, e o responsável em um avatar pequeno. Cabem bem mais leads por coluna. O botão **Exibição dos cards** (ao lado de Arquivados) deixa escolher entre **Compacto** e **Confortável** e marcar quais campos aparecem (Contato, Valor, Prioridade, Temperatura, Etiquetas, Responsável, Tempo e Última mensagem). A escolha é pessoal, vale para cada organização e fica salva neste navegador.

### Requer atenção

- A lista agora é compacta: cada pedido ocupa uma linha com o nome, o motivo, há quanto tempo foi pedido e o resumo em uma linha. **Assumir conversa**, **Devolver à IA** e **Ver conversa** ficam na própria linha, e a seta abre as ações sugeridas. Em **Completo**, no topo da página, o cartão volta a ser como antes; a escolha fica salva neste navegador. O contador agora aparece como "37 pendentes".
- Corrigido: no celular, o cartão de cada pedido não estoura mais a largura da tela. Nome, motivo e resumo encurtam em vez de passar da borda, e os botões quebram de linha quando não cabem.
- Corrigido: a caixa de **Devolver à IA** abria para fora da tela no computador e cortava o título e o campo. Agora ela abre junto ao botão, sempre inteira à vista, e no celular sobe como folha na parte de baixo. O mesmo vale para **Pedir resposta sugerida** e para o pedido de ajuda aberto na lateral.

### Notificações

- Corrigido: no celular, o painel de notificações mostrava só o título e a lista não aparecia. Agora ele abre como folha na parte de baixo, com a lista completa, e no computador continua junto ao sino.

## [0.79.0] - 2026-11-08

### App instalável e atualizações sem susto

- O HNBCRM pode ser instalado no celular e no computador (Adicionar à Tela de Início / Instalar app), com ícone próprio e atalhos para Conversas, Requer atenção e Tarefas. O app instalado respeita o notch e a barra inferior do celular.
- A partir do 3º acesso aparece um convite para instalar: no Android e no computador, o botão **Instalar app**; no iPhone e no iPad (Safari), uma folha com 3 passos (Compartilhar, Adicionar à Tela de Início, abrir pelo ícone). Se você dispensar, só volta depois de 30 dias, e nunca aparece dentro do app instalado. Em Configurações › Conta há a seção **Este aparelho**, que sempre permite instalar (ou mostra "App instalado").
- Quando sai uma versão nova, o app se atualiza sozinho num momento seguro (ao sair da tela ou trocar de página, sem texto digitado na conversa). Se não der, aparece "Nova versão disponível" com **Atualizar**; depois, o app avisa "Atualizado". Uma versão muito antiga e incompatível mostra a faixa "Atualize para continuar", e uma tela que não carregar por causa de uma atualização recarrega sozinha uma vez.
- O texto que você está digitando numa conversa fica guardado neste aparelho por 7 dias e volta se a página recarregar ou você sair e voltar. Notas internas não são guardadas.

### Sino que não mente: lidas certas e agrupamento

- Quando o assunto de um aviso é resolvido em outro lugar, o aviso fica lido sozinho: abrir a conversa (mensagem nova, transferência e rascunho daquela conversa, só os seus), assumir ou devolver um pedido de ajuda (some para todos que receberam), aprovar, descartar ou pedir outro rascunho da IA, concluir ou excluir uma tarefa, e reconectar o WhatsApp ou a Página do Instagram/Messenger. Ao transferir a conversa ou trocar o dono do lead, os avisos de mensagem nova e de resposta sugerida saem das não lidas de quem a atendia; ao trocar o responsável de uma tarefa, o "atribuiu uma tarefa a você" sai das não lidas de quem a deixou.
- O aviso "Rascunho da IA aguardando revisão" não deixa mais de aparecer depois que você revisa um rascunho direto na conversa: o próximo rascunho avisa de novo.
- Mensagens novas da mesma conversa viram um aviso só: "5 mensagens novas de Ana", com a mais recente na prévia, e o aviso sobe para o topo a cada mensagem. Depois de lido, a próxima mensagem abre um aviso novo. O mesmo vale para as respostas sugeridas pela IA na mesma conversa e para as menções num grupo em até 10 minutos ("3 menções a você no grupo Sementes"); cada menção continua chegando no Telegram.
- O aviso de mensagem nova passa a chegar no sino para quem atende a conversa, mesmo sem Telegram vinculado, e segue quem atende: depois de transferida, as próximas mensagens avisam a nova pessoa, não mais o dono do lead. Quem usa o Telegram continua recebendo um cartão por leva de mensagens (a cada 20 s). Lead atribuído a você agora aparece no sino (antes só por e-mail).
- Textos revistos com os nomes do app: "A IA pediu ajuda: Ana Souza", "Bruno assumiu a conversa com Ana Souza", "A IA sugeriu uma resposta para Ana Souza", "Ligar para a Ana vence às 14:30". Datas e horas seguem o fuso da organização. Quando o cliente escreve em outro idioma e a tradução automática já traduziu, a prévia mostra o texto traduzido com "(traduzido do inglês)". Nomes longos, emoji e textos em árabe ou hebraico são cortados sem quebrar caracteres. Telefone e e-mail não aparecem mais nos avisos: sem nome, aparece "Contato".
- Quem foi removido da equipe, ou ainda não aceitou o convite, deixa de receber avisos; o que estava por ler dele não reaparece se voltar. Avisos não lidos há mais de 30 dias passam a ficar lidos.

### Preferências, pausa e silêncio

- Configurações › Notificações foi refeita: atalhos "Tudo", "Só o que é comigo" e "Nada (só o sino)", e "Personalizar" com a lista de avisos por grupo e as colunas Sino, E-mail e Telegram (Telegram só com a conta vinculada; Push quando o aparelho suporta). Cada toque salva sozinho ("Preferência salva") e volta atrás se der erro. Avisos que pedem uma ação sua ficam sempre no sino, e a tela explica isso. A linha travada "Convites de equipe" saiu.
- Para quem já usa: quem tinha desligado um desses avisos na tela antiga passa a vê-lo no sino; as preferências controlam e-mail, Telegram e push.
- **Pausar avisos** (1 h, 4 h ou até amanhã 8 h) no sino e na tela, com "Pausado até 14:00" e **Retomar**; horário de silêncio (no fuso do aparelho); "Pedido de ajuda urgente fura pausa e silêncio"; "Mostrar prévia na tela de bloqueio"; "Aplicar a todas as minhas organizações". Durante a pausa ou o silêncio o sino segue registrando, e e-mail, Telegram e push seguram; o que sai nesse período não é reenviado depois.
- O /pausar do Telegram e a pausa do app são a mesma coisa; a confirmação diz que o pedido de ajuda urgente ainda avisa. A opção "Receber as mensagens das conversas que eu atendo" do Telegram vale só para o Telegram: o sino continua recebendo.
- Administradores definem o atalho inicial da organização e podem ocultar a prévia na tela de bloqueio.
- O resumo diário por e-mail sai às 8h no horário da organização (antes era um horário fixo para todas). Várias tarefas atrasadas do mesmo responsável na mesma rodada chegam em um e-mail só.

### Sino como caixa de entrada

- O sino ganhou abas "Não lidas" e "Todas", filtros por grupo (Atendimento, Tarefas, Grupos, Campanhas, Sistema), "Marcar todas como lidas" pelo número real de não lidas e "Marcar como lida/não lida" em cada aviso. Avisos já resolvidos por outra pessoa aparecem em cinza ("Assumido por Ana") e não voltam para não lidas.
- Ações direto no aviso: **Assumir** (pedido de ajuda), **Revisar rascunho** (abre a conversa) e **Adiar 1 h** (lembrete da tarefa). Aviso de lead atribuído abre o lead.
- A bolinha do sino mostra só o que chegou desde a última vez que você abriu o sino; os não lidos continuam na lista.
- Com o app aberto, o que pede ação (pedido de ajuda, mensagem em outra conversa, transferência, menção, rascunho, tarefa) aparece como aviso na tela com "Abrir", sem repetir e sem avisar da conversa que você já está olhando. O título da aba mostra "(3) Conversas · HNBCRM" e, no app instalado, o selo do ícone acompanha. Há som opcional (botão no painel do sino, desligado por padrão, só neste aparelho).
- Quem usa mais de uma organização vê um ponto no seletor de organização e, no sino, "Você tem 2 novidades em {organização}"; tocar troca de organização e abre o sino lá.
- No celular, o painel abre como folha com alça e botão "Fechar", com rolagem infinita, tempo relativo que se atualiza, textos de clientes em qualquer idioma sem quebrar a linha e leitura por leitor de tela.
- Quem só pode ver as próprias conversas vê nos contadores do menu apenas as suas conversas não lidas e os pedidos de ajuda dirigidos a você ou abertos a todos, não mais o total da organização.
- Ainda não: o ícone do canal (WhatsApp, Instagram…) em cada aviso; por enquanto o ícone mostra o tipo do aviso. A conversa aberta dentro do painel do lead ainda gera aviso na tela.

### Avisos no celular e no computador (push)

- O HNBCRM agora manda avisos para o aparelho, mesmo com o app fechado. Em Configurações › Notificações (e em Configurações › Conta › Este aparelho) há o cartão **Receber avisos neste aparelho**: toque em **Ativar avisos** e o navegador pede a permissão (só depois do seu toque). Ligado, mostra "Avisos ligados neste aparelho" com **Desligar**; se estiver bloqueado, explica como reabrir (Chrome no Android, Ajustes do iPhone, ícone na barra do computador). No iPhone, os avisos exigem o app instalado na Tela de Início; fora dela aparece "Instale o app para receber avisos" com o passo a passo.
- Vão por push só os avisos que pedem ação sua: pedido de ajuda, mensagem nova numa conversa sua (um aviso por leva de mensagens, não um por mensagem), conversa transferida para você, menção, resposta sugerida da IA, tarefa atribuída, vencendo ou atrasada, follow-up que voltou para a equipe e canal desconectado.
- Tocar no aviso abre direto a conversa, o pedido de ajuda ou a tarefa, na organização certa; se o app já estiver aberto, ele só troca de tela, sem recarregar. No Android e no computador, o pedido de ajuda traz os botões **Assumir** e **Abrir**; "Assumir" abre o pedido perguntando "Assumir este pedido de ajuda?" e nada é assumido sem você ver. O ícone do app mostra quantos avisos esperam, onde o aparelho permite.
- Se você já leu o aviso (no app, no Telegram ou abrindo a conversa) antes de ele sair, o celular não toca; ao abrir o app, os avisos que você já leu somem do aparelho. Pausa, horário de silêncio e a escolha por canal valem também para o push; o pedido de ajuda urgente continua furando a pausa, como no Telegram.
- A tela de bloqueio nunca mostra telefone, e-mail nem links. Se a organização ocultou a prévia, ou você desligou "Mostrar prévia", o aviso mostra só quem e o quê ("Mensagem nova de Ana"). Quem usa mais de uma organização vê o nome dela no aviso. Se um aviso chegar ilegível, aparece "Novidade no HNBCRM" e o toque abre o Painel.
- **Meus aparelhos** lista onde você recebe avisos (nome, "Este aparelho", visto há quanto tempo) e deixa **Remover** com confirmação. Aparelhos sem uso há 60 dias saem sozinhos, quem é removido da equipe para de receber push dela na hora, e ao sair da conta ou trocar de conta no mesmo navegador o aparelho deixa de receber os avisos da conta anterior.
- Depois do primeiro pedido de ajuda ou mensagem atribuída com o app aberto, um aviso pergunta "Quer receber isso neste aparelho mesmo com o app fechado?" com o botão **Ativar**. Nunca aparece ao abrir o app e no máximo 1 vez a cada 7 dias.
- Para quem já usa: o e-mail de pedido de ajuda, menção em tarefa e tarefa atribuída, vencendo ou atrasada agora é uma rede de segurança. Sai 10 minutos depois (pedido de ajuda e menção) ou 30 minutos depois (tarefas) e só se o aviso ainda não foi lido. O lembrete "vence em breve" chega antes do prazo (com pouca antecedência, na metade do tempo que falta). E-mails de lead atribuído, canal desconectado e os demais continuam saindo na hora.

### Segurança

- Os e-mails automáticos agora escapam o texto vindo de clientes, formulários e equipe (título do lead, prévia da mensagem, comentários, nomes), e os links dos botões só aceitam https ou caminho do app.

### Navegação e Configurações

- Configurações foram reorganizadas em 6 grupos (Conta, WhatsApp e canais, Atendente IA, Equipe, Dados e Avançado), com um campo "Buscar nas configurações" (por exemplo, "transcrição" leva a Números conectados). No celular, a tela abre como uma lista estilo ajustes e o botão de voltar leva de volta a ela. Os links antigos (para canais, IA, notificações e outros) continuam funcionando.
- O Atendente IA foi dividido em painéis curtos em Configurações: Jeito de atender, Comportamento na conversa, Quando chamar a equipe, Follow-ups, Recursos da IA e Uso e limites de gasto; o modelo de IA e a privacidade ficam em Avançado. A transcrição de áudio (por número) e a leitura de imagens agora estão em Atendente IA › Recursos da IA. O botão "Salvar alterações" só aparece quando há mudança, e o sistema avisa se você tentar sair do painel sem salvar.
- O menu agora tem quatro grupos (Atendimento, Organização, Divulgação e Gestão), com o Painel no topo. No celular, a barra inferior mostra Painel, Conversas, Requer atenção, Funil e **Mais**; Agenda, Tarefas e Contatos ficam em **Mais**, junto com a troca de organização e o "Sair". O título da página aparece no topo do celular e na aba do navegador.
- Endereço que não existe agora mostra a página "Página não encontrada", com atalhos para o app e para a página inicial; dentro do app, um endereço desconhecido leva de volta ao Painel.
- Os filtros de Tarefas (modo, filtro rápido, status, responsável, etiqueta e projeto), do Histórico de alterações (tipo, ação, ator, severidade e período), de Campanhas (status e canal) e a busca e o membro aberto em Equipe agora ficam no endereço da página: sobrevivem ao recarregar, podem ser compartilhados e, no Histórico e em Equipe, o botão de voltar do navegador fecha o item aberto.
- Se uma tela falhar ao carregar (por exemplo, logo depois de uma atualização do sistema), aparece "Algo deu errado." com o botão "Recarregar", em vez de uma tela em branco.
- Na Agenda, o link de um evento (como o de "Próximos eventos" no Painel) abre direto o dia e o detalhe do evento; visão, data e evento ficam no endereço e podem ser compartilhados.
- No Funil, o **Modo quadro** ou **Modo lista**, a busca e os filtros (prioridade, temperatura, responsável e unidade) ficam no endereço da página: dá para recarregar, voltar ou compartilhar o link e ver a mesma tela, e **Limpar filtros** zera tudo. A escolha do funil, a configuração dele e os funis arquivados agora ficam em menus que abrem como folha no celular, e o menu da etapa não sai mais da tela.
- Na Agenda, quando o endereço não diz a visão, o celular abre no dia e o computador na semana.
- Em **Criar funil**, o botão da tela vazia agora abre o formulário.
- No celular, os textos pequenos ficaram maiores (12 px no mínimo), a tela inteira acompanha a altura real do navegador e a data de uma mensagem agendada cabe em uma linha.
- Botões só com ícone agora têm nome para leitores de tela, e as dicas dos botões aparecem ao passar o mouse, ao focar com o teclado e ao manter o dedo pressionado.
- Interruptores de Equipe, Números conectados e Notificações passam a funcionar igual aos demais (teclado, foco e toque maiores).
- As mensagens de erro seguem um padrão único ("Não foi possível salvar."), e as telas vazias de Conversas, Funil, Contatos, Tarefas, Campanhas, Grupos, Formulários, Equipe e Histórico explicam o que fazer a seguir.
- O botão de voltar do navegador agora fecha a tarefa aberta em Tarefas, e as datas do filtro de período do Histórico não mudam mais de dia.
- Ao conectar um número, a "Configuração manual (avançado)" fica fechada quando há o Servidor do HNBCRM, e o endereço do servidor não aparece mais.
- Formatos que mudam na tela: o tempo relativo em Formulários passa a aparecer como "há 3 dias" e o valor do pipeline no Painel como "R$ 1,5 mi".
- Em Formulários, o item do menu continua destacado ao abrir um formulário, as submissões ou a análise.
- No painel do lead, a aba Conversa agora é o mesmo chat de Conversas: mesmas bolhas, respostas rápidas, emoji, anexos, nota interna, citação e encaminhamento. Quando o lead tem conversas em mais de um canal, um seletor no topo troca entre elas. Gravar nota de voz e agendar mensagem continuam só em Conversas. Quem não tem permissão para responder vê o aviso de permissão no lugar do campo, também no painel do lead.
- Os controles de ligar e desligar, as abas e as listas de seleção (em Configurações e nos ajustes de formulários) ficaram mais fáceis de tocar no celular e podem ser usados pelo teclado.
- O anel laranja de foco só aparece quando você navega pelo teclado. No celular, os menus de ações abrem como folha na parte de baixo da tela e as dicas abrem com pressão longa (ou com um toque, quando são só informativas).
- Novos nomes no menu: Caixa de Entrada agora é **Conversas**, Repasses agora é **Requer atenção**, Pipeline agora é **Funil**, Auditoria agora é **Histórico de alterações**, Central agora é **Relatórios** e Calendário agora é **Agenda**. As telas e os endereços continuam os mesmos; o que mudou foi o nome.
- Em **Requer atenção**, cada cartão diz "A IA pediu ajuda" e traz o motivo; os botões são **Assumir conversa**, **Devolver à IA** e **Ver conversa**. Quando não há nada pendente aparece "Tudo em dia".
- No Atendente IA, os modos agora se chamam **Sugerir respostas** (você revisa antes de enviar) e **Responder sozinha** (antes "Autopilot"). O texto pronto aguardando revisão é a **Resposta sugerida**, e o bloco de instruções é o **Jeito de atender**. O Copiloto é descrito como o assistente da sua equipe.
- Os canais de WhatsApp aparecem como **WhatsApp oficial (Meta)** e **WhatsApp por QR code**, com **Conectar número**; sem termos como "gateway", "instância" ou "Cloud API" nas telas comuns.
- Textos padronizados: só a primeira palavra em maiúscula ("Novo funil", "Adicionar nota"), "e-mail" com hífen, "Etiquetas" no lugar de "Tags", "Etapa" no lugar de "Estágio", "Descadastrados" no lugar de "Opt-out", papéis **Atendente**, **Gerente** e **Administrador**. Mensagens de sucesso ficaram curtas ("Lead criado") e as de erro dizem "Não foi possível salvar".
- Fuso horário em Configurações e na configuração inicial agora tem os nomes das cidades em português; os fusos já salvos continuam valendo. As origens (Site, Redes sociais, Telefone...) e os tipos de campo (Texto, Número, Lista de opções...) também aparecem em português.
- O ícone de clipe na Resposta sugerida com imagem passou a ser um ícone da interface, e o acento de "Tarefa atribuída" e "Lead atribuído" nas preferências de notificação foi corrigido.
- No Atendente IA, as listas de seleção (jeito de atender, funil, etapas, canal do simulador) ficaram mais fáceis de usar no celular.
- Se uma seção de Configurações falhar ao abrir, só ela mostra "Não foi possível abrir esta seção." com "Tentar de novo"; o resto da tela continua funcionando.
- No celular, a barra "Salvar alterações" do Atendente IA não fica mais escondida atrás do menu inferior. Os campos ficam bloqueados enquanto salva.
- Com mais de um atendente ativo, os painéis editam o primeiro ativo e avisam qual é.
- Abrir uma seção sem permissão agora mostra um aviso dizendo qual seção foi pedida e qual está sendo mostrada.
- Em Atendente IA › Visão geral há o atalho "Uso e limites de gasto", e a descrição de Modelo de IA e privacidade ficou em linguagem simples.
- Em **Conversas**, uma faixa no topo da lista avisa "3 conversas precisam de você · Ver" quando a IA pediu ajuda (leva a **Requer atenção**) e some quando não há nada pendente.
- Na conversa com pedido de ajuda pendente, os botões **Assumir conversa** e **Devolver à IA** ficam sempre à vista no topo, tanto em conversa direta quanto em grupo.
- Os filtros **Arquivadas** e **Etiqueta** da lista de Conversas ficam no endereço da página: dá para recarregar, compartilhar o link e voltar do navegador sem perder o filtro. Abrir uma conversa agora também entra no histórico (o "voltar" do navegador, inclusive no celular, fecha a conversa e volta à lista). Os filtros de canal, conta e Diretas/Grupos continuam guardados só neste aparelho.
- Os filtros da lista de Conversas (Ativas/Arquivadas, Todas/Diretas/Grupos, canal, conta e etiqueta) usam os mesmos seletores do resto do app, com área de toque maior no celular.
- Em **Contatos**, o contato aberto, a busca e a página ficam no endereço da tela: dá para recarregar, compartilhar o link e usar o botão de voltar do navegador para fechar o painel. As abas do contato (**Informações**, **Leads** e **Grupos**) também ficam no endereço. As informações do contato foram reunidas em quatro seções: Dados, Endereço e empresa, Origem, e Etiquetas e notas.
- No **painel do lead**, a aba aberta (Conversa, Detalhes, Tarefas, Campanhas ou Atividade) fica no endereço quando o lead é aberto pelo **Funil**: dá para recarregar ou compartilhar o link na mesma aba. A aba Detalhes foi organizada em blocos (contato, responsável e etapa, detalhes, campos personalizados, qualificação e documentos) e o bloco BANT agora se chama **Qualificação**. Salvar os detalhes do lead sem título ou com valor negativo mostra um aviso em vez de gravar.
- Na **Agenda**, o resumo de uma tarefa ganhou o botão **Abrir tarefa**, que leva direto para a tarefa em Tarefas.
- Corrigido: abrir um contato que foi excluído, ou que é de outra organização, agora mostra "Contato não encontrado" em vez de uma tela de carregamento sem fim.

### Aparência: escolha entre Escuro, Claro e Estilo WhatsApp

- Cada pessoa da equipe escolhe as cores do painel em **Aparência** (menu lateral, **Mais** no celular ou Configurações › Conta › Aparência). A escolha acompanha a conta em qualquer aparelho.
- **Estilo WhatsApp**: acento verde, conversas com fundo bege e bolhas verdes, como no aplicativo.
- **Claro** revisado para leitura confortável (contraste AA em textos, links e avisos).
- O **Escuro** continua o padrão e não mudou, exceto a bolha da Atendente IA, que fica num roxo sólido quase idêntico.
- Corrigido: a borda de imagens anexadas, tabelas e trechos de código nas mensagens ficava num cinza fora do padrão; agora usa a cor de borda do tema. Os hovers do botão de nota interna e dos links nas mensagens recebidas também acompanham o tema.
- Corrigido: as cores das métricas em Formulários não apareciam.
- O título da aba do navegador deixou de repetir "HNBCRM · HNBCRM" e, em Configurações, mostra o painel aberto.
- Corrigido: mensagem que falhou ou aviso de envio dentro das bolhas enviadas ficava ilegível no tema Claro; agora usa a cor do texto da bolha.
- Corrigido: o tema salvo no aparelho não passa mais para a conta de outra pessoa quando a sessão expira, e ele é esquecido ao sair.
- Corrigido: se salvar o tema falhar, a tela volta ao tema que estava salvo, em vez de ficar num tema que não foi gravado.
- A cor da barra do navegador no celular já nasce no tema escolhido, sem piscar.
- Trocar de tema pelas setas do teclado salva só a escolha final.

### Configuração inicial e Copiloto

- Organizações antigas, que já concluíram a configuração inicial, não ficam mais com "Conte sobre seu negócio" e "Teste seu atendente" pendentes para sempre na lista de primeiros passos.
- Corrigido um erro interno que impedia publicar a consulta de progresso da Configuração inicial.
- Organizações de startup/SaaS e de cursos passam a ter, na ativação em 1 toque, uma Atendente IA com jeito de atender próprio (antes usavam o modelo geral). Também chegam modelos prontos de funil, campos e perguntas frequentes por segmento, com os casos em que a Atendente IA passa a conversa para falar com a equipe.
- Salvar o Atendente IA, ligar os recursos da IA e criar ou provisionar um canal de WhatsApp agora exigem uma conta com e-mail (ler o QR em Configurações também passa a exigir, pois a tela usa o mesmo caminho do código de conexão). Contas de acesso antigo, sem e-mail, veem um aviso pedindo para entrar com e-mail e senha.
- Base do "Configurar conversando": o Copiloto passa a conhecer o seu negócio e o que ainda falta configurar, sem você precisar explicar tudo (a tela chega na configuração inicial nova).
- Base para conectar o número do WhatsApp pelo celular, sem QR, com um código de conexão digitado no aparelho. O limite é de 3 códigos por hora por número, o mesmo do Telegram (a tela chega em um próximo passo). A URL de recebimento de mensagens passa a ser montada pelo servidor.
- Os avisos de gasto da IA (e-mail e Telegram) agora abrem direto a tela de Uso da IA, e os de desconexão do Instagram/Messenger abrem a tela do Instagram.
- Nova configuração inicial em passos, em /app/configuracao-inicial: Seu negócio, Seu funil, Conectar WhatsApp e Atendente IA. Você conta o que vende, ajusta o funil sugerido para o seu segmento, conecta o número e cria o Atendente IA em Sugerir respostas (a IA escreve e sua equipe aprova), com horário de atendimento. Teste, extras e equipe completam o fluxo em 8 passos (abaixo).
- Na configuração inicial, "Escrever com IA" gera o nome, o jeito de atender e as palavras que chamam a equipe a partir do seu negócio, e "Configurar conversando" abre o Copiloto ao lado do passo (a conversa continua depois de recarregar a página).
- Mensagens de erro ao gerar o código de conexão do WhatsApp agora vêm em português claro, sem texto técnico do serviço.
- O nome do Atendente IA agora pode ser alterado ao salvar o Atendente (até 60 caracteres, em uma linha).
- Configuração guiada nova: do zero ao WhatsApp com Atendente IA em 8 passos. Depois de criar o atendente você conversa com ele num teste seguro (nada chega a um cliente de verdade), liga "Ouvir áudios" e "Ler imagens" com custo explicado, convida a equipe e vê no fim o que ficou configurado e o que falta. Dá para pular passos, e "Continuar depois" não reabre a configuração ao recarregar a página.
- O passo aberto da configuração inicial agora fica na URL (?passo=), então os links do Painel abrem direto no passo certo e o botão Voltar do navegador funciona entre os passos.
- "Primeiros passos" no Painel mostra o que falta da configuração (negócio, funil, WhatsApp, Atendente IA, teste, extras, equipe e a primeira conversa respondida pela IA), com um botão para cada item e o link "Continuar configuração". Ao concluir tudo, comemora uma vez e some sozinho.
- A configuração inicial antiga (com dados de exemplo) foi removida.
- Base da nova configuração inicial: perfil do negócio, funil que pode ser refeito sem apagar contatos e andamento que lembra onde você parou. Os "Primeiros passos" no Painel passam a refletir o que já está feito de verdade (WhatsApp conectado, Atendente IA ligado, equipe convidada...), sem os itens técnicos de webhook/API e campos personalizados.
- Peça ao Copiloto, no painel ou no Telegram, para ler e ajustar o Atendente IA: jeito de atender, o que a IA sabe, horário, quando chamar a equipe, follow-up, áudio e imagens. Toda mudança mostra "Antes → Depois" (com as linhas de antes e depois destacadas no cartão de confirmação) e só vale depois que você confirma; se a configuração mudar nesse meio-tempo, a confirmação é recusada. No modo automático do Telegram isso nunca acontece sozinho. Ligar a IA, aceitar termos e mexer em modelo, custo ou canais continua sendo feito por você nas Configurações.
- Base do "Escrever com IA": a IA redige um rascunho do jeito de atender, do que ela sabe e de quando chamar a equipe, a partir da descrição do seu negócio. Nada é salvo até você confirmar; se a IA falhar, você recebe o modelo do seu segmento. A tela chega na configuração inicial nova.
- Base dos passos "Seu funil" (editor de etapas com "Restaurar sugestão"), "Conectar WhatsApp", "Atendente IA" (horário com atalhos "Sempre" e "Comercial") e "Teste" (conversa de teste com o Atendente IA e perguntas prontas por segmento) da nova configuração inicial. Nada visível ainda.
- Conecte o número do WhatsApp pelo celular com um código de conexão: você informa o número, digita o código no WhatsApp (Aparelhos conectados › Conectar um aparelho › Conectar com número de telefone) e não precisa de outro aparelho para ler o QR code. No computador, o QR code continua sendo o padrão e se renova sozinho. O código vale por cerca de 2 minutos e você pode gerar outro depois de 2 minutos e meio.
- Número desconectado agora mostra "Mostrar QR code" em destaque no próprio cartão. "Conectar número" passa a ser um único fluxo (WhatsApp oficial (Meta) ou WhatsApp por QR code), com aviso de risco de banimento e aceite obrigatório; os campos de configuração manual ficam recolhidos em "Configuração manual (avançado)".
- Instagram e Messenger ganham um painel próprio em Configurações, separado de "Números conectados".
- Pendência de publicação: confirmar que `CONVEX_SITE_URL` resolve em PROD (variável de sistema do Convex) antes de publicar. A tela deixa de enviar o endereço de recebimento de mensagens (`webhookUrl`) e o servidor passa a montá-lo com `CONVEX_SITE_URL`.

## [0.78.1] - 2026-11-03

### Copiloto — datas e contexto nas leituras; áudio entende o vocabulário do CRM

- As ferramentas de leitura do Copiloto (painel e Telegram) passam a devolver **data de criação, última atividade, fechamento, origem, responsável, etapa, funil, temperatura, prioridade, tags e telefone** de cada lead, e datas de criação/prazo/conclusão das tarefas, sempre no fuso da organização e com rótulo relativo ("há 3 dias"). Perguntas como "quantos leads chegaram hoje e qual o valor?" têm resposta direta: `listLeads` aceita período de criação ("hoje", "ontem", "esta semana", "este mês" ou datas) e devolve contagem e soma.
- Áudios enviados ao bot do Telegram são transcritos com o vocabulário do CRM (leads, funil, repasse, Copiloto, Pix, nome da organização), reduzindo confusões como "leads" → "líderes". Áudios de clientes não mudam.

## [0.78.0] - 2026-11-03

### Copiloto no Telegram — reconecte o WhatsApp pelo celular, sem abrir o computador

- Quando o número do WhatsApp (bridge) cai, o cartão "🔴 WhatsApp (…1234) caiu" ganha o botão **🔄 Reconectar**. O bot pede um **código de pareamento** ao gateway e mostra o passo a passo: no celular do número, WhatsApp → Aparelhos conectados → Conectar aparelho → **Conectar com número de telefone** → digite o código (há um botão para copiá-lo). O bot acompanha e o cartão vira "✅ Conectado · hh:mm" sozinho. Quem tiver outro aparelho pode escolher **Prefiro ler um QR**: o QR chega como foto protegida e se renova até conectar.
- Limites e segurança: só administradores com conta com e-mail; só quando a sessão caiu ou foi encerrada (banimento temporário e gateway desatualizado só informam); 3 tentativas por hora por número; o QR nunca é guardado e é apagado ao conectar ou expirar; Instagram e Messenger continuam com o link para refazer o login no navegador.

## [0.77.3] - 2026-11-03

### Copiloto no Telegram — `/modo` no menu do bot e documentação consolidada

- `/modo` passa a aparecer no menu de comandos do bot (já funcionava digitando).
- Documentação de arquitetura do Telegram consolidada depois dos dois hotfixes do dia: estado atual único, histórico por fase, pendências conhecidas; regras de código reduzidas e atualizadas.

## [0.77.2] - 2026-11-03

### Copiloto no Telegram — menos ruído no relay, cartões legíveis, e-mail só oculto no modo discreto

- **Relay da IA sem inundar o chat.** Depois que você instrui a IA pelo Telegram, o bot mostra **só a resposta que saiu daquela instrução** (com Regenerar · Assumir eu · Ver tudo) e avisa em uma linha que o Atendente voltou a conduzir a conversa e que um novo repasse chegará ali se precisar de você. As demais respostas da IA naquela conversa não são mais repetidas no Telegram. As mensagens do cliente continuam chegando quando um humano está no comando.
- **Instruir a IA em linguagem natural no modo Automático executa direto**, mesmo com o Atendente em autopilot: a resposta da IA passa pelos segundos de veto do seu cartão. No modo Sugestão continua pedindo confirmação. O Copiloto não promete mais confirmar por frase ("pode ir"); a confirmação é pelo botão.
- **Cartão de repasse formatado**: blocos separados (quem · canal · funil, Motivo, Resumo, Ações sugeridas, última mensagem), rótulos em negrito, uma ação sugerida por linha.
- **E-mail só é ocultado no modo discreto.** Fora dele, chaves Pix e e-mails aparecem como na conversa (antes viravam "[e-mail]").

## [0.77.1] - 2026-11-03

### Copiloto no Telegram — no modo automático, repasses sempre esperam você

- **Correção de comportamento:** com a assistente em modo Automático, um repasse do Atendente (ou um follow-up que a IA não conseguiu) era resolvido por ela sozinha — no primeiro teste em produção ela aceitou o repasse e criou uma tarefa antes de o responsável dizer qualquer coisa. Agora **repasses e follow-ups travados sempre chegam como cartão para você decidir**, em qualquer modo, com a linha "💡 Sugiro" e o botão **Aplicar sugestão**. O Automático passa a agir sozinho apenas nas conversas que você colocou em foco (ao tocar num cartão ou com `/foco`), onde você já está conduzindo.
- Tarefa criada pela assistente ou pelo Copiloto com uma conversa em foco passa a ficar **vinculada ao lead** dessa conversa.
- Textos do `/modo`, do tour de boas-vindas e do card em Configurações atualizados para descrever esse comportamento.

## [0.77.0] - 2026-11-03

### Copiloto no Telegram — fotos, áudios e arquivos nos dois sentidos, com limites

- **Do cliente para o Telegram:** nos cartões de mensagem e nos relays, a foto do cliente chega como foto (até 5 MB), o áudio como transcrição mais a nota de voz (até 20 MB) e o documento como arquivo (até 20 MB); acima disso, ou em vídeo, uma linha com link para abrir no CRM.
- **Do Telegram para o cliente:** ao responder pelo bot você pode mandar foto, nota de voz ou arquivo (PDF, Office, CSV, TXT, ZIP; até 20 MB) com legenda; o anexo entra no rascunho e sai pelo mesmo caminho das mensagens do CRM (respeita a janela e os limites do canal). Vídeo continua fora ("mande pelo CRM ou pelo WhatsApp").
- **Limites para não levar bloqueio nem inundar o servidor:** por pessoa 30 arquivos por hora e 150 MB por dia, por organização 500 arquivos por dia; o bot avisa quando bate ("libera às 15:00") e nada é descartado em silêncio. Envios do bot respeitam 1 mensagem por segundo por chat e um teto global por deployment, reagendando em vez de estourar.

## [0.76.0] - 2026-11-03

### Copiloto no Telegram — fale com a IA por texto e voz, com a conversa em foco; modos Sugestão e Automático; envio com veto

- **Copiloto no bolso.** Qualquer texto ou áudio que você mande ao bot (sem comando e sem prompt aberto) vai para o Copiloto, o mesmo do painel, agora com a conversa em foco: quando você toca num cartão (repasse, mensagem, tarefa) ou usa `/foco`, o Copiloto recebe lead, etapa, motivo do repasse, notas da equipe e as últimas 20 mensagens, e pode **instruir o Atendente**, **regenerar** a resposta, **aceitar o repasse**, **concluir ou adiar tarefa** e **responder ao cliente** (sempre com confirmação). Áudio é transcrito ("🎙 Entendi: …") e foto passa pela visão. A resposta chega em streaming (rascunho nativo do Telegram) e ações pendentes viram cartões **Confirmar · Cancelar**. `/novo` começa uma thread nova e limpa o foco.
- **Modelo configurável.** Novo produto de IA "Copiloto no Telegram" em Configurações → IA → Produtos de IA (padrão DeepSeek Flash mais recente via OpenRouter; herda a rota da organização quando não há OpenRouter). Custo registrado por execução como os outros produtos.
- **Dois modos da assistente, por pessoa (`/modo` ou no card).** *Sugestão* (padrão): em cada repasse ela propõe uma ação ("💡 Sugiro: …") com **Aplicar sugestão**, e nada vai ao cliente sem o seu toque. *Automático*: em repasses, mensagens das conversas em foco e follow-ups travados ela decide e executa com o que você permitiu (instruir a IA, criar tarefa, mover etapa, aceitar repasse; responder ao cliente só se você liberar) e manda um registro com **Desfazer** (10 minutos; reabre o repasse, apaga a tarefa, volta a etapa) e **Ajustar**. Tetos: 20 ações por hora e volta sozinha para Sugestão após 3 desfazeres numa hora. O admin pode proibir o automático na organização.
- **Envio com veto.** No automático, toda mensagem para o cliente nascida no Telegram (resposta sua, resposta da IA a uma instrução, rascunho regenerado) fica N segundos na tela (5–120, padrão 15) com **Regenerar · Cancelar envio** antes de sair; depois o cartão confirma "✓ Enviado · hh:mm". Em Sugestão nada sai sem **Enviar**.
- **Onboarding guiado.** Ao conectar, 4 cartões curtos explicam o que chega, os dois modos (escolha na hora), como falar com o bot e um teste com o seu `/hoje`. `/tour` reabre; a primeira vez de cada tipo de cartão traz uma dica.

## [0.75.0] - 2026-11-03

### Copiloto no Telegram — comandos, teclado fixo e relatórios de manhã e de fim do dia

- **Relatório de manhã (08:00) e de fim do dia (18:00), na hora local da organização**, para quem conectou o Telegram e deixou "Relatórios diários" ligado no card. De manhã: repasses pendentes, follow-ups da IA do dia, suas tarefas de hoje e atrasadas, leads novos desde ontem 18h, conversas não lidas e estado dos canais, com botões **Ver repasses · Ver tarefas · Abrir CRM**. No fim do dia: leads criados, ganhos (R$) e perdidos, tarefas concluídas e pendentes, repasses sem dono e custo de IA do dia e do mês. Horários ajustáveis no card; sem relatório aos fins de semana por padrão (toggle). Admin e gerente veem a organização; agente vê o que é seu. `/hoje` manda o relatório da manhã a qualquer hora.
- **Comandos**: `/repasses` (cada repasse com Aceitar · Instruir), `/tarefas` (Concluir · Adiar 1h), `/leads`, `/foco` (escolher a conversa em foco entre as suas), `/novo` (limpar o foco), `/pausar` (1 hora · até amanhã 8h · retomar), `/org` (trocar a organização ativa quando você está em mais de uma), `/teclado` e `/ajuda`. Listas mostram 10 por vez com "Mais 10 →" e respeitam o modo discreto.
- **Teclado fixo** com 📋 Hoje · 🔁 Repasses · ✅ Tarefas · ⏸ Pausar, ligado ao conectar e ocultável com `/teclado`.
- Tudo é autorizado no servidor como no painel: cada lista mostra só o que a pessoa pode ver na organização ativa; nenhuma consulta varre tabelas inteiras (listas e relatórios leem por índice com teto, e mostram "50+" quando passa).

## [0.74.0] - 2026-11-03

### Copiloto no Telegram — repasses, tarefas e mensagens com botões para agir na hora

- **Notificações chegam no Telegram com ações.** Quem conectou o Telegram (0.73) passa a receber ali tudo o que chega no sino: repasse da IA com **Aceitar · Instruir a IA · Regenerar**, rascunho da IA com **Enviar · Regenerar · Descartar**, tarefa com **Concluir · Adiar 1h · Amanhã 9h**, transferências, alertas de canal, campanhas, grupos e gasto de IA, cada cartão com **Abrir no CRM** e, quando a conversa é WhatsApp ou Instagram, **Abrir no WhatsApp / Instagram** direto na conversa do cliente. As mesmas preferências do sino valem para o Telegram.
- **Texto íntegro, resumo primeiro.** O cartão abre com o resumo (lead, canal, telefone, funil › etapa, valor, motivo) e traz a última mensagem do cliente inteira numa citação que expande ao toque; **Ver tudo** troca o cartão pelas últimas 10 mensagens e **Resumir** volta. Admins que preferirem menos dados no Telegram ligam o **Modo discreto** no card (200 caracteres, sem telefone, sem nome completo, sem botão de WhatsApp) e podem **Proteger conteúdo** (sem encaminhar/copiar).
- **Instruir a IA e Regenerar pelo Telegram.** "Instruir a IA" pede o texto (até 2.000 caracteres), devolve a conversa à IA com a instrução (vai para as notas da equipe, como no painel) e o cartão vira registro ("Devolvido à IA por você · 14:33"). "Regenerar" pede o motivo e o novo rascunho volta como cartão. "Responder" mostra uma prévia e só envia ao tocar em **Enviar**.
- **Relay: a resposta do cliente chega para quem está atendendo.** Nova notificação "Novas mensagens nas conversas que eu atendo" (sino + Telegram): quando um humano está no comando da conversa (IA pausada ou sem atendente), as mensagens do cliente chegam agrupadas (janela de 20 s) com **Responder · Instruir a IA · Abrir no WhatsApp**. E quando a IA responde numa conversa que você acabou de tocar no Telegram, o bot mostra "IA → Maria: …" com **Regenerar · Assumir eu**.
- **Segurança:** cada toque é reautorizado no servidor (membro vivo, permissão `inbox:reply`/tarefas, entidade da org certa); ids forjados não encontram nada; cartões de outros membros viram "Já aceito por Ana" quando alguém aceita primeiro. Nada passa por fora das portas existentes (aceite, devolução à IA, envio, tarefas).

## [0.73.0] - 2026-11-03

### Copiloto no Telegram — fundação: conecte seu Telegram à sua conta

- **Novo módulo "Telegram para a equipe"** (desligado por padrão; um administrador liga em Configurações → Notificações → card Telegram). Com ele ligado, cada pessoa da equipe conecta o próprio Telegram ao HNBCRM em um toque: botão **Conectar Telegram** gera um link de uso único (vale 10 minutos) e um QR code para quem está no computador; o card muda sozinho para "Conectado" assim que o bot confirma. **Desconectar** no card ou `/sair` no bot desfazem o vínculo e o bot apaga as mensagens que mandou nas últimas 48 h.
- Bot único da plataforma: `@hnbcrm_bot` em produção e `@hnbcrm_dev_bot` em desenvolvimento. Nesta versão ele só vincula, responde `/ajuda` e `/sair`; repasses com botões, mensagens das conversas, comandos, relatórios diários e o Copiloto por texto e voz chegam nas próximas versões (0.74 a 0.77).
- Segurança e LGPD: o vínculo exige conta com e-mail; o código nunca é guardado em claro; um Telegram só pode pertencer a uma conta; quem é removido da organização perde o acesso no próximo toque (e numa varredura diária); o bot só fala em chat privado. As preferências "receber mensagens das conversas que eu atendo" e "receber fotos e áudios dos clientes" já aparecem no card (passam a valer na 0.74).
- Operação: webhook `POST /webhooks/telegram/platform` com segredo por cabeçalho; funções de ops `opsTelegram:internalTelegramSetWebhook` / `internalTelegramSetCommands` / `internalTelegramWebhookInfo` (dry run por padrão; a URL do webhook é sempre a do deployment que roda, então o bot de produção nunca aponta para o DEV). Envs `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`. Ver `docs/architecture/telegram.md`.

## [0.72.1] - 2026-11-03

### Operação: publicação em produção e limpeza do gateway

- `npm run deploy:prod` passa a aceitar o arquivo da chave como ele está (a chave crua ou no formato `CONVEX_DEPLOY_KEY=…`), falha com mensagem clara se o arquivo não existir e **recusa qualquer chave que não comece com `prod:`** — antes, com o arquivo no formato cru, o script lia uma chave vazia e seguia sem avisar.
- Gateway WhatsApp gerenciado: removidos 9 instances órfãos (números antigos, deslogados, de pareamentos substituídos); ficaram só os 3 referenciados por canais em produção. Backup do banco do gateway feito antes.

## [0.72.0] - 2026-11-03

### O celular volta a tocar com o WhatsApp conectado ao HNBCRM

- **Notificações no celular (canal WhatsApp via bridge):** ao parear um número, o gateway se anunciava como "online" a cada reconexão e o WhatsApp, por regra própria, silenciava as notificações no telefone do titular. Agora o HNBCRM fica **invisível como aparelho conectado** e o celular continua tocando normalmente. Vale para todos os canais bridge, **ligado por padrão**; quem preferir o comportamento antigo (número "online" enquanto o CRM está conectado) desliga em Configurações → Canais → "Notificações no celular". A escolha é aplicada ao parear, ao testar a conexão, ao mudar o toggle e reforçada a cada 15 minutos.
- Abrir uma conversa no inbox continua marcando as mensagens como lidas no WhatsApp (o cliente vê o visto e a notificação daquele chat sai do celular). O Atendente IA não marca nada como lido.

### Áudios enviados pela equipe também são transcritos

- Notas de voz enviadas pela equipe — pelo HNBCRM ou pelo próprio WhatsApp do celular — passam a ser **transcritas automaticamente**, como já acontecia com os áudios dos contatos. A transcrição aparece no balão e entra no histórico que o Atendente IA lê, então a IA acompanha o que a equipe combinou por áudio sem ninguém clicar em "Transcrever".
- Mesmo toggle de sempre ("Transcrever áudios automaticamente" no canal, ou atendente ativo). Áudios recuperados pela importação do histórico do aparelho não são transcritos. Encaminhar um áudio já transcrito leva a transcrição junto.
- Correção: áudio gravado direto no inbox não mostrava o bloco de transcrição no balão.

## [0.71.1] - 2026-11-02

### Modelo "DeepSeek Flash (mais recente)" disponível para o atendente

- Novo modelo na lista de Configurações → IA: **`deepseek-flash-latest`**, o apelido do OpenRouter que aponta sempre para a versão mais nova do DeepSeek Flash (hoje a V4.1 Flash de 17/10). Só existe pela rota OpenRouter; o preço na tabela de custos é a mediana dos endpoints do modelo-alvo na data da coleta (02/11/2026)
- Motivo: numa conta de cliente o `deepseek-v4-flash` começou a entregar mensagens com letras faltando e o nome do titular do Pix trocado; a versão mais nova do Flash é a opção de teste antes de subir para o Pro

## [0.71.0] - 2026-10-22

### Instagram Direct e Facebook Messenger chegam ao HNBCRM pela API oficial da Meta

Um módulo opcional por organização (desligado por padrão; quem não liga não vê nada e nada muda no WhatsApp) conecta uma Página do Facebook e a conta do Instagram vinculada num único login oficial, e traz as duas caixas para o inbox: receber e responder (texto e mídia), origem visível por canal e conta, atendente IA dentro das regras da Meta, saúde da credencial com reconexão, API REST/MCP e páginas legais. Até a aprovação do app pela Meta (App Review, próxima entrega), os canais funcionam só para contas com papel no app da Meta. Entregue em seis fases, cada uma revisada antes do merge:

### F5 — API, integrações e privacidade

#### Os canais da Meta na API REST, no MCP e nas páginas legais

- **Desautorização e exclusão de dados pela Meta:** se alguém remover o HNBCRM nas Integrações comerciais do Facebook, a Meta nos avisa e as credenciais daquela pessoa são removidas na hora (canais ficam "Desconectado", com alerta aos administradores). O pedido de exclusão de dados recebe um código de confirmação e uma página de acompanhamento. Conversas, contatos e leads ficam com a organização, que é a controladora dos dados; a exclusão de mensagens é pedida a ela ou a privacidade@hnbcrm.com
- **API REST:** `GET /api/v1/conversations/channels` lista também as contas de Instagram e Messenger (com `channel`, `transport`, `accountLabel`, `handle` e `canStart: false`); `GET /api/v1/conversations` filtra por `channelConfigId`; `POST /conversations/receive` aceita `instagram` e `messenger` (só com `contactId`); `/start`, `/send-template` e `/inbound/lead` recusam esses canais com erro claro (a pessoa precisa escrever primeiro). Eventos `message.received`/`message.sent` trazem `channel` `instagram` ou `messenger`; `channel.session_lost` traz `provider` `instagram` ou `messenger`
- **OpenAPI, llms.txt e MCP (0.3.1)** documentam os canais, a janela de atendimento e as regras; referências da skill `hnbcrm` atualizadas. `POST /api/v1/conversations/send-template` passa a responder 400/401/429 com mensagem clara (antes alguns erros saíam como 500), também no WhatsApp; `GET /api/v1/conversations` passa a honrar `?channel=` (antes era ignorado), servido por índice
- **Privacidade e Termos:** seções próprias para Instagram e Facebook Messenger (dados tratados, base legal, como pedir exclusão, Políticas da Plataforma Meta); `https://hnbcrm.com/privacidade#instagram-messenger` serve de instruções de exclusão no app da Meta. Página de desenvolvedores com o card "Instagram e Messenger na API REST"
- Interno: `convex/lib/metaSignedRequest.ts`, `metaConnections.metaUserId` (aditivo, com backfill `opsMeta:internalMetaBackfillUserId`), tabela `metaDeletionRequests`, `startConversation.internalListChannelsForRest`

### F4 — saúde da conexão e reconexão

#### A conexão com a Meta é vigiada todo dia, e reconectar é um clique

- **Verificação diária da credencial** de cada Página conectada (`debug_token` da Meta): credencial inválida ou sem a permissão de mensagens marca o canal como **"Precisa reconectar"**, avisa os administradores no sino e por e-mail (mesma preferência "Canal desconectado" do WhatsApp) e dispara o webhook `channel.session_lost` com `provider` `instagram` ou `messenger`. Um alerta por ocorrência, sem repetir todo dia. As mensagens continuam entrando enquanto a Meta entregar; só o envio para
- **Acesso expirando**: quando o prazo de acesso aos dados (~90 dias) estiver a menos de 14 dias, o card avisa "Acesso expira em N dias, reconecte para manter"
- **Reconectar**, **Concluir conexão** (refaz a inscrição dos webhooks quando ficou pela metade) e **Testar conexão** no card do canal, com o resultado e "verificado há X" visíveis. Reconectar exige a mesma Página e devolve o canal a "Conectado"
- **Foto da conta** (da Página ou do perfil do Instagram, nunca do cliente) no card, no selo da conversa e no cabeçalho, com o ícone do canal sobreposto. **Saúde do canal (7 dias)** também para Instagram e Messenger, por conta
- Operação: `opsMeta:internalMetaConnectionsReport`, `internalMetaHealthNow`, `internalMetaPurge` (simulação por padrão, ids mascarados, nunca o token)
- Interno: `convex/lib/metaHealth.ts`, `internalApplyHealthObservation` (porta única da observação), `emitChannelDegraded` ao lado de `emitChannelSessionLost`, cron `meta messaging health` 09:30 UTC, purga de `metaSentMids`/states expirados, `keepStatus` em `internalRecordHealthCheck`

### F3 — atendente de IA

#### O atendente IA responde no Instagram e no Messenger, dentro das regras da Meta

- **Mesmo atendente, mesmas configurações:** com o módulo ligado e o canal conectado, o atendente IA da organização passa a responder também pelo Instagram Direct e pelo Messenger, com a mesma persona, funil, horário, repasses e guardrails do WhatsApp. O texto sai **sem formatação de WhatsApp** (nada de `*negrito*` ou `_itálico_`): a Meta mostra tudo como texto puro
- **Só dentro da janela da Meta, com 15 minutos de margem:** a IA responde até 24 horas após a última mensagem do cliente (até 7 dias quando a conversa veio de anúncio) e para 15 minutos antes de a janela fechar. Fora disso ela não responde (o motivo "janela de 24h fechada" aparece no estado da IA), e um follow-up que cairia fora da janela vira rascunho para a equipe, como já acontecia com a Cloud API
- **Outro app no controle:** quando a Caixa de entrada do Meta Business Suite (ou outro app) controla a conversa, a IA não responde e o motivo aparece como "outro app controla a conversa"
- **Follow-ups:** valem nos dois canais, com teto de 50 por dia; fora da janela viram rascunho. "pare", "parar", "stop" ou "sair" desligam o follow-up automático daquela pessoa naquele canal (o atendente continua respondendo ao que ela escrever); a decisão fica registrada na identidade do contato, não no telefone
- **Simulador** com seletor de canal (WhatsApp oficial, gateway, Instagram, Messenger) e duas conversas de referência novas para Instagram e Messenger; aviso sobre a divulgação "sob demanda" nesses canais
- Interno: `convex/lib/chatText.ts` (`toPlainChatText`), janela da IA por transporte (`aiWindowClosed`), condição 13 de elegibilidade (standby), opt-out por identidade no `fire`, `followUpSettings` com cap próprio, goldens por tag de canal; guard de fiação da saída estendido

### F2 — fotos, áudios, stories, reações

#### Mídia e tipos ricos nos dois canais

- **Fotos, vídeos, áudios e arquivos recebidos** pelo Instagram e pelo Messenger entram na conversa como anexos (baixados na hora, porque os links da Meta expiram). Áudio é transcrito e imagem é descrita pelo atendente IA como no WhatsApp. Se o link já tiver expirado ou o arquivo passar do limite, a mensagem aparece mesmo assim, com "Mídia indisponível" e o motivo
- **Story, post e reel:** menção em story (com a imagem, enquanto a Meta a entrega), resposta ao seu story ("Respondeu ao seu story" acima do texto), post ou reel compartilhado (card com título e "Abrir no Instagram"), "curtiu" e sticker aparecem como cards próprios
- **Mensagem apagada pelo cliente** some do inbox (texto, descrição, transcrição e arquivo são removidos, como a Meta exige; fica só o registro de auditoria sem o conteúdo). **Mensagem editada** mostra o selo "editada" e o histórico
- **Reações:** as do cliente aparecem nas bolhas; no Instagram você pode reagir com ❤️ (o único que a Meta aceita); no Messenger a reação fica só no HNBCRM, com aviso
- **Enviar anexos** pelo inbox nos dois canais, com validação antes do upload (Instagram: PNG/JPEG até 8 MB, áudio, vídeo e PDF até 25 MB; Messenger: até 25 MB). O texto sai antes das mídias (o Instagram não tem legenda)
- **"Lida" e "digitando"** enviados para o cliente ao abrir a conversa e ao digitar, como no WhatsApp via gateway
- Interno: `convex/lib/metaInbound.ts` (download-primeiro com teto de 25 MB), `isSticker` cobre curtidas/stickers, `conversationRuntime.metaTypingAt` (aditivo), `MetaSpecialCard`, matriz de capacidades com `mediaSend`/reações/typing ligados para Instagram e Messenger

### F1 — responder pelo inbox

#### Responder no Instagram e no Messenger, e saber de onde cada conversa veio

- **Responder pelo inbox chega no Instagram Direct e no Messenger** da pessoa, dentro da janela da Meta: 24 horas após a última mensagem dela (até 7 dias quando a conversa começou por um anúncio). Com a janela fechada o composer fica bloqueado e explica: "aguarde o cliente escrever de novo" (não há templates nesses canais). Textos longos são divididos automaticamente (1.000 bytes no Instagram, 1.900 caracteres no Messenger, abaixo do teto de 2.000 da Meta); o composer mostra o contador e em quantas partes vai sair
- **Entregue e lida:** no Messenger os dois ticks; no Instagram só "lida" (a Meta não informa entrega)
- **Respostas dadas fora do CRM aparecem na conversa** (pela Caixa de entrada do Meta Business Suite ou pelo app do Instagram), marcadas "pelo Business Suite" / "pelo app", sem acordar o atendente IA. O que o próprio HNBCRM enviou nunca aparece duplicado
- **Quando outro app controla a conversa** (ex.: Business Suite como app padrão da Página), o inbox avisa e orienta a definir o HNBCRM como app padrão em Configurações da Página > Mensagens avançadas
- **Origem visível:** o selo da conversa mostra o canal e a conta (@ do Instagram, nome da Página ou número do WhatsApp) quando a organização tem mais de uma conta ou mais de um canal; o cabeçalho diz "via Instagram / Messenger / WhatsApp". Chips **Canal** e **Conta** na lista filtram por eles, valendo também para quem tem dois ou mais números de WhatsApp
- **Credencial que morre** (senha trocada, app revogado, papel perdido): o envio falha com aviso claro e a conexão fica marcada para reconectar; o alerta e o botão Reconectar estão na F4, acima
- Interno: envio pela porta única (`scheduleOutboundDispatch` → `lib/metaDispatch.ts` → `metaMessaging.internalDispatchMessage`), janela verificada no servidor na porta e no dispatcher, eco por `app_id` (Messenger) e em camadas (Instagram), `conversations.windowOpenedByAdAt` (aditivo), `channelConfigs.getInboxChannelAccounts`, filtro `channelConfigId` por índice, matriz `src/lib/channelCapabilities.ts` no lugar de `channelIsWhatsapp`

### F0 — fundação

#### Novos canais pela API oficial da Meta: mensagens do Instagram e do Messenger entrando na Caixa de Entrada

- **Módulo opcional "Mais canais: Instagram e Facebook Messenger"** em Configurações > Canais, desligado por padrão. Quem não liga não vê nada e nada muda no WhatsApp. Desligar com canais conectados desativa os canais (as mensagens recebidas nesse período não entram no HNBCRM; a tela avisa antes) e religar reativa só o que foi desativado pelo módulo
- **Conectar pela conta da Meta, sem senha nem intermediário:** a opção "Instagram / Facebook Messenger (oficial)" abre o login do Facebook para empresas; o administrador escolhe a Página e a conta do Instagram vinculada, e o HNBCRM recebe uma credencial de Página que serve aos dois canais e não expira. Com mais de uma Página, uma tela deixa escolher "Messenger da Página X" e "Instagram @y" separadamente. A mesma Página ou conta do Instagram não pode ser conectada em duas organizações ("Esta conta já está conectada a outra organização")
- **Mensagens de texto do Instagram e do Messenger chegam na Caixa de Entrada** como conversas próprias (uma pessoa que escreve pelo Instagram e pelo Messenger vira dois contatos; o vínculo manual fica para uma próxima versão). O contato recebe nome e `@usuário` do perfil; o identificador da Meta nunca é tratado como telefone. Mídia, menções em story, posts e "curtir" entram pelo tratamento da F2, acima
- **Origem da conversa visível:** o selo de canal na lista e no encaminhar mostra o ícone do WhatsApp, do Instagram ou do Messenger. As visões salvas aceitam filtrar por Instagram e Messenger
- **Card de cada canal conectado:** nome da Página / `@` do Instagram, estado da conexão, quem conectou, aviso de que neste momento só funcionam contas em que o HNBCRM tem papel de teste (acesso padrão da Meta, sem revisão de app), botões Desconectar e Excluir. Excluir um canal com conversas pede uma confirmação forte (as conversas ficam visíveis, mas só voltam a responder quando a conta for conectada de novo, que religa o histórico); Desconectar é a opção para pausar
- Campanhas, grupos, templates e "Nova conversa" continuam só para WhatsApp; Instagram e Messenger não permitem iniciar conversa (a pessoa escreve primeiro)
- Interno: transporte por canal (`configTransport`) decidido pelo canal antes do provedor, porta única de envio (`scheduleOutboundDispatch`, com teste de build) e resolução de canal estrita, sem mudança de comportamento no WhatsApp; webhook `GET/POST /webhooks/meta-messaging` com assinatura verificada antes de qualquer leitura; novas tabelas `metaConnections`, `contactChannelIdentities`, `metaSentMids`, `oauthStates`, `metaOAuthPending` (schema 100% aditivo); envs de plataforma `META_MESSAGING_APP_ID`, `META_MESSAGING_APP_SECRET`, `META_MESSAGING_LOGIN_CONFIG_ID`, `META_MESSAGING_WEBHOOK_VERIFY_TOKEN`
## [0.70.2] - 2026-10-22

### Documentação e ferramental para agentes de código

- **Documentação técnica reorganizada por área:** o histórico de decisões, incidentes e pegadinhas medidas (v0.45 → v0.70) saiu do `CLAUDE.md` da raiz e vive em `docs/architecture/` (20 áreas, com índice "leia quando mexer em…"). Nada foi resumido: um guard no CI (`scripts/claude/check-no-loss.mjs` + `convex/claudeMdNoLoss.test.ts`) confere que todos os 2.137 identificadores do texto antigo continuam na documentação
- **Claude Code mais leve:** o contexto carregado em toda sessão caiu de ~103 mil para ~36 mil tokens. Regras por caminho em `.claude/rules/` (Convex oficial, invariantes do backend, bridge WhatsApp, pipeline de IA, frontend, testes), agentes `frontend-specialist`, `convex-backend` e `reviewer`, skills `convex-ops` (runbook dev × prod e catálogo de operações) e `release`, e `.claude/settings.json` versionado com hooks (validador de função Convex, codegen do schema, aviso de branch/deployment ao abrir a sessão)
- Removidos o submódulo `.claude/convex-agent-plugins` (formato Cursor) e as regras não versionadas em `.cursor/`; os scripts dos hooks vivem em `scripts/claude/`. `README.md` e `CONTRIBUTING.md` apontam para a nova estrutura
- `docs/PROJECT-STATUS.md` removido: era um retrato da v0.33 (fev/2026) com fatos já desatualizados e uma lista de versões que duplicava este CHANGELOG; a tabela de desvios do PRD original foi preservada em `docs/architecture/backend-core.md`
- Limpeza de `docs/`: 16 planos, prompts e mapas gerados já superados saíram do repositório (ficam no histórico do git); `docs/archive/` inteiro (planos já entregues, relatório de incidente resolvido, mapas gerados) removido após triagem — tudo segue no histórico do git até `ea71ddd`; as citações em código e no guia do bridge dizem isso
- Repositório público sem material interno: planos, logs de status, runbooks de operação e `docs/perf/` deixaram de ser versionados (`docs/*` ignorado, exceto `docs/architecture/` e `docs/AI-WHATSAPP-LIMITS.md`); nomes de clientes e de pessoas em testes, comentários e `docs/architecture/` foram substituídos por fictícios; org e conta de demo saíram para `CLAUDE.local.md` (ignorado)
- Avaliação do upgrade do Convex (1.31 → 1.47), do `npx convex ai-files` e do plugin oficial feita numa worktree, sem aplicar — registro em `temp/plano-claude-code-config/03-AVALIACAO-CONVEX.md`

## [0.70.1] - 2026-10-10

### Campanha: checagem de número não confunde LID com telefone

- **O worker de campanha passou a usar a mesma checagem de número em duas etapas da "Nova conversa"** (`lib/bridgeNumberCheck.ts`, núcleo único). O gateway de hoje responde ao `/user/check` com um JID `@lid` para qualquer grafia, e o worker tomava os dígitos do LID como "telefone canônico" do destinatário — em campanha de lista manual ou CSV isso criaria um contato "+161495166009388" e o envio falharia. Agora só JID de telefone vale; sem ele, `GET /user/lid/{número}` diz qual grafia (com ou sem o 9º dígito) está registrada, e a checagem respeita um limite de 8 s. Nada muda para quem já era contato: o envio sempre usou o número gravado no contato

## [0.70.0] - 2026-10-07

### Guardrail de saída da IA, mensagens do WhatsApp que o inbox não exibia e agenda nas publicações

- **Nenhum texto técnico do modelo sai para o cliente ou para um grupo.** Em 07/10 uma publicação programada mandou para dois grupos a "chamada de ferramenta" crua do modelo (`<｜DSML｜invoke name="consultarAgenda">`) em vez do texto: a persona do atendente manda consultar a agenda, mas a geração de publicação não tem ferramentas. Agora toda saída de IA que vira mensagem (atendente 1 a 1, follow-up, agente de grupo, publicação programada, prévia e simulador) passa por um detector genérico de marcação vazada (tags de ferramenta de qualquer família de modelo, tokens especiais, JSON de função, resto de raciocínio): a resposta é descartada inteira, o modelo refaz uma vez com aviso e, se repetir, o turno falha e a equipe é avisada — nunca sai nem como rascunho
- **Publicação programada por IA consulta a agenda externa** (quando a empresa configurou a agenda do atendente): os eventos abertos entram no prompt como "AGENDA ATUAL", eventos encerrados saem, e agenda indisponível vira um aviso para o modelo não citar datas nem valores. O prompt da publicação deixa claro que ali não há ferramenta a chamar
- **Inbox deixa de mostrar "[mensagem não suportada]" para o que o WhatsApp nem exibe:** distribuição de chave de criptografia de grupo, votos de enquete, menções em status e outros eventos de protocolo são descartados na entrada (e não acordam mais o atendente IA). Álbum de fotos, enquete, localização, contato compartilhado, evento de grupo, convite para grupo, chamada e resposta de botão viram cards legíveis, com prévia curta na lista de conversas; mensagens efêmeras e de visualização única são desembrulhadas; "apagar para todos" mostra "Mensagem apagada" (o conteúdo fica guardado) e edição troca o texto com selo "editada" — só o autor (ou admin da sala) consegue apagar/editar. Operação interna `opsBridgeReparse:internalReparseUnknownBridgeMessages` reprocessa o histórico (simulação por padrão)

## [0.69.1] - 2026-10-04

### Alertas por e-mail e fechamentos de segurança

- **Repasse para a equipe agora chega por e-mail também quando não há destinatário definido** (o caso comum, quando a IA pede ajuda): todos que podem responder no inbox recebem, com origem legível, link direto para o repasse e sem dados da conversa. Para não virar enxurrada numa falha em cadeia, no máximo um e-mail de repasse coletivo a cada 15 minutos por empresa (o sino continua registrando todos). Preferência "Repasse solicitado", ligada por padrão
- **WhatsApp desconectado avisa por e-mail:** quando um número é deslogado, banido temporariamente, fica desatualizado ou cai por tempo demais, os administradores recebem e-mail além do sino, com o que foi pausado e o link para Canais. Preferência "WhatsApp desconectado", ligada por padrão
- Segurança: a função de dados de exemplo (`seedMockData`) deixou de ser pública; só roda por linha de comando
- Operação interna para remover as organizações criadas por contas anônimas (com simulação antes e lista de alvos conferida)

## [0.69.0] - 2026-10-03

### Onda 0 do estudo competitivo: funil, canais, entrada e IA mais confiáveis

- **Funil registra ganho e perda por qualquer caminho.** Leads fechados pela IA, pela API/MCP, pelo Copiloto, em lote ou pela Central agora entram em Ganho/Perdido com data de fechamento, e a Central e os relatórios passam a contar essa receita. Novos webhooks `lead.won` e `lead.lost`; `lead.stage_changed` informa se fechou ou reabriu e quem moveu (humano, IA, API). A IA precisa informar o motivo ao marcar um lead como perdido (também no modo sugestão). No painel do lead, mover para Ganho/Perdido pede motivo e valor final, como no Kanban; mover para outro funil pelo painel leva o lead junto. Op `leads:internalBackfillClosedAt` para carimbar fechamentos antigos
- **Custo de IA de verdade e teto de gastos em R$.** O painel "Uso do mês" em Configurações → IA mostra o gasto aproximado em reais (e dólares) com o preço de cada modelo; antes todo modelo era cobrado como o mais barato e o Copiloto aparecia com custo zero. Agora dá para definir um teto mensal em R$: os administradores recebem aviso (sino e e-mail) ao chegar em 80% (ajustável) e ao atingir o teto. No modo "Bloquear", ao atingir o teto o atendente passa a deixar as respostas como rascunho com repasse para a equipe, e os demais recursos de IA pausam até o próximo mês. O limite de conversas por mês também deixou de deixar o cliente sem resposta: ao estourar, abre um repasse
- **Número de WhatsApp banido ou deslogado deixa de passar despercebido.** O CRM reconhece logout, banimento temporário e cliente desatualizado do gateway, pausa campanhas e publicações daquele número, avisa quem administra (sino) e dispara o webhook `channel.session_lost`. Um verificador roda a cada 15 minutos e alerta quando a queda persiste. Após esta versão, números já fora do ar há dias geram um alerta único
- **Contato não duplica mais pelo 9º dígito.** A primeira mensagem de alguém gravado com a outra grafia do celular brasileiro cai no mesmo contato, nos canais, na Nova conversa e nos grupos; a grafia do WhatsApp só é corrigida quando o próprio canal a confirma. Op de relato `contacts:internalReportPhoneDuplicates` para os duplicados que já existem
- **Atribuição de mídia do site.** `/api/v1/inbound/lead` e o formulário público gravam UTM, gclid e fbclid no lead (primeiro toque), com origem e campanha casando com o investimento em mídia da Central (ROAS). URLs são guardadas sem query string
- **Repasse por palavra-chave mais preciso.** "o atendente foi ótimo" ou "desumano" não abrem mais repasse: a palavra-chave precisa aparecer inteira, e os padrões prontos viraram frases de intenção ("falar com atendente", "quero um humano"…). Quem configurou palavras-chave próprias: elas agora casam o termo inteiro ("humano" deixa de casar "humanos")
- Chip "IA em espera" mostra todos os motivos em português; a troca de persona por operação guarda o texto anterior na auditoria
- Segurança: cabeçalhos HTTP (nosniff, Referrer-Policy, Permissions-Policy, proteção contra iframes fora do formulário público) e Content-Security-Policy em modo de observação; CI no GitHub roda typecheck, testes e build a cada push
- Correção: a especificação OpenAPI servida em `/api/v1/openapi.json` estava inválida desde a v0.65 (aspas sem escape) e voltou a ser lida por clientes OpenAPI

## [0.68.1] - 2026-10-03

### Segurança: login anônimo removido

- O botão "Entrar anonimamente" e o provider `Anonymous` (herdados do template inicial) foram removidos: qualquer visitante conseguia criar uma organização própria como admin, provisionar o gateway gerenciado de WhatsApp, ligar a IA com as chaves da plataforma, gerar API keys permanentes e lançar campanhas sem nenhuma identidade
- Guarda no servidor para sessões anônimas que ainda existam (expiram em até 30 dias): criar organização, provisionar número gerenciado, aceites de IA/LGPD, ligar a IA, convidar membro, gerar API key e lançar campanha agora exigem conta com e-mail (mensagem em PT-BR). O lançamento de campanha pela API REST não muda
- Teste de build impede o provider ou o botão de voltarem; op interna de leitura `opsAnonymous:internalListAnonymousUsers` lista as contas sem e-mail e as organizações, canais, campanhas e API keys ligadas a elas

## [0.68.0] - 2026-10-03

### Iniciar conversa pela API REST e pelo MCP

- `GET /api/v1/conversations/channels` lista os números de WhatsApp ativos que podem iniciar conversa (sem token, URL ou id de instância); `POST /api/v1/conversations/start` inicia a conversa com telefone ou contato existente, com o MESMO núcleo da UI: telefone normalizado pelo país padrão da org (`+`/`00` vencem), checagem no gateway em número bridge (`/user/check` + `/user/lid`, grafia canônica adotada, "não tem WhatsApp" = 400), contato/lead/conversa reaproveitados ou criados (lead do membro da API key, nunca da IA), primeira mensagem só no bridge, opt-out = 409 até `optOutAck: true`
- Tools MCP `crm_list_whatsapp_channels` e `crm_start_conversation` (servidor MCP 0.3.0, 68 tools)
- Docs: llms.txt, OpenAPI, skill do agente, README do MCP e Developers Portal atualizados (rotas novas, normalização de telefone por país padrão, Nova conversa e exclusão de lead pela conversa)

## [0.67.1] - 2026-10-03

### Nova conversa: a grafia real do número vem do `/user/lid`

- Terceiro teste real (E2E em prod): o `/user/check` do gateway devolve UM usuário só, com LID, para as duas grafias brasileiras do mesmo número — não dá para saber qual é a registrada, e o modal oferecia criar o contato com o 9. Agora, quando a checagem volta sem JID de telefone, o CRM consulta `GET /user/lid/{telefone}` para cada grafia: só a real responde o JID `@s.whatsapp.net` (a errada dá 404), e esse é o número canônico. Com isso `81981392929` cai no contato existente registrado como `558181392929`
- O resultado da checagem passou a trazer `checked` (o que o gateway respondeu para cada grafia) para diagnóstico; op interna `startConversation:internalProbeGatewayNumber` devolve as respostas cruas de `/user/check`, `/user/info` e `/user/lid` para um número

## [0.67.0] - 2026-10-03

### Telefones internacionais + país padrão por organização

- Nova configuração "País padrão dos telefones" em Configurações → Perfil da Organização e no passo 1 do assistente de onboarding (a moeda sugere o país: USD/CAD → +1, AUD → +61, GBP → +44, MXN → +52, ARS → +54, CLP → +56, COP → +57; EUR não sugere). Ausente = Brasil (+55), então nada muda para as organizações atuais
- Telefone digitado ou importado SEM código do país recebe o DDI da organização; com `+` (ou `00`) o número vale como digitado e as regras do país digitado se aplicam — um `+1 212 555 1234` numa org brasileira deixa de passar pela regra de DDD. Tratamento por país: Brasil (9º dígito, DDD), EUA/Canadá (10 dígitos, código de área 2–9), demais (zero de tronco removido, parte nacional 6–12 dígitos), com tabela de códigos ITU de 1, 2 e 3 dígitos
- Vale em toda porta de entrada de telefone: Nova conversa, campanhas (lista manual, CSV, membros de grupo e segmento), opt-outs, lead do site (`/api/v1/inbound/lead`), contatos pela API e follow-ups. O que o WhatsApp entrega já em E.164 nunca é alterado
- Exibição: `+1 (212) 555-1234` para EUA/Canadá e `+44 791 112 3456` para os demais; Brasil como antes
- A dica do modal "Nova conversa" diz qual país está sendo assumido e como digitar outro

## [0.66.2] - 2026-10-03

### Nova conversa: LID não é telefone

- Segundo teste real: o gateway respondeu ao `/user/check` com `180002129735765@lid` — a identidade interna que o WhatsApp usa em vez do telefone — e o CRM tomou os dígitos como número ("+180002129735765"); a mensagem saiu (o gateway aceita LID como destino) mas a resposta do cliente caiu em outro contato. Agora só JID `@s.whatsapp.net` vale como telefone; sem ele, vale a grafia que o gateway confirmou. Quando o WhatsApp confirma as duas grafias BR (com e sem o 9), desempata a que já é contato na organização e, sem nenhuma, fica a digitada — o modal avisa que as duas foram aceitas
- Verificação roda 0,9 s depois de parar de digitar (antes parecia validar a cada dígito)
- Modal em portal no `body` com safe-area: aberto de dentro do header da conversa, os botões de confirmar ficavam atrás da barra de abas do celular (caso do "Excluir lead")

## [0.66.1] - 2026-10-03

### Nova conversa: verifica o número no WhatsApp antes de criar qualquer coisa

- Caso real: o número digitado com o 9º dígito (`81 98139-2929`) não existe no WhatsApp — a conta está registrada sem o 9 — e o CRM criou contato, lead e conversa para um número inalcançável (`no LID found` no gateway). Agora, em número bridge, o modal pergunta ao gateway (`POST /user/check`, nas duas grafias) 500 ms depois de parar de digitar e adota o número que o WhatsApp devolve: "Tem WhatsApp — registrado como +55 (81) 8139-2929 (sem o 9)"; "não tem WhatsApp" desabilita o envio; gateway fora do ar avisa e segue sem confirmar. O servidor repete a checagem e recusa antes de qualquer escrita
- Contato escolhido com a grafia errada é corrigido para a canônica (auditado com o número anterior); se já existe um contato com a grafia canônica, ele é usado em vez de duplicar o telefone
- Número oficial (Meta) não tem como verificar — o modal avisa
- `startConversation` virou action (a verificação precisa de rede); os campos devolvidos ganharam `verified`, `canonicalPhone`, `phoneChanged`

### Excluir lead permanentemente pela tela da conversa

- O menu "⋮" da conversa ganhou "Excluir lead permanentemente…" (só com `leads:full`, nunca em grupo), com o mesmo diálogo de impacto do painel do lead: conversas e mensagens que vão junto, aviso de irreversível e a escolha "Excluir só o lead" ou "Excluir lead e contato" (a segunda só quando o contato não tem outros leads). Ao confirmar, volta para a lista

## [0.66.0] - 2026-10-02

### Nova conversa a partir da Caixa de Entrada

- Botão "Nova conversa" ao lado do título da lista (ícone no celular, texto no desktop) para a equipe iniciar um atendimento pelo WhatsApp sem esperar o contato escrever; também em "Conversar no WhatsApp" no painel do contato e pelos deep-links `/app/entrada?nova=1` e `?nova=<contactId>`
- Um campo só: nome (busca os contatos) ou telefone (normalizado para E.164, Brasil por padrão; procura também a grafia sem o 9º dígito que o ingest às vezes grava). O modal diz se o número já é contato, já tem lead ou já tem conversa — nesse caso o botão vira "Abrir conversa" e a conversa existente é reaberta (desarquivada e passada para o número escolhido)
- O lead é a âncora de toda conversa 1 a 1, então não é opcional: o contato que já tem lead reaproveita o mais recente; sem lead, nasce um no funil/estágio escolhidos (padrão: funil default, 1º estágio), atribuído a quem iniciou — nunca ao atendente IA, mesmo com auto-atribuição ligada — com origem "Conversa iniciada pela equipe" e webhook `lead.created`
- Primeira mensagem opcional só no gateway não oficial (bridge); no número oficial (Meta) a conversa abre e o template é enviado pelo composer, porque uma conversa nova está sempre fora da janela de 24 h
- Número em opt-out: aviso âmbar + aceite explícito "Entendo e quero continuar", auditado com severidade alta
- Permissões: `inbox:reply` sempre; `contacts:edit` quando cria contato e `leads:edit_own` quando cria lead (os mesmos gates de criar contato/lead pela UI)

### Botão do Copiloto IA arrastável

- O botão flutuante do Copiloto cobria o campo de mensagem e o botão de enviar no celular. Agora dá para arrastá-lo: ao soltar, ele gruda na borda mais próxima (esquerda/direita) e a posição fica salva no aparelho (`localStorage`, separada para celular e desktop)
- No celular começa na borda direita a meia altura, longe do composer e da barra inferior, menor (48 px) e recolhido 25% para fora da tela quando parado; respeita a área segura do indicador de home. Toque abre, arrasto só move

## [0.65.0] - 2026-10-02

### Guardrail anti-bot do atendente IA (ligado por padrão, desativável por atendente)

- Quando o outro lado parece um robô (auto-resposta, confirmação de ticket/protocolo, boletim, outro assistente virtual), o atendente para de responder em vez de entrar em loop: abre um repasse para verificação humana (`origin: bot_suspect`), etiqueta o lead (padrão `bot-suspeito`) e marca a conversa (`botSuspicion`)
- Duas camadas: heurística determinística sobre a conversa recente (texto repetido entre respostas nossas, resposta instantânea, mensagem longa em segundos, frases de sistema automático, auto-apresentação de assistente) — "umas mensagens tudo bem, na terceira para" — e a própria IA pela tool `flagAutomatedSender` (que descarta a resposta e as demais ações do turno)
- Só um humano libera: "Devolver para IA" (botão "É uma pessoa" no banner novo da conversa) ou rejeitar aquele repasse; aceitar mantém a etiqueta
- Configuração em Configurações → IA → editor do atendente → Comportamento da conversa (interruptor + etiqueta); ícone de robô na lista de conversas; webhooks `conversation.bot_suspected` e `conversation.bot_cleared`; `handoffs.origin` gravado e devolvido por `GET /api/v1/handoffs`
- Canais/newsletters e listas de transmissão do WhatsApp (`@newsletter`, `@broadcast`) deixam de virar conversa 1 a 1 no gateway não oficial (antes o CRM criava um lead fantasma com os dígitos do canal e a IA respondia à propaganda)

### Nome do contato editável ali mesmo

- "Sem nome" no header do inbox (e em "Contato vinculado" do painel do lead) vira um campo ao clicar: Enter salva, Esc cancela; com nome, o lápis ao lado edita e o clique continua abrindo o contato
- O título do lead acompanha o nome só enquanto ainda é automático (telefone, vazio, "Sem nome" ou o nome antigo); título escrito pela equipe não é tocado

### MCP / API

- `crm_list_handoffs` aceita `status=canceled`; descrições de repasse e conversa explicam `origin` e `botSuspicion`; servidor MCP 0.2.0

## [0.64.0] - 2026-10-02

### Agenda externa, flyer, follow-up de evento e lead do site (Guia v4)

- Tool de leitura `consultarAgenda` para o atendente (URL + chave cifrada por org, sem taxonomia fixa de categorias); `replyToCustomer.imageUrl` anexa o flyer de um evento devolvido pela consulta
- Follow-up nunca após o evento (`followUps.eventDateField`)
- `POST /api/v1/inbound/lead` com telefone normalizado, roteamento por tag e boas-vindas automáticas pelo WhatsApp (uma por contato, respeitando opt-out); a mensagem do formulário vira nota interna, nunca mensagem ao cliente

## [0.63.0] - 2026-10-02

### Central de atendimento (módulos opcionais por organização — tudo desligado por padrão)

- **Unidades** (hotéis/filiais) e **Setores** (filas com membros, cor, fila de entrada): cadastro em Configurações → Central; conversa e lead ganham unidade, setor e responsável próprio
- **Transferir conversa** entre setores e pessoas, com nota interna, evento na timeline, notificação `conversation_transferred` e webhook `conversation.transferred`
- **Tipo de contato** por conversa (lead de reserva, hóspede, fornecedor, agência, outro) e botões **Convertido / Não convertido** no inbox (reusam o fechamento de lead do Kanban — núcleo único `lib/leadStageMove.ts`)
- Caixa de entrada com **filas** (Todas · Minhas · Sem setor · por setor · por unidade), chips de unidade/setor/origem e barra de roteamento na conversa
- **Origem do anúncio**: leitura do `referral` de anúncios Click-to-WhatsApp (Meta Cloud API) para `leads.attribution`; tabela de **investimento em mídia** (`adSpend`, com colar CSV)
- **Painel da Central** (`/app/central`): visão geral, por hotel, marketing (CAC e ROAS **de mídia paga**) e atendimento (por setor, IA × humano, 1ª resposta); carimbos `firstInboundAt`/`firstResponseAt` nas conversas
- Formatação do WhatsApp (*negrito*, _itálico_, ~riscado~, `mono`) renderizada nas bolhas do inbox e links clicáveis (todas as orgs)
- **Modo demonstração** por org (`settings.demoMode`): o dispatch de WhatsApp nunca sai para a rede; motor de simulação genérico `demoSim` (só funções internas, recusa org sem demoMode)

### Correções

- Atendente IA: resposta **cortada pelo teto de tokens** agora é detectada também quando o provedor informa `finish_reason: tool_calls` com `completion_tokens` igual ao teto (medido no OpenRouter) — a mensagem truncada não sai; o "Testar" usa o mesmo teto do runtime (antes, 1200 e voltava calado)
- Painel da Central: funil só conta leads de reserva

## [0.62.0] - 2026-09-28

### Grupos — mídia só quando é com a gente

- Nova política de download de mídia em grupos, por tipo (imagem/áudio/vídeo/documento): sempre, só "com a gente" (padrão) ou nunca — a decisão é tomada ANTES de baixar do WhatsApp
- Padrão "com a gente": baixa quando a mensagem menciona o número, responde (quote) uma mensagem nossa, usa palavra-chave do agente de grupo ou foi enviada por nós mesmos; figurinha de grupo nunca baixa sozinha
- Padrão configurável por número (canal), com override por grupo individual
- Mídia não baixada aparece como "[imagem não baixada]" no histórico lido pela IA (não conta como falha) e pode ser baixada sob demanda por até 14 dias, direto do inbox
- Descriptor da mídia adiada fica cifrado numa tabela própria, fora do backup, com trava contra clique duplicado
- Rotina de limpeza (simulação por padrão) apaga mídia antiga de grupo preservando o que foi enviado a nós; a primeira execução em produção liberou ~104 MB (151 → 46,6 MB)
- UI: configuração de mídia no painel do número, resumo por sala em /app/grupos, botão "Baixar" no inbox
- 1623 testes verdes

**Modificados:** `convex/bridge.ts`, `convex/conversations.ts`, `convex/groupChats.ts`, `convex/whatsapp.ts`. **Novos:** `convex/groupMedia.ts`, `convex/groupMediaCleanup.ts`, `convex/lib/groupMediaPolicy.ts`, `convex/lib/bridgeMediaDownload.ts`, `src/components/inbox/DeferredMedia.tsx`, `src/components/groups/GroupMediaPolicyModal.tsx`, `src/components/settings/GroupMediaDefaultsSection.tsx`.

## [0.61.0] - 2026-09-27

### Multi-organização usuário↔empresa (N:N)

- Um usuário agora pode pertencer a várias organizações, e cada organização pode ter vários membros vinculados a contas diferentes
- **Remover um membro de fato corta o acesso** dele àquela organização; reconvidar reativa o mesmo vínculo em vez de criar um novo
- **Fim do auto-vínculo por e-mail no cadastro**: antes, quem se cadastrasse primeiro com o e-mail de um membro pré-criado entrava direto na organização — inclusive como admin
- Convite de pessoa sempre passa pelo mesmo fluxo, vinculando conta já existente sem tocar na senha dela e sem duplicar cadastro
- Login e cadastro deixam de diferenciar maiúsculas/minúsculas no e-mail
- Senha temporária obrigatória passa a ser da CONTA, não da organização — trava o app em qualquer empresa até o usuário trocar
- Assistente de configuração inicial passa a ser por organização, visível só para admin
- Novo seletor "Trocar de empresa" no lugar do antigo menu; link de outra organização troca sozinho ou avisa que não encontrou
- 1567 testes verdes

**Modificados:** `convex/lib/auth.ts`, `convex/teamMembers.ts`, `convex/organizations.ts`. **Novos:** `src/components/org/OrgSwitcher.tsx`, `src/lib/orgSwitch.ts`.

## [0.60.1] - 2026-09-21

### Grupos — acompanhar sem se perder + publicação por IA corrigida

- Aviso em Configurações quando os grupos do número foram ligados mas nenhum está "Acompanhando" — motivo mais comum do inbox aparecer vazio depois de conectar grupos
- Atalho "Acompanhar todos" e rótulo "Acompanhar/Acompanhando" diretamente no interruptor de cada grupo
- Atalho para acompanhar grupos direto pela página /app/grupos, e aviso ao parar de acompanhar sobre o que se perde (histórico da sala, lista de membros, publicações agendadas)
- Corrigida a geração de posts por IA em grupos: em produção, todas as gerações voltavam com texto vazio porque o modelo gastava o teto inteiro de tokens "pensando" antes de escrever — mesmo defeito já visto na resposta do atendente

## [0.60.0] - 2026-09-19

### Follow-up que a própria IA executa

- A IA agora cobra sozinha o que ela mesma agendou: no vencimento de um follow-up, ela lê a conversa atualizada e decide mandar mensagem, não mandar nada ou remarcar — nunca reenvia um texto congelado na hora do agendamento
- Tarefa criada pela própria IA para "cobrar depois" vira follow-up de verdade — antes vencia calada, porque nada no sistema tratava uma tarefa vencida atribuída à IA
- Nova ação da IA para cancelar um follow-up quando o cliente já resolveu sozinho (ex: mandou o comprovante antes do prazo)
- Três modos por atendente: desligado, rascunho para revisão humana (padrão) e autopilot; com teto diário por número, janela de silêncio (padrão 8h–20h) e limite de tentativas seguidas sem resposta do cliente
- Follow-up nunca dispara em conversa/lead arquivado, contato em opt-out, canal caído ou fora do horário de atendimento
- Vencido sem conseguir executar (canal desligado, conversa escalada) volta para um humano com notificação própria — nunca fica esquecido
- Botão "IA executa" em qualquer tarefa já atribuída a um atendente de IA, mesmo criada manualmente
- Correções encontradas em teste ao vivo: rota de IA fora do ar derrubava o turno inteiro, modelo sem decisão perdia o follow-up sem nenhuma ação, e resposta cortada pelo teto de tokens chegava truncada ao cliente — agora é descartada e refeita
- 1522 testes verdes

**Modificados:** `convex/attendant.ts`, `convex/tasks.ts`, `convex/crons.ts`. **Novos:** `convex/attendantFollowUp.ts`, `convex/lib/followUpOps.ts`, `convex/lib/followUpNote.ts`.

## [0.59.0] - 2026-09-18

### E-mail transacional volta a sair de verdade + recuperar senha

- **Bug crítico corrigido: nenhum e-mail transacional saía havia meses** — o provedor tinha um modo de teste ligado por padrão que bloqueia qualquer destinatário fora de `@resend.dev`; ninguém percebeu porque o aviso in-app continuava funcionando normalmente
- Envio real passa a ser o padrão; o modo de teste agora exige ativação explícita
- Nova tela "Esqueci minha senha": código de 8 dígitos por e-mail, válido por 15 minutos, com limite de pedidos por hora para evitar abuso
- E-mail de boas-vindas ao criar uma organização
- Falha no envio de e-mail nunca mais derruba a ação que o disparou (convite, atribuição etc.)
- Endereços claramente inválidos ou de domínios de teste deixam de receber e-mail
- 1369 testes verdes

## [0.58.1] - 2026-09-18

### Formatação do LLM chega como formatação de WhatsApp

- Texto gerado pela IA (atendente e publicações de grupo) chega ao WhatsApp já convertido: `**negrito**` vira `*negrito*`, títulos e listas seguem a formatação nativa do WhatsApp — antes o cliente via os asteriscos e símbolos crus
- Links, e-mails e endereços `www.` são preservados intactos durante a conversão
- 1344 testes verdes

## [0.58.0] - 2026-09-18

### Agentes de IA passam a saber a data e a hora

- Atendente e copiloto agora sabem o dia, a hora e o fuso horário reais da conversa — antes nenhum prompt informava isso, então a IA não conseguia aplicar prazos ("R$67 até 06/10"), saber que é madrugada ou sugerir "quinta que vem" corretamente
- Ligado por padrão em todo atendente; pode ser desligado individualmente
- Fuso horário resolvido pela agenda do próprio atendente, com fallback para o fuso da organização
- 1318 testes verdes

## [0.57.0] - 2026-09-17

### Grupos de WhatsApp no CRM

- Grupo de WhatsApp vira conversa no inbox como qualquer outra, com "Acompanhar" opt-in por sala — por padrão nada é importado
- Nova página /app/grupos: lista de grupos do número, membros, resumo sob demanda e sincronização
- **Publicações programadas em grupos**: agenda por horário/dias, conteúdo fixo (biblioteca sequencial ou aleatória) ou gerado por IA, com aprovação opcional antes de publicar
- **Agente de IA em grupos**: responde só quando é mencionada, quando respondem a uma mensagem sua, ou por palavra-chave — nunca a toda mensagem da sala; inclui resumo sob demanda, digest diário e radar de oportunidade
- **Campanhas para grupos**: disparo para a sala inteira ou mensagem individual para cada membro do grupo
- Nova API REST (14 rotas) e MCP (8 tools) para grupos e publicações, e notificações próprias (menção, publicação pendente, oportunidade)
- Fora do escopo desta versão: criar grupo, adicionar/remover membro e a API oficial de grupos da Meta
- 1295 testes verdes

**Modificados:** `convex/bridge.ts`, `convex/whatsapp.ts`. **Novos:** `convex/groupChats.ts`, `convex/groupPosts.ts`, `convex/groupAgent.ts`, `src/components/groups/GroupsPage.tsx`.

## [0.56.0] - 2026-09-16

### Bridge — mensagem do aparelho, histórico e exclusividade do número

- Mensagem digitada direto no aplicativo do celular (fora do CRM) agora aparece no inbox — antes o CRM ignorava tudo que viesse do próprio aparelho e a conversa ficava incompleta para quem lia depois
- Recibos de entrega e leitura do WhatsApp voltam a chegar no bridge (estavam quebrados desde 07/08 por uma reescrita indevida da assinatura de eventos a cada reconexão)
- Importação opt-in do histórico de mensagens do aparelho, por número (100 mensagens / 7 dias por padrão) — útil para recuperar conversa perdida
- **Um número de WhatsApp só pode estar ativo em uma conta por vez**: conectar o mesmo número numa segunda organização desativa e desloga automaticamente o canal da primeira, com aviso e pausa de campanhas
- Excluir um canal bridge agora desloga o aparelho de verdade (antes deixava a instância órfã logada no servidor do gateway para sempre)
- 836 testes verdes

## [0.55.0] - 2026-09-14

### Campanhas de WhatsApp — disparo em massa

- Envio em massa pelo canal Meta (oficial) ou bridge (não oficial), com wizard de 5 passos: conteúdo (com variantes/spintax/variáveis), público (segmento, lista importada ou manual), agenda, ritmo de envio e confirmação
- Supressão de opt-out em toda a organização — por palavra-chave (SAIR/PARAR/STOP/CANCELAR), erro reportado pela Meta ou marcação manual — nenhuma campanha envia para quem já saiu
- Limites de segurança calibrados por idade do número no bridge (números novos enviam bem menos) e por tier de mensageria na Meta, com um teto duro que nem o modo avançado ultrapassa
- Lançamento exige base legal (LGPD) e, no bridge, aceite explícito do risco de banimento do número
- **Autopilot antecipado**: quem já confia no atendente pode pular o período de observação (10 sugestões revisadas) com um aceite de risco explícito, em vez de esperar as métricas se acumularem sozinhas
- Corrigido incidente real: a IA registrava "nenhuma imagem foi enviada" em comprovantes de Pix genuínos sempre que o provedor de IA descartava a imagem em silêncio — agora isso é detectado e a leitura é repetida noutro provedor
- Nova API REST (21 rotas) e 12 tools MCP; relatório e rascunho de campanha pelo copiloto (lançar continua sendo sempre um ato humano)
- 782 testes verdes

**Modificados:** `convex/whatsapp.ts`. **Novos:** `convex/campaigns.ts`, `convex/campaignWorker.ts`, `convex/lib/campaignPacing.ts`, `convex/lib/campaignHooks.ts`, `src/components/campaigns/CampaignWizard.tsx`.

## [0.54.0] - 2026-08-27

### Markdown de verdade no chat do Copiloto

- Respostas do Copiloto (tabelas, negrito, listas, código) passam a ser renderizadas de verdade — antes chegavam como texto cru, com asteriscos e barras verticais visíveis na tela
- Renderizador próprio, sem depender de biblioteca externa, protegido contra HTML ou link malicioso vindo do modelo
- Painel do Copiloto mais largo em telas grandes, com botão de copiar em cada resposta

## [0.53.0] - 2026-08-27

### IA para de responder no escuro a PDF + defesas da mídia recebida

- Cliente manda um PDF (ex: comprovante) e a IA avisa que não consegue abrir o arquivo e pede um print, em vez de responder como se fosse uma mensagem de texto comum
- Simulador de testes da IA ganha suporte a imagem e arquivo, além do áudio que já existia
- **Mídia recebida pelo WhatsApp passa a ter as mesmas defesas do upload feito por humano**: allowlist de tipo de arquivo e quota de armazenamento — antes um contato conseguia encher o storage da organização enviando qualquer coisa
- A chave que decifra mídia do WhatsApp deixou de ficar gravada para sempre no banco
- Corrigido bug que atrasava em 60 segundos toda resposta da IA a uma mídia que tinha falhado ao baixar
- 642 testes verdes

## [0.52.0] - 2026-08-27

### Um interruptor só para a IA ler imagens + rota por produto

- Leitura de imagens (visão) passa a ter um único interruptor em Configurações → IA, em vez de dois em telas diferentes que precisavam estar ligados ao mesmo tempo
- Cada produto de IA (copiloto, atendente, visão) pode escolher a própria rota de provedor e, no caso da visão, o próprio modelo — antes só existia uma rota para a organização inteira
- Modelo de visão fixo é validado no servidor contra uma lista de modelos testados; um modelo inválido é recusado na hora, não só quando a primeira imagem falhar
- 620 testes verdes

## [0.51.0] - 2026-08-27

### Atendente IA passa a ler imagens que o cliente manda

- Cliente manda o print do comprovante de Pix e a IA responde ao que está na imagem, em vez de responder no escuro
- Recurso opt-in, desligado por padrão — a imagem só é enviada a um provedor externo de IA com a organização ligando o recurso explicitamente
- Cada imagem é descrita **uma única vez** e o resultado vira texto no histórico — uma conversa com 40 mensagens e 1 comprovante custa 1 chamada de visão, não 40
- A IA lê e confirma o que está escrito no comprovante, mas nunca confirma o pagamento sozinha — quem dá baixa é a equipe
- 610 testes verdes

## [0.50.0] - 2026-08-27

### Devolver à IA respondendo o que ela precisava

- Quando um gerente informa um dado que faltava (valor, Pix, data) ao devolver a conversa para a IA, ela passa a usar essa informação nos próximos turnos, em vez de esquecer assim que a conversa continua
- Repasse (handoff) rejeitado agora pode vir com uma instrução para a IA, que já dispara o próximo turno sabendo o que fazer
- Corrigido caso em que a instrução se perdia quando o repasse não tinha nenhuma mensagem nova do cliente
- 566 testes verdes

## [0.49.0] - 2026-08-25

### Não lidas em destaque no inbox

- Conversas não lidas ganham destaque visual e a lista passa a ordenar pela atividade mais recente
- Badges de contagem de não lidas na barra lateral
- Corrigido menu de gestão de projeto em Tarefas que ficava recortado pela barra de filtros
- 560 testes verdes

## [0.48.0] - 2026-08-24

### Arquivar/excluir pipelines e leads + painel de lead sobreposto

- Pipeline (funil) agora pode ser arquivado e restaurado sem perder dados, ou excluído de vez — com opção de excluir também os leads (e contatos) daquele funil
- Não é mais possível ficar sem nenhum pipeline ativo: o sistema sempre promove outro como padrão automaticamente
- Exclusão de lead ganhou um núcleo único com auditoria completa: um snapshot de tudo que existia é gravado antes de apagar, consultável em /app/auditoria
- Exclusão de contato só é permitida quando ele não tem mais nenhum outro lead vinculado
- **Painel de detalhe do lead passa a abrir sobreposto** (sem navegar para outra tela) a partir do Inbox e da lista de leads vinculados no painel de contato
- Corrigida acentuação em ~480 textos da interface em português
- 556 testes verdes

**Modificados:** `convex/boards.ts`. **Novos:** `convex/lib/leadCascade.ts`, `src/components/pipeline/DeleteBoardModal.tsx`.

## [0.47.0] - 2026-08-24

### Segurança da API — permissão em todas as rotas REST + anti CSV injection

- **Toda a API REST agora enforça permissão** (antes só as 12 rotas de dados da v0.46): as 71 rotas autenticadas de `/api/v1/*` passam por um mapa único `ROUTE_PERMISSIONS` cujo nível espelha o `requirePermission` da função equivalente do app; **fail-closed** — rota nova sem entrada no mapa recebe 403 em vez de passar batido; negação padronizada (`Permissão insuficiente`, 403)
- 3 rotas self-scoped exigem só API key válida (`GET /team-members`, `GET`/`PUT /notifications/preferences`) — espelham o `requireAuth` puro do app, sem ficar mais rígidas que ele
- Impacto em keys de membros `ai`/`agent` (defaults): 403 novo **apenas** em `POST /leads/delete` (exige `leads: full`, como `leads.deleteLead` no app) e `GET /audit-logs` (`auditLogs: view`); todo o resto do fluxo do atendente/MCP continua funcionando; contorno: override de permissão por membro
- **Teste de build** `routerPermissions.test.ts` (19 testes): completude do mapa nos dois sentidos, gate presente em cada handler, níveis válidos, rotas "authenticated" pinadas
- **Proteção contra CSV formula injection**: export por entidade e "linhas com erro" escapam células começando com `=` `+` `@` tab (prefixo `'`); números negativos (`-123`, `-1.234,56`) preservados para não corromper colunas numéricas; o import remove o prefixo no round-trip (`'=SOMA(A1)` volta a ser `=SOMA(A1)` no banco) sem tocar apóstrofos legítimos
- OpenAPI (403 + "requer permissão" em 51 operações), llms.txt e refs da skill documentam a tabela rota → permissão
- 536 testes verdes (35 arquivos, +28) · lint completo

**Modificados:** `convex/router.ts`, `convex/openapiSpec.ts`, `convex/llmsTxt.ts`, `convex/lib/csv.ts`, `convex/lib/importMapping.ts`, `convex/exports.ts`, `convex/imports.ts`, refs da skill. **Novo:** `convex/routerPermissions.test.ts`.

## [0.46.0] - 2026-08-23

### Exportação e importação de dados — backup, migração e portabilidade LGPD

- **Aba "Dados" em Configurações**: exportar e importar num lugar só, com histórico reativo de jobs (status, progresso, "Baixar", "expira em X dias") — o card "Importar/Exportar" do Painel saiu do "em breve"
- **Export CSV por entidade** (contatos, leads, tarefas) com colunas legíveis e desnormalizadas — lead traz contato/funil/estágio/responsável, tarefa traz projeto/coluna/etiquetas — e custom fields achatados (`cf_<chave>`); BOM + RFC 4180 (abre no Excel/LibreOffice com acentos corretos)
- **Backup completo JSON versionado** (`hnbcrm-backup` v1) com as 22 tabelas core na ordem de dependência; segredos NUNCA saem (denylist central `exportSanitize` + teste de build que quebra se vazar) — atende portabilidade LGPD art. 18
- **Import CSV de contatos com wizard de 5 passos**: upload (drag-and-drop) → mapeamento com sugestões automáticas PT-BR/EN (inclusive custom fields) → dry-run com contagem de novos/atualizações/erros e preview de 10 linhas → execução com barra reativa → resultado; fechar e reabrir o wizard retoma de onde parou (o job vive no servidor)
- **Import CSV de leads**: resolve funil/estágio por nome (case-insensitive, com fallback para o board padrão), vincula ou cria o contato por e-mail/telefone e aceita responsável por e-mail
- **Estratégias de duplicata**: pular (padrão), atualizar (célula vazia não apaga nada; etiquetas somam) ou criar mesmo assim
- **Desfazer importação**: rollback apaga os registros criados e reverte os atualizados ao estado anterior, campo a campo
- **"Baixar linhas com erro"**: CSV só com as linhas rejeitadas, pronto para corrigir e reimportar
- Blobs de export ficam no File Storage por **7 dias** (cron horário de limpeza) e não contam na quota de arquivos da org
- **REST API**: 12 rotas novas em `/api/v1/exports/*` e `/api/v1/imports/*` — as primeiras do produto com enforcement de permissão (`settings:manage` → 403); OpenAPI, llms.txt e referências da skill atualizados
- **Webhooks novos**: `export.completed`, `export.failed`, `import.completed`, `import.failed`, `import.rolled_back`
- **RBAC e auditoria**: tudo atrás de `settings:manage` (padrão: só admin); cada transição de job auditada — backup completo com severidade alta
- Limites v1: arquivo ≤ 10 MB, ≤ 10.000 linhas por importação, lotes de 50, 1 job ativo por org por tipo
- 508 testes verdes (34 arquivos) · lint completo

**Arquivos novos:**

| Arquivo | Propósito |
|------|---------|
| `convex/lib/csv.ts` | Parser/serializador CSV RFC 4180 (BOM, auto-detect `,`/`;`) — referência única |
| `convex/lib/importMapping.ts` | Aliases PT-BR/EN → campos, sugestão de mapeamento, coerções e validação por linha |
| `convex/lib/importKeys.ts` | Codificação das chaves do mapeamento (compartilhado por backend, REST e front) |
| `convex/lib/exportColumns.ts` | Colunas por entidade com desnormalização e datas ISO |
| `convex/lib/exportSanitize.ts` | Denylist central de segredos aplicada ao backup |
| `convex/exports.ts` | Jobs de export (CSV/JSON), download, limpeza de expirados |
| `convex/imports.ts` + `convex/importRun.ts` | Wizard server-side: detecção de headers, dry-run, lotes de 50, rollback |
| `src/components/settings/DataSection.tsx` | Aba "Dados" (exportar + importar + históricos) |
| `src/components/settings/ImportWizard.tsx` | Wizard de importação em 5 passos |
| `src/components/ui/FileDropZone.tsx` | Zona de drag-and-drop de arquivo acessível |

**Modificados:** `convex/schema.ts` (3 tabelas novas), `convex/router.ts` (12 rotas + preflights), `convex/crons.ts`, `convex/openapiSpec.ts`, `convex/llmsTxt.ts`, `convex/auditLogs.ts`, `convex/lib/auditDescription.ts`, `src/components/Settings.tsx` (seção Dados + deep-link `?secao=`), `src/components/DashboardOverview.tsx`, `src/pages/DevelopersPage.tsx`, refs da skill hnbcrm.

## [0.45.0] - 2026-08-14

### Repasses IA ↔ Humano fluidos + loop de coaching

- **Sino avisa o repasse**: quando a IA pede ajuda, uma notificação in-app chega para o destinatário (ou para todo mundo que pode responder no inbox, quando não há destinatário) — antes só existia e-mail
- **Espiar antes de assumir**: em Repasses, "Espiar conversa" abre um painel só-leitura com o resumo estruturado e a qualificação BANT; deep-link `/app/repasses?handoff=<id>`
- **Aceitar assume de verdade**: pausa a IA, atribui o lead, desarquiva a conversa e leva direto para o chat em Caixa de Entrada — sem procurar a conversa na lista
- **Rejeitar devolve à IA na hora**; criar um repasse não pausa mais a conversa (a IA já segura sozinha enquanto o pedido está pendente)
- **Banner na conversa** com repasse pendente, com aceitar sem sair do inbox
- **Instruir e regenerar o rascunho da IA**: chips ("Mais formal", "Mais curto", "Mais caloroso", "Oferecer alternativa") e campo livre — o rascunho antigo fica registrado como revisado e não conta nas métricas que liberam o autopilot
- **"Pedir sugestão à IA"**: rascunho do zero, com instrução opcional, mesmo sem mensagem nova do cliente
- **"Devolver para IA"** com instrução opcional: despausa, reatribui ao atendente e cancela o repasse pendente
- Rascunho pedido por humano **sempre** volta para revisão, mesmo em organização no autopilot
- **Webhooks novos**: `handoff.canceled` e `conversation.returned_to_ai`; `handoff.requested` agora inclui `conversationId` e `origin`, `handoff.accepted` inclui `conversationId`
- `GET /api/v1/handoffs` passa a devolver `conversationId` nos itens e aceita `status=canceled` (nenhuma rota nova; o coaching é só pela interface)
- Nova preferência de notificação: "Rascunho da IA aguardando revisão"
- 410 testes verdes

## [0.44.0] - 2026-08-14

### Vínculo tarefa ↔ lead visível e navegável

- **Chip do lead** nas linhas da lista e nos cards do kanban de tarefas — clique leva direto ao lead
- **Seção "Lead" no detalhe da tarefa**: vincular/trocar/remover o vínculo (select), abrir o lead no funil e pular direto para a **Conversa** no inbox
- **Campo Lead no criar tarefa** (antes só dava para vincular pelo painel do lead)
- **Deep-links novos**: `/app/pipeline?lead=<id>` abre o funil com o painel do lead; `/app/entrada?conversation=<id>` abre a conversa; "Ver no funil" do inbox agora cai no painel do lead
- **Aba Tarefas do lead**: clicar numa tarefa abre o detalhe completo em Tarefas; o voltar do navegador refaz o caminho (painel do lead reabre)
- `updateTask` aceita `null` para limpar lead/contato e valida a org do vínculo
- 369 testes verdes · E2E vivo validado (ida e volta tarefa→lead→conversa)

## [0.43.0] - 2026-08-14

### Gestor de tarefas completo — projetos, kanban, etiquetas, multi-responsável e notificações

- **Projetos/listas de tarefas** (`taskProjects`) com kanban por colunas customizáveis (`taskColumns`, coluna de conclusão, WIP limit informativo, 3 colunas padrão ao criar: "A fazer", "Em andamento", "Concluído") e ordenação manual dos cards por drag-and-drop
- **Etiquetas org-wide com cor** (`taskLabels`), substituindo o antigo campo livre `tags` como forma primária de categorizar
- **Múltiplos responsáveis por tarefa** (`assigneeIds`, humanos e IA) — `assignedTo` continua espelhando o primeiro responsável para compatibilidade
- **Subtarefas reais** (`parentTaskId` promovido a hierarquia de verdade, com progresso agregado) e **dependências informativas** (`blockedBy` — não bloqueia conclusão, só avisa na UI); linhagem de recorrência passou a usar `recurrenceSourceId`
- **Lembrete antecipado** configurável por tarefa (`reminderMinutesBefore`) além do aviso no vencimento, com e-mail `taskDueSoon`
- **Menções `@` em comentários de tarefa** agora notificam de verdade — in-app e e-mail `taskCommentMention`
- **Notificações in-app** — sino no cabeçalho (tabela `notifications`), cobrindo atribuição, menção, lembrete antecipado e atraso
- **Busca full-text de tarefas na UI** (antes só client-side por título), **filtros salvos** (`savedViews` para `entityType: "tasks"`) e deep-link `/app/tarefas?task=<id>`
- **Webhooks novos**: `task.moved`, `task.due_soon`, `task_project.created/updated/archived/deleted`, `task_label.created/updated/deleted`
- Migração `tasks:migrateTasksP1` (linhagem de recorrência existente movida de `parentTaskId` para `recurrenceSourceId`, backfill de `assigneeIds`) e fix de `updateTask` para gravar `completedAt` corretamente
- 348 testes verdes (26 arquivos) · lint completo · E2E vivo validado

## [0.37.0] - 2026-07-28

### IA v4.2 — Ativação em 1 fluxo + atendente que preenche o CRM

- **Wizard de ativação única**: liga a IA, registra LGPD + aceite de risco do bridge e cria o atendente numa tela só (`activateOneFlow`, mesma auditoria do caminho em passos); CTA no Painel quando a IA está desligada
- **Atendente nasce 24h** (sem horário) — em modo sugestão nada sai sem revisão; o aviso de horário migrou para o toggle de autopilot
- **Fim do skip silencioso**: elegibilidade reprovada deixa rastro e o inbox mostra "IA em espera: <motivo>" / "IA preparando resposta…" (`getConversationAiState`)
- **Captura de dados pela IA**: tools `updateThisContact` (nome/e-mail) e `updateThisLeadInfo` (título/valor/temperatura + custom fields com whitelist `captureFields` validada por tipo/opções no servidor)
- **Ações aprováveis no rascunho**: as ações propostas viram checkboxes com rótulo humano; aprovar envia o texto E executa as marcadas pelo mesmo executor gated do autopilot (`acceptAiDraft` + `actionIndexes`; resultados em `appliedActions`)
- **Descoberta do lead**: inbox mostra funil→estágio com "Ver no funil" (deep-link `?board=`), pipeline lembra o último board por org, card do atendente mostra onde os leads novos caem
- 270 testes verdes (20 arquivos) · lint completo

## [0.36.0] - 2026-07-26

### AI Agent Config — Copiloto in-app + Atendente WhatsApp (opt-in total)

Dois produtos de IA nativos num runtime LLM provider-agnostic (OpenAI-compatible; default OpenCode Go, fallback OpenRouter implementado e inativo sem key). Tudo opt-in por organização: `aiConfig.enabled` nasce `false` e a ativação exige aceite LGPD.

- **Copiloto** — chat SSE autenticado que age COMO o usuário logado (RBAC dele, auditoria `via:"copilot"`); tools de leitura/escrita; ações destrutivas via confirmação two-phase
- **Atendente WhatsApp** — fila com debounce/coalescing, lock OCC por conversa e commit transacional que re-checa 11 condições de elegibilidade (TOCTOU); modo sugestão default (rascunho revisado no inbox); autopilot com gate server-side (10+ sugestões revisadas, 60%+ aceitação)
- **Segurança em 4 camadas** — `assertAgentCan` (RBAC+org), escopo por registro, TOOL_DENYLIST com teste de build, envelope de dado não-confiável
- **Bridge opt-in** — atendente atua em canais não-oficiais SOMENTE com aceite de risco org-level (`bridgeAiAck`), re-checado no commit (revogar aborta runs em voo)
- **Fila de envio anti-ban (todos os envios WhatsApp)** — pacing em dois níveis: cursor por conversa (pair rate Meta 6,5s) + cursor por número (`channelPacing`; Meta 1–3s, bridge reativo 4–10s / frio 8–15s com jitter); typing simulado no bridge para envios de IA/agendados; retry com backoff oficial 4^X (131056/130429/80007); erro 131048 (spam-flag) congela o canal 30min + alerta
- **Toggles separados** Copiloto × Atendente sob o mestre
- **Regras de pipeline do atendente** — board/estágio inicial no roteamento inbound, avanço determinístico por qualificação BANT, `allowMoveStages` com enforcement server-side, regras de funil em linguagem natural no prompt
- **Config/UX** — Configurações → IA: ativação com modal LGPD, atendente 1-toque com personas por indústria, simulador sandbox, medidor de uso/custo, budget mensal, seletor de modelos com selo ZDR/residência, BYO key cifrada
- 257 testes verdes (18 arquivos) · lint completo · E2E browser 10/10

## [0.35.0] - 2026-07-24

### Lista de Leads + Operações em Massa + Arquivamento

- Visão de lista dos leads (alternável com o kanban) com ordenação e seleção múltipla
- Barra de ações em massa: mover estágio, atribuir, etiquetar, arquivar
- Arquivamento de leads fora do fluxo padrão
- Form-builder page legada removida

## [0.29.0 – 0.34.0] - 2026-07-19

### Canal WhatsApp (Cloud API + Bridge) + Upgrade do Inbox

- **WhatsApp oficial (Meta Cloud API)** — configs por organização com credenciais cifradas, ingress multi-tenant (`/webhooks/whatsapp` roteado por `phoneNumberId`), janela de 24h com templates, painel de saúde do canal
- **WhatsApp bridge (não-oficial, opt-in)** — gateway wuzapi self-hosted (whatsmeow), pareamento por QR, ingress HMAC-SHA256, mídia bidirecional, presença de digitação e recibos nos dois sentidos; aceite de risco obrigatório
- **Inbox** — transcrição de notas de voz via Whisper self-hosted (busca inclui transcrições), busca full-text de mensagens, respostas rápidas (`/`), mensagens agendadas com contagem regressiva, etiquetas + arquivamento com ações em massa, reações/replies/encaminhamento

## [0.26.0] - 2026-03-01

### Full UTM Capture + Native A/B Testing for Forms

Two major upgrades: fix the UTM capture bug and extend to all 5 standard params with cross-session persistence, and build a complete native A/B testing system — a competitive differentiator since Typeform, Jotform, HubSpot, and Tally all lack it.

#### Feature 1: URL Parameter Prefill + Auto UTM Capture

Fixes a backend bug where body-sent UTM values were silently dropped (only `Referer` header parsing worked). Adds `utm_content` and `utm_term` support. Implements cross-page UTM persistence via sessionStorage + 30-day cookie. Forwards parent-page UTMs to embedded iframes automatically.

- **`convex/schema.ts`** — Added `utmContent`, `utmTerm` to `formSubmissions` and `formPartials` tables
- **`convex/router.ts`** — Fixed UTM bug: body values now take priority over referrer-parsed ones in both submit and partial endpoints. All 5 UTM params passed through to processing functions
- **`convex/formSubmissions.ts`** — `internalProcessSubmission` accepts and stores `utmContent`, `utmTerm` in all 3 insert paths (spam, error, success)
- **`convex/formPartials.ts`** — `internalSavePartial` accepts and stores `utmContent`, `utmTerm`
- **`src/lib/utmPersistence.ts`** (new) — UTM resolution cascade: URL params → sessionStorage → 30-day first-party cookie. `resolveUtmParams()` + `persistUtm()` exports
- **`src/pages/PublicFormPage.tsx`** — Uses `resolveUtmParams` instead of raw `searchParams.get()`, sends all 5 UTM params in submit payload
- **`src/embed/loader.ts`** — Forwards parent page's `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` to iframe src
- **`convex/embedScript.ts`** — Rebuilt with UTM forwarding logic

#### Feature 2: UTM Analytics Enhancement

- **`convex/formSubmissions.ts`** — `getFormAnalytics` now returns breakdowns for all 5 UTM dimensions (`utmSources`, `utmMediums`, `utmCampaigns`, `utmContents`, `utmTerms`) using shared `buildUtmBreakdown` helper
- **`src/components/forms/FormAnalyticsPage.tsx`** — Replaced single UTM source table with tabbed section: Fonte | Midia | Campanha | Conteudo | Termo. Each tab shows bar-chart breakdown with count badges

#### Feature 3: Native A/B Testing

Complete A/B testing system built from scratch. Deterministic variant assignment via MurmurHash3, Bayesian statistics with Monte Carlo simulation for statistical significance.

- **`convex/schema.ts`** — 2 new tables: `formExperiments` (status lifecycle: draft → running → paused → concluded), `formExperimentVariants` (traffic weights in basis points, view/conversion counters). Added `experimentId`, `variantId`, `visitorId` to `formSubmissions` and `formPartials`
- **`convex/formExperiments.ts`** (new) — Full experiment backend:
  - Mutations: `createExperiment` (duplicates form for variant B, 50/50 split), `startExperiment`, `pauseExperiment`, `resumeExperiment`, `concludeExperiment` (records winner), `updateTrafficSplit` (validates sum=10000), `deleteExperiment`, `internalRecordView`, `internalRecordConversion`
  - Queries: `getExperiment` (with Bayesian stats), `getExperimentByForm`, `listExperiments`, `internalGetActiveExperiment`
  - Bayesian stats: Beta-Binomial model, 10,000 Monte Carlo samples via xorshift32 PRNG, 95% credible intervals, probability of winning per variant
- **`convex/router.ts`** — GET `/api/v1/forms/public` returns experiment config (variants with keys/weights) alongside form data. New POST `/api/v1/forms/experiment/view` for view tracking. Submit endpoint passes `experimentId`/`variantId`/`visitorId` through
- **`convex/formSubmissions.ts`** — After successful submission with `variantId`, calls `internalRecordConversion` to increment variant counter
- **`src/lib/abTesting.ts`** (new) — MurmurHash3 (32-bit), `getVisitorId()` (localStorage-persisted), `selectVariant()` (hash-based bucketing into 0-10000 range)
- **`src/pages/PublicFormPage.tsx`** — After fetching form, checks for active experiment, selects variant deterministically, fetches variant form data if non-control, fires view tracking (fire-and-forget with keepalive), includes experiment data in submit payload
- **`src/components/forms/FormExperimentPage.tsx`** (new) — Experiment dashboard: status management (start/pause/resume), variant comparison table (visitors, conversions, rate, probability), visual probability bar, traffic split slider, winner declaration with ConfirmDialog
- **`src/components/forms/experiment/ExperimentSetupModal.tsx`** (new) — Modal for creating experiments: name input, hypothesis textarea, info card explaining variant B creation
- **`src/components/forms/FormBuilderPage.tsx`** — Experiment bar between header and content: shows "Criar Teste A/B" button or active experiment status/stats with link to dashboard
- **`src/components/forms/FormListPage.tsx`** — A/B badge (FlaskConical icon) on form cards with active experiments
- **`src/main.tsx`** — New route: `/app/formularios/:formId/experimento/:experimentId`

#### Files Created (5)

| File | Purpose |
|------|---------|
| `src/lib/utmPersistence.ts` | UTM resolution: URL → sessionStorage → cookie |
| `src/lib/abTesting.ts` | MurmurHash3, visitorId, deterministic variant selection |
| `convex/formExperiments.ts` | Experiment CRUD, variant management, Bayesian stats |
| `src/components/forms/FormExperimentPage.tsx` | A/B test dashboard page |
| `src/components/forms/experiment/ExperimentSetupModal.tsx` | Create experiment modal |

#### Files Modified (10)

| File | Changes |
|------|---------|
| `convex/schema.ts` | +`utmContent`/`utmTerm` on 2 tables, +`experimentId`/`variantId`/`visitorId` on 2 tables, +2 new tables |
| `convex/router.ts` | UTM body-priority bug fix, experiment in form GET, view tracking endpoint, experiment fields in submit |
| `convex/formSubmissions.ts` | UTM + experiment args, conversion tracking, 5-dimension UTM analytics |
| `convex/formPartials.ts` | UTM + experiment args |
| `convex/embedScript.ts` | Rebuilt with UTM forwarding |
| `src/pages/PublicFormPage.tsx` | UTM persistence, A/B variant routing, experiment submit data |
| `src/embed/loader.ts` | Forward parent UTMs to iframe |
| `src/components/forms/FormAnalyticsPage.tsx` | Tabbed 5-dimension UTM breakdown |
| `src/components/forms/FormBuilderPage.tsx` | Experiment bar with status/stats |
| `src/components/forms/FormListPage.tsx` | A/B badge on cards |
| `src/main.tsx` | Experiment route |

---

## [0.25.0] - 2026-03-01

### Partial Submission Recovery + Popup/Widget Embeds

Two Tier 1 features: recover data from the 67% of forms that are abandoned mid-fill, and embed forms as popups, slide-ins, and side tabs that convert 3-5x better than static iframes.

#### Feature 1: Partial Submission Recovery

Automatically captures field data as visitors fill out forms, even if they never submit. A cron job marks stale sessions as abandoned, and successful submissions convert the partial record.

- **`convex/schema.ts`** — New `formPartials` table (sessionId, status, data, completedFieldIds, completionPercent, 5 indexes), `sessionId` on `formSubmissions`, `partialCaptureEnabled` in form settings
- **`convex/formPartials.ts`** (new) — `internalSavePartial` (upsert with 2s server-side throttle), `internalMarkConverted`, `internalMarkAbandoned` (15-min threshold + `form.abandoned` webhook), `getFormPartials`, `getPartialStats`
- **`convex/crons.ts`** — 10-minute cron for abandoned partial detection
- **`convex/formSubmissions.ts`** — `internalProcessSubmission` accepts `sessionId`, stores on record, calls `internalMarkConverted` on success
- **`convex/forms.ts`** — `deleteForm` deletes related `formPartials`
- **`convex/router.ts`** — `POST /api/v1/forms/public/partial` (public, handles `sendBeacon` text/plain), `sessionId` passed through submit endpoint, `partialCaptureEnabled` in GET response
- **`src/components/forms/renderer/usePartialCapture.ts`** (new) — Client hook: `sessionId` via `crypto.randomUUID()` persisted in `sessionStorage`, debounced save (2s), `navigator.sendBeacon` on `beforeunload`, periodic save (45s), immediate save on step change
- **`src/components/forms/renderer/FormRenderer.tsx`** — Integrates `usePartialCapture` hook, LGPD transparency notice, `onBlur` callback for partial tracking
- **`src/components/forms/renderer/FormField.tsx`** — `onBlur` prop added to all input types (text, email, phone, number, date, url, select, textarea, checkbox, radio)
- **`src/components/forms/FormSubmissionsPage.tsx`** — "Parciais" tab with stats bar (total, abandoned, converted, conversion rate), status filter tabs, progress bar per partial, expandable data preview, mobile cards
- **`src/components/forms/builder/FormSettingsPanel.tsx`** — "Captura parcial" toggle section
- **`src/pages/PublicFormPage.tsx`** — Passes `formSlug`, `siteUrl`, `onSessionId` to `FormRenderer`, includes `sessionId` in submit request body

#### Feature 2: PostMessage Protocol (Embed Bridge)

- **`src/pages/PublicFormPage.tsx`** — Detects `?embed=1` query param for embed mode (minimal wrapper, no min-height), `ResizeObserver` → `hnbcrm:resize`, posts `hnbcrm:ready` and `hnbcrm:submitted`, listens for `hnbcrm:prefill` from parent

#### Feature 3: Popup/Widget Embed System

Lightweight vanilla JS loader (2.63 KB gzipped) that external sites include via a single `<script>` tag. Zero dependencies.

- **`src/embed/loader.ts`** (new) — IIFE reading `data-*` attributes from its own script tag. 4 display modes: **inline** (auto-height iframe in container), **popup** (overlay + centered dialog, fade animation), **slidein** (fixed bottom-right panel, slide-up), **sidetab** (persistent edge tab + expandable panel). 4 triggers: **click** (`[data-hnbcrm-open]` elements), **delay** (configurable seconds), **scroll** (percentage threshold), **exit_intent** (desktop mouseleave + mobile swipe detection). Suppression via `localStorage` with configurable days. PostMessage handling for resize/ready/submitted. All CSS injected via `<style>`, `hnbcrm-` prefixed classes. Closes on Escape key and overlay click.
- **`vite.embed.config.ts`** (new) — Separate Vite config: lib mode, IIFE format, esbuild minification, `publicDir: false`
- **`convex/embedScript.ts`** (new) — Exports embed loader as string constant for HTTP serving
- **`convex/router.ts`** — `GET /api/v1/embed.js` serves script with 24h cache + CORS
- **`package.json`** — `build:embed` script

#### Feature 4: Embed Configuration UI

- **`src/components/forms/builder/EmbedConfigPanel.tsx`** (new) — Mode selector (4 visual cards), trigger selector (popup/slidein), trigger-specific inputs (delay seconds, scroll %), suppression days, tab label + position (sidetab), live-updating code snippet with copy button
- **`src/components/forms/builder/PublishDialog.tsx`** — Rewritten with tabbed interface: "Status" tab (existing publish/unpublish flow) + "Incorporacao" tab (embed configuration)

#### Files Created (6)

| File | Purpose |
|------|---------|
| `convex/formPartials.ts` | Partial submission CRUD + cron handler |
| `convex/embedScript.ts` | Embed loader JS content for HTTP serving |
| `src/components/forms/renderer/usePartialCapture.ts` | Client-side partial capture hook |
| `src/components/forms/builder/EmbedConfigPanel.tsx` | Embed config UI panel |
| `src/embed/loader.ts` | Standalone embed loader (vanilla TS, 2.63 KB gzipped) |
| `vite.embed.config.ts` | Vite build config for embed script |

#### Files Modified (12)

| File | Changes |
|------|---------|
| `convex/schema.ts` | `formPartials` table, `sessionId` on submissions, `partialCaptureEnabled` setting |
| `convex/router.ts` | `POST /partial`, `GET /embed.js` endpoints, `sessionId` in submit, `partialCaptureEnabled` in GET |
| `convex/formSubmissions.ts` | `sessionId` arg + storage, `internalMarkConverted` call |
| `convex/forms.ts` | Partials cleanup on form deletion |
| `convex/crons.ts` | Abandonment detection cron (10 min) |
| `src/pages/PublicFormPage.tsx` | PostMessage protocol, embed mode, partial capture integration |
| `src/components/forms/renderer/FormRenderer.tsx` | `usePartialCapture` hook, LGPD notice, `onBlur` wiring |
| `src/components/forms/renderer/FormField.tsx` | `onBlur` prop on all input types |
| `src/components/forms/builder/PublishDialog.tsx` | Tabbed UI (Status + Incorporacao) |
| `src/components/forms/builder/FormSettingsPanel.tsx` | Partial capture toggle |
| `src/components/forms/builder/types.ts` | `partialCaptureEnabled` in FormSettings |
| `package.json` | `build:embed` script |

---

## [0.24.0] - 2026-03-01

### Form Builder v2 — 7 Major Upgrades

Complete overhaul of the form builder with submission management, 6 new field types, conditional logic, multi-step forms, analytics dashboard, server-side validation, and post-submission experience.

#### Phase 1: Submission Management View

- **`FormSubmissionsPage.tsx`** (new) — Paginated table with status filter tabs (Todas/Processadas/Spam/Erros), expandable rows showing all field values, desktop table + mobile card layout, CSV export with UTF-8 BOM
- **`formSubmissions.ts`** — Added `getFormSubmissionsPaginated` query using cursor-based pagination (`paginationOptsValidator`) with optional status filter via `by_form_and_status` index
- **`formSubmissions.ts`** — Added `getFormAnalytics` query returning daily breakdown, UTM source analysis, spam rate
- **`schema.ts`** — Added `by_form_and_status` index to `formSubmissions` table
- **`main.tsx`** — Route `/app/formularios/:formId/submissoes`
- **`FormListPage.tsx`** — Added "Ver submissoes" and "Analytics" quick links per form card

#### Phase 2: Additional Field Types (6 new)

Expanded from 8 to 14 field types: `radio`, `url`, `hidden`, `heading`, `divider`, `rating`.

- **`schema.ts`** — Expanded field type union with 6 new literals
- **`convex/lib/formFieldTypes.ts`** (new) — Shared `LAYOUT_FIELD_TYPES` and `OPTIONS_FIELD_TYPES` constants
- **`builder/types.ts`** — Rewritten with `FieldType` union, `ConditionalLogic`, `FormStep`, expanded `FormSettings`
- **`builder/FieldPalette.tsx`** — Split into "Campos de Entrada" (12 types) and "Layout" (2 types) sections
- **`builder/FieldCard.tsx`** — Extended icon/label maps for 6 new types
- **`builder/FieldConfigPanel.tsx`** — Per-type config: hidden (valor fixo), heading (titulo text), divider (visual-only message), rating (simplified), radio (reuses options editor)
- **`renderer/FormField.tsx`** — Rewritten with renderers for all 14 types including `RatingInput` (clickable stars with hover state), radio fieldset, url input, hidden input, heading `<h3>`, divider `<hr>`
- **`FormBuilderPage.tsx`** — Updated `DEFAULT_LABELS` and `createNewField()` for new types

#### Phase 3: Conditional Logic / Field Visibility Rules

Show/hide fields based on other field values with AND/OR logic and 8 operators.

- **`schema.ts`** — Added optional `conditionalLogic` object to field definition: `action` (show/hide), `logic` (all/any), `conditions[]` with `fieldId`, `operator` (equals, not_equals, contains, not_contains, is_empty, is_not_empty, greater_than, less_than), `value`
- **`builder/ConditionalLogicEditor.tsx`** (new) — Toggle + condition rows UI with field/operator/value selectors, SegmentControl for action/logic, filters out current field and layout fields
- **`builder/FieldConfigPanel.tsx`** — Integrated ConditionalLogicEditor section, added `allFields` prop
- **`renderer/FormRenderer.tsx`** — `evaluateFieldVisibility()` callback; hidden fields get `display: none`; excluded from submit payload
- **`formSubmissions.ts`** — Server-side `evaluateFieldVisibilityServer()` mirrors client logic; only visible fields mapped to CRM

#### Phase 4: Multi-Step Forms

Step grouping with progress bar, per-step validation, and backward-compatible design.

- **`schema.ts`** — Added optional `steps` array to forms table: `{ id, title, description?, fieldIds[] }`
- **`builder/StepManager.tsx`** (new) — Enable toggle, step cards with field assignment (pill-based add/remove), reorder, add/delete, unassigned fields warning
- **`FormBuilderPage.tsx`** — "Etapas" tab in editor, `steps` state with dirty tracking, save/publish includes steps
- **`renderer/FormRenderer.tsx`** — Multi-step rendering: one step at a time, Anterior/Proximo/Enviar buttons, `StepProgressBar` component, per-step validation
- **`forms.ts`** — `publishForm` validates every field assigned to exactly one step; `updateForm`/`duplicateForm` include steps
- **`router.ts`** — Public form GET includes `steps` in response

#### Phase 5: Form Analytics Dashboard

- **`FormAnalyticsPage.tsx`** (new) — Summary cards (total, 7d, 30d, spam rate), inline SVG sparkline chart (polyline + gradient fill), status breakdown with semantic badges, UTM source table with horizontal bar chart
- **`main.tsx`** — Route `/app/formularios/:formId/analytics`

#### Phase 6: Server-Side Validation + Duplicate Prevention

- **`formSubmissions.ts`** — `validateSubmissionData()` helper mirroring client validation (required, email regex, url, rating, min/max, pattern); called in `internalProcessSubmission`; invalid submissions stored as `processingStatus: "error"`
- **`formSubmissions.ts`** — `hashSubmissionData()` for duplicate detection; queries recent submissions (60s window); rejects if fingerprint matches
- **`router.ts`** — Returns `422` for validation errors, `409` for duplicates with structured JSON responses

#### Phase 7: Custom Thank You Page + Confirmation Email

- **`schema.ts`** — Expanded `settings`: `successTitle`, `successSubtitle`, `successCta` (label + url), `confirmationEmail` (enabled, subject, body, replyTo)
- **`builder/FormSettingsPanel.tsx`** — "Pagina de sucesso" section (title/subtitle with `{variable}` hint, CTA button fields) + "Email de confirmacao" section (toggle, subject, body textarea, reply-to)
- **`renderer/FormSuccess.tsx`** — Rewritten with `replaceVariables()` for `{field}` template support, optional CTA button, fallback to simple message
- **`email.ts`** — Added `sendConfirmationEmail` internal mutation using Resend component
- **`emailTemplates.ts`** — Added `buildFormConfirmationTemplate()` with variable replacement + "formConfirmation" dispatcher case
- **`router.ts`** — Public form GET includes `successTitle`, `successSubtitle`, `successCta`

#### Files Created (5)

| File | Purpose |
|------|---------|
| `convex/lib/formFieldTypes.ts` | Shared constants for layout/options field types |
| `src/components/forms/FormSubmissionsPage.tsx` | Paginated submissions table with filters + CSV export |
| `src/components/forms/FormAnalyticsPage.tsx` | Analytics dashboard with sparkline + UTM breakdown |
| `src/components/forms/builder/ConditionalLogicEditor.tsx` | Conditional logic rule editor |
| `src/components/forms/builder/StepManager.tsx` | Multi-step form manager |

#### Files Modified (18)

| File | Changes |
|------|---------|
| `convex/schema.ts` | 6 new field types, conditionalLogic, steps, expanded settings, new index |
| `convex/formSubmissions.ts` | Paginated query, analytics, server validation, dedup, conditional logic eval, confirmation email |
| `convex/forms.ts` | Step validation in publish, steps in update/duplicate, layout field filtering |
| `convex/router.ts` | Steps + success settings in GET, 422/409 responses in submit |
| `convex/email.ts` | `sendConfirmationEmail` internal mutation |
| `convex/emailTemplates.ts` | `buildFormConfirmationTemplate` + dispatcher case |
| `src/main.tsx` | 2 new lazy routes (submissions, analytics) |
| `src/components/forms/FormBuilderPage.tsx` | Steps state, StepManager tab, allFields to config panel |
| `src/components/forms/FormListPage.tsx` | Quick links (submissions, analytics) |
| `src/components/forms/builder/types.ts` | FieldType union, ConditionalLogic, FormStep, expanded FormSettings |
| `src/components/forms/builder/FieldPalette.tsx` | Grouped sections, 6 new field buttons |
| `src/components/forms/builder/FieldCard.tsx` | 6 new icon/label entries |
| `src/components/forms/builder/FieldConfigPanel.tsx` | Per-type configs, ConditionalLogicEditor integration |
| `src/components/forms/builder/FormSettingsPanel.tsx` | Success page + confirmation email settings |
| `src/components/forms/renderer/FormField.tsx` | 6 new field renderers (rating, radio, url, hidden, heading, divider) |
| `src/components/forms/renderer/FormRenderer.tsx` | Conditional logic, multi-step, new field types, error handling |
| `src/components/forms/renderer/FormSuccess.tsx` | Variable replacement, CTA button |

---

## [0.23.0] - 2026-03-01

### Landing Page & Developer Portal — GitHub + Open-Source Overhaul

GitHub presence, open-source credibility, and community links added across landing page and developer portal. Shared footer, extracted hook, and section reorder for better conversion flow.

#### New Files

- **`src/hooks/useInView.ts`** — Extracted shared `useInView` IntersectionObserver hook (was inline in LandingPage)
- **`src/components/landing/OpenSourceSection.tsx`** — Replaces SocialProofBar with open-source credibility section: MIT License badge, 3 stat cards (v0.22.0, 44+ MCP tools, TypeScript 99%), tech stack badges (React, Convex, TailwindCSS, TypeScript), centered GitHub CTA
- **`src/components/landing/Footer.tsx`** — Shared 4-column footer used by both LandingPage and DevelopersPage: Brand column, Produto (Funcionalidades, Precos, Roadmap, Entrar), Desenvolvedores (Docs, Playground, MCP, Agent Skills), Comunidade (GitHub, npm, Contribuir, Seguranca). Copyright 2026 + MIT License link

#### Landing Page (`src/components/LandingPage.tsx`)

- **Header** — Added GitHub icon link (lucide-react `Github`) before Developers/Entrar nav items
- **Hero CTAs** — Replaced "Ver Funcionalidades" scroll button with "Ver no GitHub" external link with Github icon
- **Section reorder** — `OpenSourceSection → Features → Developer → HowItWorks → ComingSoon → Pricing → CTA` (HowItWorks moved before ComingSoon for better conversion flow)
- **DeveloperSection** — Added 5th card "Codigo Aberto" linking to GitHub repo; grid updated to `lg:grid-cols-5`; external link handling for non-internal routes
- **CTASection** — Added "ou explore o codigo no GitHub" soft text link below primary CTA button
- **Footer** — Replaced inline footer with shared `<Footer />` component
- **Cleanup** — Removed `SocialProofBar` function, inline `useInView` hook, unused imports (`Sparkles`, `TrendingUp`, `Zap as Lightning`)

#### Developer Portal (`src/pages/DevelopersPage.tsx`)

- **Header** — Added GitHub icon link before "Voltar" button
- **Desktop sidebar** — Added GitHub external link at bottom with divider separator
- **Hero section** — Added "Open Source — MIT License" badge linking to GitHub and "npm: hnbcrm-mcp" linking to npmjs.com
- **Quick Start** — Added self-host card before existing steps: `git clone`, `npm install`, `npm run dev` in CodeBlock
- **Footer** — Replaced inline footer with shared `<Footer />` component

#### Links

- All GitHub links → `github.com/ericmil87/hnbcrm` (new tab)
- All npm links → `npmjs.com/package/hnbcrm-mcp` (new tab)
- Copyright updated from 2025 to 2026

---

## [0.22.0] - 2026-02-19

### Form Builder — WYSIWYG Editor, Public Forms & Embeds

Complete embeddable form system: visual form builder with drag-and-drop fields, customizable themes, CRM field mapping, public form URLs, honeypot spam protection, and iframe/script embed codes.

#### Schema — 2 New Tables (`convex/schema.ts`)

- **`forms` table** — Form definitions with embedded field array, theme config, lead creation settings, assignment modes
  - **8 field types**: text, email, phone, number, select, textarea, checkbox, date
  - **CRM mapping**: Each field optionally maps to a contact or lead entity field
  - **Theme object**: primaryColor, backgroundColor, textColor, borderRadius, showBranding
  - **Settings object**: submitButtonText, successMessage, redirectUrl, leadTitle template, boardId/stageId/sourceId, assignmentMode (none/specific/round_robin), defaultPriority, defaultTemperature, tags, honeypotEnabled, submissionLimit, notifyOnSubmission, notifyMemberIds
  - **4 indexes**: `by_organization`, `by_organization_and_status`, `by_slug`, `by_organization_and_slug`
- **`formSubmissions` table** — Submission data with lead/contact linkage, UTM tracking, spam detection
  - **Processing statuses**: processed, spam, error
  - **3 indexes**: `by_form`, `by_form_and_created`, `by_organization_and_created`

#### Backend — `convex/forms.ts` (10 functions)

- **Queries**: `getForms`, `getForm`, `checkSlugAvailability`, `internalGetPublishedForm`
- **Mutations**: `createForm` (with default fields + auto-slug), `updateForm`, `publishForm`, `unpublishForm`, `archiveForm`, `deleteForm` (cascade deletes submissions), `duplicateForm`
- All mutations include audit logging and webhook triggers

#### Backend — `convex/formSubmissions.ts` (3 functions)

- **`internalProcessSubmission`** — Processes public submission: validates honeypot, extracts CRM-mapped fields, finds/creates contact, creates lead (with assignment mode logic), stores submission, logs activity/audit, triggers webhooks, sends email notifications
- **`getFormSubmissions`** — Paginated submission list per form
- **`getFormStats`** — Submission analytics: total, processed, spam, error, last 7d, last 30d

#### HTTP API — 2 Public Endpoints (`convex/router.ts`)

- **`GET /api/v1/forms/public?slug=xxx`** — Fetch published form by slug (no auth required, returns sanitized fields/theme/settings)
- **`POST /api/v1/forms/public/submit`** — Submit form data (no auth, body: `{ slug, data, _honeypot }`), returns `{ success, leadId, contactId }`
- CORS preflight routes for both endpoints

#### Frontend — 14 New Components (`src/components/forms/`)

**Builder components** (`builder/`):
- **FieldPalette.tsx** — Sidebar palette with 8 draggable field types
- **FieldCanvas.tsx** — Drag-and-drop canvas for arranging form fields
- **FieldCard.tsx** — Individual field card in the canvas (draggable, click to configure)
- **FieldConfigPanel.tsx** — Property editor for selected field (label, placeholder, required, validation, width)
- **CrmMappingSelect.tsx** — Contact/lead field mapping selector
- **FormSettingsPanel.tsx** — Lead creation settings (title template, board, stage, source, assignment, priority, temperature, tags)
- **ThemePanel.tsx** — Visual theme editor (colors, border radius, branding toggle) with live preview
- **PublishDialog.tsx** — Publish confirmation with shareable URL, iframe embed code, and script embed code
- **types.ts** — Shared TypeScript types for the builder

**Renderer components** (`renderer/`):
- **FormRenderer.tsx** — Renders form from field definitions with validation and submission
- **FormField.tsx** — Individual field renderer (8 types) with error states
- **FormSuccess.tsx** — Post-submission success screen with custom message

**Page components**:
- **FormListPage.tsx** — Form management list with status badges, submission counts, quick actions (route: `/app/formularios`)
- **FormBuilderPage.tsx** — Full WYSIWYG form builder with tabbed panels (Fields, Settings, Theme), live preview, auto-save (route: `/app/formularios/:id`)

#### Public Form Page (`src/pages/PublicFormPage.tsx`)

- Standalone page at `/f/:slug` — fetches form via public HTTP endpoint, renders with FormRenderer
- No authentication required — accessible to anyone with the link
- Honeypot field for spam protection, UTM parameter tracking
- SEO meta tags via `<SEO />` component

#### Navigation

- New `/app/formularios` route in `src/lib/routes.ts`
- New `/app/formularios/:id` route for form builder
- New `/f/:slug` public route for form rendering
- "Formularios" tab added to Sidebar (desktop) and BottomTabBar (mobile)

#### Documentation Updates

- **`convex/CLAUDE.md`** — Added `forms.ts` and `formSubmissions.ts` to file layout table
- **`src/CLAUDE.md`** — Added `forms/` directory tree and `PublicFormPage.tsx` to component structure
- **`convex/llmsTxt.ts`** — Added Form and FormSubmission data models, public form endpoints
- **`README.md`** — Added "Embeddable Forms" to features list
- **`.claude/skills/hnbcrm/SKILL.md`** — Mentioned form submission workflow
- **`.claude/skills/hnbcrm/references/WORKFLOWS.md`** — Added Workflow 8: Form Submission
- **`.claude/skills/hnbcrm/references/API_REFERENCE.md`** — Added public form endpoints
- **`.claude/skills/hnbcrm/references/DATA_MODEL.md`** — Added Form and FormSubmission entities

---

## [0.21.0] - 2026-02-19

### Email Notification System — Resend Integration, Templates & Preferences

Complete transactional email system using `@convex-dev/resend` with 8 PT-BR templates, per-member opt-out preferences, daily digest cron, and full MCP/REST API integration.

#### Backend — Email Infrastructure

**`convex/email.ts`** — Central email module
- **Resend component instance** — `@convex-dev/resend` wrapper with `testMode: true` (dev safety) and event webhook handler
- **`dispatchNotification` internal mutation** — Single entry point for all email sends; checks recipient is human with email, checks opt-out preferences, builds template, sends via Resend
- **`sendDailyDigest` internal mutation** — Iterates all orgs, gathers 24h stats (new leads, completed tasks, pending handoffs, overdue tasks), sends digest to eligible members
- **`handleEmailEvent`** — Resend webhook handler for delivery status tracking

**`convex/emailTemplates.ts`** — 8 PT-BR dark-theme email templates
- **`invite`** — Welcome email with temp credentials and CTA button
- **`handoffRequested`** — Handoff request with lead details and suggested actions
- **`handoffResolved`** — Handoff accepted/rejected notification with status color
- **`taskOverdue`** — Overdue task reminder with due date
- **`taskAssigned`** — New task assignment notification
- **`leadAssigned`** — Lead assignment with value and contact info
- **`newMessage`** — New inbound message with preview and channel label
- **`dailyDigest`** — 4-metric summary card (new leads, completed tasks, pending handoffs, overdue tasks)
- All templates use shared `baseTemplate` with HNBCRM branding (orange accent, dark card, pill CTA button)

**`convex/convex.config.ts`** — Convex component registration
- Registers `@convex-dev/resend` component for email delivery

#### Schema & Preferences (`convex/schema.ts`, `convex/notificationPreferences.ts`)

- **`notificationPreferences` table** — Per-member opt-out model (no row = all enabled)
- **8 boolean fields** — `invite`, `handoffRequested`, `handoffResolved`, `taskOverdue`, `taskAssigned`, `leadAssigned`, `newMessage`, `dailyDigest`
- **3 indexes** — `by_organization`, `by_organization_and_member`, `by_member`
- **Public queries/mutations** — `getMyPreferences`, `updateMyPreferences` (upsert), `getMemberPreferences` (admin)
- **Internal functions** — `shouldNotify`, `internalGetPreferences`, `internalUpsertPreferences`

#### Email Triggers Wired (4 backend files, 10 call sites)

- **`handoffs.ts`** — `requestHandoff` → `handoffRequested` to target member; `acceptHandoff`/`rejectHandoff` → `handoffResolved` to requester (both public + internal variants)
- **`leads.ts`** — `assignLead` → `leadAssigned` to assignee (both public + internal)
- **`tasks.ts`** — `createTask`/`assignTask` → `taskAssigned` to assignee; `processOverdueReminders` → `taskOverdue` to assignee (both public + internal)
- **`nodeActions.ts`** — `inviteHumanMember` → `invite` email with org name, credentials, and login URL

#### Cron Job (`convex/crons.ts`)

- **Daily digest** — `sendDailyDigest` scheduled at 11:00 UTC (08:00 BRT) via `crons.daily()`

#### HTTP API (`convex/router.ts`)

- **`GET /api/v1/notifications/preferences`** — Get notification preferences for authenticated API key's team member
- **`PUT /api/v1/notifications/preferences`** — Update notification preferences (partial update, upsert)
- **`POST /api/v1/webhooks/resend`** — Resend email delivery webhook endpoint (authenticated via RESEND_WEBHOOK_SECRET)
- CORS preflight routes added for both new paths

#### MCP Server — Notification Tools (`mcp-server/src/tools/notifications.ts`)

- **`crm_get_notification_preferences`** — Get current agent's email notification preferences
- **`crm_update_notification_preferences`** — Update preferences (e.g., disable `dailyDigest`)
- **`HnbCrmClient.put()` method** — Added PUT support to MCP client
- Tool count updated: 44 → **46 tools across 9 categories**

#### Frontend — Notification Preferences (`src/components/notifications/NotificationPreferences.tsx`)

- **NotificationsSection** — Settings tab with toggle switches for each notification type
- Integrated into `Settings.tsx` as "Notificacoes" section tab

#### Documentation Updates

- **`CLAUDE.md`** — Added Email/Notifications section with env vars, domain config, dispatch pattern
- **`convex/CLAUDE.md`** — Added `email.ts`, `emailTemplates.ts`, `convex.config.ts`, `notificationPreferences.ts` to file layout; added email dispatch to mutation side-effects checklist
- **`src/CLAUDE.md`** — Added `notifications/NotificationPreferences.tsx` to component tree
- **`README.md`** — Added full "Email Setup (Resend)" section with domain config, env vars, webhook setup, test mode, and architecture overview
- **`convex/llmsTxt.ts`** — Added `notificationPreferences` data model, notification preference endpoints, event type reference table; updated MCP tool count to 46
- **`.claude/skills/hnbcrm/SKILL.md`** — Added "Email Notifications" section with MCP tool references
- **`.claude/skills/hnbcrm/references/API_REFERENCE.md`** — Added notification tools mapping
- **`.claude/skills/hnbcrm/references/DATA_MODEL.md`** — Added notification preferences entity and `Notification Event Type` enum
- **`.claude/skills/hnbcrm/references/WORKFLOWS.md`** — Added workflow 7: Email Notifications
- **`mcp-server/README.md`** — Added Notifications category (2 tools), updated totals to 46 tools / 9 categories

#### Dependencies Added

- `@convex-dev/resend` ^0.2.3 — Convex component for Resend email delivery
- `convex-helpers` ^0.1.112 — Convex utility helpers (peer dep)

#### Docs Housekeeping

- **Archived** — `docs/GOING-PUBLIC.md` and `docs/OPTIMIZATION-RESULTS.md` moved to `docs/archive/`
- **New** — `docs/PRODUCTION-DEPLOYMENT-PLAN.md` — Production deployment checklist

---

## [0.20.0] - 2026-02-19

### MCP Server Published to npm + OpenClaw Integration

Published the `hnbcrm-mcp` package to npm for one-command installation (`npx hnbcrm-mcp`). Added dedicated OpenClaw setup docs and updated homepage/developer portal with corrected tool counts and OpenClaw integration highlights.

#### npm Publishing (`mcp-server/`)
- **Published `hnbcrm-mcp@0.1.0` to npm** — 44 MCP tools across 8 categories, 11.9 KB compressed
- **`package.json`** — Added `files` whitelist, `repository`, `homepage`, `bugs`, `author`, expanded `keywords` (15 terms including `openclaw`, `claude`, `cursor`, `modelcontextprotocol`)
- **`LICENSE`** — Created MIT license file (was declared but missing)
- **`README.md`** — Added npm badge, OpenClaw config section, missing Tasks (12 tools) and Calendar (6 tools) to Tools Reference, fixed total count to 44

#### Homepage (`src/components/LandingPage.tsx`)
- **REST API card** — Fixed "30 endpoints" → "44 endpoints"
- **MCP Server card** — Fixed "26 ferramentas" → "44 ferramentas", added OpenClaw to compatible platforms
- **Agent Skills card** — Added OpenClaw to compatible platforms list

#### Developer Portal (`src/pages/DevelopersPage.tsx`)
- **New "OpenClaw" section** — Dedicated nav entry + full section with setup guide (3 steps: npm install, MCP JSON config, optional skill copy) and 6-item capabilities list
- **MCP installation section** — Added npm link after the `npx` command
- **New imports** — `Bot` and `Check` icons from lucide-react

#### Agent Skill (`.claude/skills/hnbcrm/references/SETUP.md`)
- **Expanded OpenClaw section** — From 2 lines to full 3-step guide with MCP JSON config block and bootstrap sequence note

---

## [0.19.1] - 2026-02-17

### Post-Launch Public Repo Cleanup

Community health files, corrected URLs, and GitHub repository metadata for the public release at github.com/ericmil87/hnbcrm.

#### Documentation Fixes

- **README.md** — Version badge corrected to `0.19.0`; clone URL corrected from `hnbcrm/hnbcrm` → `ericmil87/hnbcrm`
- **CONTRIBUTING.md** — Clone URL corrected to `ericmil87/hnbcrm`

#### New Community Health Files

- **SECURITY.md** — Security policy: scope (auth, data isolation, API keys, webhooks), reporting email (`security@hnbcrm.com`), SLA (48h ack, 14-day critical patch), out-of-scope list
- **CODE_OF_CONDUCT.md** — Contributor Covenant 2.1 adapted; enforcement contact `conduct@hnbcrm.com`

#### GitHub Issue & PR Templates (`.github/`)

- **`.github/ISSUE_TEMPLATE/bug_report.md`** — Bug report template with steps to reproduce, expected/actual behavior, and environment table
- **`.github/ISSUE_TEMPLATE/feature_request.md`** — Feature request template with problem statement, proposed solution, alternatives, and context
- **`.github/PULL_REQUEST_TEMPLATE.md`** — PR template with change summary, type-of-change checklist, and project-specific lint/validator checklist

#### Repository Metadata

- **`.gitignore`** — Added 4 internal planning docs (`docs/EXPORT-IMPORT-PLAN.md`, `docs/FEATURE-ROADMAP-RESEARCH.md`, `docs/I18N-IMPLEMENTATION-PLAN.md`, `docs/MCP-PUBLISHING-PLAN.md`) to prevent accidental commits
- **GitHub topics** — Added via `gh repo edit`: `crm`, `ai`, `convex`, `react`, `typescript`, `mcp`

---

## [0.19.0] - 2026-02-17

### Onboarding — AI Agents, Currency/Timezone in Step 1, Pipeline Fix & Logo Polish

#### AI Agent Support in Team Invite Step (`src/components/onboarding/`)

**`WizardStep4TeamInvite.tsx`** — Full rewrite
- Each invite row has a leading type icon: `User` (brand-500) for humans, `Bot` (semantic-warning) for AI agents
- Human rows: email input + role select with brand-colored focus rings (unchanged UX)
- AI rows: name input + "IA" badge (warning color); no email or role needed
- Focus ring color matches member type: brand for human, warning for AI
- Two add buttons replace single "Adicionar outro": `+ Humano` (User icon) and `+ Agente IA` (Bot icon) — stacked on mobile, side-by-side on sm+
- Remove button shows spacer `<div className="w-8" />` when only 1 row remains (keeps layout stable)
- Single `update(index, patch)` helper replaces separate email/role handlers

**`OnboardingWizard.tsx`** — Four targeted changes
- `InviteRow` interface extended with `type: "human" | "ai"` and `name: string` fields
- Initial state updated: `{ type: "human", name: "", email: "", role: "agent" }`
- Defensive hydration on progress restore: fills missing `type`/`name` from persisted wizard data (backwards compatible with older sessions)
- Step 3→4 processes both types: AI members use name only (`role: "ai"`, `type: "ai"`); human members derive name from email if blank
- `inviteCount` on Step 5 uses type-aware filter (AI: name non-empty; human: email non-empty)

No backend changes — `createTeamMember` already accepts `type: "ai"` / `role: "ai"`.

#### Currency & Timezone Fields Moved to Step 1 (`src/components/onboarding/WizardStep1Welcome.tsx`)

- Added **Section 4 — Moeda principal**: visual card picker for BRL 🇧🇷, USD 🇺🇸, EUR 🇪🇺 — matching the interactive card pattern used for industry/goal/size
- Added **Section 5 — Fuso horário**: dropdown with 12 common timezones (Americas, Europe, Asia, UTC)
- Props extended: `currency`, `timezone`, `onCurrencyChange`, `onTimezoneChange`
- Selection persists into wizard state and is saved to org settings on completion

#### Save Timezone & Currency to Org on Wizard Complete (`convex/onboarding.ts`)

- `completeWizard` mutation now patches `organization.settings` with `timezone` and `currency` from wizard data
- Fetches existing org first to preserve `settings.aiConfig` (avoids clobbering existing AI configuration)

#### Pipeline Stage Insert Fix (`src/components/onboarding/WizardStep2Pipeline.tsx`)

- `handleAddStage`: new stage now inserts before the **first** closed (Won/Lost) stage instead of always at `length - 2`; falls back to appending if no closed stages exist

#### Logo Rendering Fix (`src/components/LandingPage.tsx`, `src/pages/DevelopersPage.tsx`, `src/pages/PlaygroundPage.tsx`)

- Added `object-contain` to all logo `<img>` elements to prevent distortion of the non-square (528×488) asset

#### Removed Stale Preload (`index.html`)

- Removed `<link rel="preload">` for unused `orange_icon_logo_transparent_bg_full-700x700.png`

#### Fix: Missing `@auth/core` Peer Dependency (`package.json`)

- Explicitly added `@auth/core: ^0.37.0` to `dependencies`
- Root cause: `.npmrc` sets `legacy-peer-deps=true` (required for react-helmet-async compatibility), which prevents npm from auto-installing peer dependencies — so `@auth/core` (a peer dep of `@convex-dev/auth`) was never installed, causing Convex bundler errors on every `convex dev` run

## [0.18.0] - 2026-02-17

### Bundle Optimization & SEO Enhancement

Major performance release achieving **77% bundle size reduction** and **Lighthouse Performance score improvement from 89 to 94**. Implements state-of-the-art 2026 optimization techniques with code splitting, lazy loading, multi-level compression, and comprehensive SEO.

#### Bundle Optimization

**Manual Chunking Strategy (`vite.config.ts`)**
- Split monolithic bundle into 4 vendor chunks + main bundle
- `react-vendor` (29.93 KB brotli) - React, ReactDOM, React Router
- `convex-vendor` (20.14 KB brotli) - Convex client + auth
- `utils-vendor` (15.13 KB brotli) - clsx, tailwind-merge, sonner
- `icons-vendor` (7.43 KB brotli) - Lucide React icons
- `index` main bundle (84.47 KB brotli) - App core + routing
- **Total initial load: 157 KB brotli** (down from ~1 MB baseline)

**Route-Level Lazy Loading (`src/main.tsx`)**
- All authenticated routes (`/app/*`) converted to `React.lazy()` dynamic imports
- 10 lazy-loaded route chunks (5-15 KB each) load on-demand
- Suspense boundaries with branded loading spinner fallback
- `LazyRoute` wrapper component for consistent loading UX
- **Result:** ~324 KB of code NOT loaded on first visit (~70% initial bundle reduction)

**Multi-Level Compression (`vite.config.ts`)**
- Gzip compression for universal browser support (~182 KB total)
- Brotli compression for modern browsers (~157 KB total, 10% better than gzip)
- Both formats generated at build time via `vite-plugin-compression`
- Server automatically selects best format based on browser support

**Bundle Visualization**
- `rollup-plugin-visualizer` generates interactive treemap at `dist/stats.html`
- Visualize chunk distribution, compression effectiveness, and dependency sizes
- Opens automatically after production builds

#### SEO Enhancement

**Dynamic Meta Tags (`src/components/SEO.tsx`)**
- Reusable `<SEO />` component using `react-helmet-async`
- Full meta tag coverage: title, description, keywords, author, robots, canonical
- Open Graph meta tags for rich social sharing (Facebook, LinkedIn)
- Twitter Card meta tags for Twitter/X preview cards
- Automatic `VITE_SITE_URL` environment variable support
- Integrated into all public pages: LandingPage, DevelopersPage, PlaygroundPage, AuthPage

**Structured Data (`src/components/StructuredData.tsx`)**
- JSON-LD structured data for rich search results
- `OrganizationStructuredData` component with SoftwareApplication schema
- Enables Google rich snippets and enhanced search listings

**Search Engine Optimization**
- `public/robots.txt` - Crawler directives (allow `/`, disallow `/app/` and `/entrar`)
- `public/sitemap.xml` - URL sitemap with priorities and change frequencies
- Preload hints in `index.html` for critical assets (logo, main.tsx)
- Preconnect hints for external domains (Google Fonts)
- `HelmetProvider` wrapper in `src/main.tsx` for SSR-ready meta tag management

#### Scroll Restoration

**React Router v7 Pattern (`src/components/layout/AuthLayout.tsx`, `src/components/layout/AppShell.tsx`)**
- `<ScrollRestoration />` component from React Router v7
- Window-level scrolling (removed nested scroll containers from AppShell)
- Automatic scroll position save/restore on navigation and page reloads
- Persists scroll state to sessionStorage
- Native browser-like back button UX

#### Image Optimization Infrastructure

**WebP Conversion Script (`scripts/convert-images.js`)**
- Node.js script using Sharp library for PNG → WebP conversion
- `npm run convert-images` command added to package.json
- Converts all PNG images in public folder with 85% quality
- Ready for manual image reference updates to .webp extensions

#### Performance Metrics

**Lighthouse Scores (Before → After)**
- **Performance:** 89 → 94 (+5.6%)
- **Accessibility:** - → 90
- **Best Practices:** - → 97
- **SEO:** - → 80

**Core Web Vitals**
- **First Contentful Paint (FCP):** 2.2s → 1.9s (-13.6%)
- **Largest Contentful Paint (LCP):** 3.5s → 3.3s (-5.7%)
- **Total Blocking Time (TBT):** - → 30ms (excellent)
- **Cumulative Layout Shift (CLS):** - → 0 (perfect)
- **Speed Index:** - → 1.9s (very good)

#### Business Impact

**User Experience**
- 77% smaller initial download (especially beneficial for mobile users)
- ~50% faster Time to Interactive (~4-5s → ~2s)
- Instant perceived performance on landing page
- Optimized caching (vendor chunks cached long-term)

**Estimated SEO & Conversion Improvements**
- +10-15% organic traffic (better Google ranking with Performance 94+)
- +5-8% conversion rate (faster load = more sign-ups)
- -20% bounce rate (< 2s load time threshold)

**Infrastructure Savings**
- -83% bandwidth per first-time visitor
- Lower CDN costs (less data transferred)
- Better cache hit rates (vendor chunks rarely change)

#### Dependencies Added

- `react-helmet-async` ^2.0.5 - Dynamic meta tag management
- `rollup-plugin-visualizer` ^6.0.5 (dev) - Bundle analysis
- `vite-plugin-compression` ^0.5.1 (dev) - Gzip/Brotli compression
- `sharp` ^0.34.5 (dev) - Image optimization

#### Configuration Files

- `.npmrc` - Added `legacy-peer-deps=true` for react-helmet-async compatibility
- `vite.config.ts` - Manual chunking, compression plugins, visualizer
- `index.html` - Preload hints, removed hardcoded meta tags (now managed by react-helmet-async)
- `.env.example` - Added `VITE_SITE_URL` for canonical URLs and OG tags

#### Documentation

- **`docs/OPTIMIZATION-RESULTS.md`** - Comprehensive 470-line performance analysis with screenshots, metrics, bundle breakdown, user journey analysis, and business impact estimates
- **`CLAUDE.md`** - Added `npm run convert-images` command, documented build optimizations and SEO patterns
- **`src/CLAUDE.md`** - Added SEO components to tree, documented lazy loading and scroll restoration patterns
- **`.claude/agents/frontend-specialist.md`** - Added SEO components to reusable list, extended workflow with SEO and lazy loading steps

#### Future Optimizations

Roadmap for continued performance improvements:
1. **Image Optimization** - Convert PNGs to WebP (script ready)
2. **Font Optimization** - Self-host fonts, add font-display: swap
3. **Further Code Splitting** - Dynamic imports for heavy modals/components
4. **PWA** - Service worker for offline support
5. **SEO Score Boost** - Improve from 80 to 90+ (more structured data)

## [0.17.1] - 2026-02-17

### Dashboard Enhancements — Activity, Events & Tasks Widgets

Improved dashboard with three new interactive widgets providing quick access to recent activity, upcoming events, and pending tasks.

#### Frontend — Dashboard Widgets (`src/components/`)
- **RecentActivityWidget.tsx** — Recent audit log activity with date/action filters (24h/7d/30d/all), expandable change diffs, actor avatars, entity icons
- **UpcomingEventsWidget.tsx** — Upcoming calendar events with time range filters (Hoje/Amanhã/7d/30d), event type filters, assignee filters, day-grouped view
- **UpcomingTasksWidget.tsx** — Upcoming tasks with smart filters (Hoje/Atrasadas/Esta Semana/Minhas Tarefas), priority filters, date-grouped buckets, overdue badges, one-click complete
- **calendar/TaskDetailSlideOver.tsx** — Task detail slide-over with completion/cancellation actions, checklist progress, linked records
- All widgets integrated into `DashboardOverview.tsx` with responsive grid layout

#### Shared Utilities (`src/lib/auditUtils.ts`)
- Extracted audit log utilities: entity icons, action labels, field labels, date grouping (`getDateGroup`), relative time formatting (`formatRelativeTime`), client-side description builder (`buildClientDescription`), diff value formatter (`formatDiffValue`)
- Reused by both `AuditLogs.tsx` and `RecentActivityWidget.tsx` for consistency

## [0.17.0] - 2026-02-17

### File Storage System — Complete Upload and Management Infrastructure

Major feature release adding Convex file storage with message attachments, contact photos, member avatars, and lead document management.

#### Backend — File Storage (`convex/files.ts`)
- **Core mutations** — `generateUploadUrl`, `saveFile`, `deleteFile` with full validation and quota checking
- **Queries** — `getFileUrl`, `getFile`, `getLeadDocuments` with organization-scoped access control
- **File validation** — MIME type whitelist (images: jpeg/png/gif/webp, documents: pdf/doc/docx/xls/xlsx, text: csv/txt/json, audio: mp3/wav/ogg)
- **Size limits** — Images (10MB), Documents (20MB), Text (10MB), Audio (10MB)
- **Quotas by tier** — Free (1GB storage, 100 uploads/day), Pro (10GB storage, 1000 uploads/day)
- **Security** — Organization-scoped access, permission-gated uploads (requires `leads: edit_own`), file type whitelist
- **Audit trail** — All file operations logged to `auditLogs` with actor tracking

#### Schema — New Tables (`convex/schema.ts`)
- **`files` table** — Central storage for file metadata (storageId, name, mimeType, size, fileType, relations to messages/contacts/leads/members)
- **`leadDocuments` table** — Join table for lead ↔ document relationships with title and category (contract/proposal/invoice/other)
- **Schema updates** — `messages.attachments` now array of file IDs, `contacts.photoFileId`, `teamMembers.avatarFileId`
- **9 indexes** — `by_organization`, `by_organization_and_type`, `by_message`, `by_contact`, `by_lead`, `by_storage_id`

#### HTTP API — File Endpoints (`convex/router.ts`)
- **4 REST endpoints** at `/api/v1/files/*`:
  - `POST /api/v1/files/upload-url` — Generate presigned upload URL
  - `POST /api/v1/files` — Save file metadata after upload (validates, checks quota, creates record)
  - `GET /api/v1/files/:id/url` — Get download URL for file
  - `DELETE /api/v1/files/:id` — Delete file and metadata from storage

#### Frontend — File Upload Components (`src/components/ui/`)
- **FileUploadButton.tsx** — Reusable upload component with multi-file support (max 5), progress tracking, validation, staging area with remove buttons
- **AttachmentPreview.tsx** — Image thumbnails (240x180px) with click-to-open + document rows with file icons, names, sizes, download buttons
- **AvatarUpload.tsx** — Circular avatar with camera icon overlay, image-only (max 5MB), click-to-select with validation

#### Message Attachments — Full Integration
- **Backend** (`convex/conversations.ts`) — `sendMessage` accepts `attachments` array of file IDs, links files back to messages; `getMessages` batch-fetches attachment files and generates URLs
- **Frontend** (`LeadDetailPanel.tsx` ConversationTab) — File upload button in composer, staged attachments with remove, inline attachment display in messages

#### Contact/Member Photos
- **Backend** — `updateContactPhoto` mutation in `contacts.ts`, `updateMemberAvatar` mutation in `teamMembers.ts` (both delete old file, update new, log audit)
- **Queries** — `getContact`, `getContactWithLeads`, `getTeamMembers` all resolve file IDs to URLs
- **Frontend** — `AvatarUpload` integrated into `ContactDetailPanel.tsx` and `MemberDetailSlideOver.tsx`

#### Lead Documents
- **Backend** (`convex/leads.ts`) — `addLeadDocument` mutation (creates join entry with category), `removeLeadDocument` mutation (deletes document + file from storage)
- **Frontend** (`LeadDocuments.tsx`) — Document list with upload modal (title input, category select, file picker), download/delete buttons per document
- **Integration** — Added to `LeadDetailPanel.tsx` DetailsTab below BANT qualification

#### Documentation Updates
- **`convex/llmsTxt.ts`** — Added File and LeadDocument data models, documented all file storage endpoints, added file type and category enums
- **README.md** — Added "File Storage" to features list
- **CHANGELOG.md** — This entry

## [0.16.0] - 2026-02-16

### Calendar System — Full Time-Based Event Management

Major feature release adding a complete calendar system with recurring events, drag-to-reschedule, multi-view navigation, and full backend/frontend/MCP integration.

#### Backend — Calendar Events (`convex/calendar.ts`)
- **12 functions** — 6 queries (list, get, getUpcoming, getByLead, getByContact, search) + 6 mutations (create, update, delete, reschedule, complete, generateRecurringInstances)
- **Recurring event support** — Daily/weekly/biweekly/monthly patterns with auto-generation of child instances; completion auto-creates next occurrence
- **Event types** — `call`, `meeting`, `follow_up`, `demo`, `task`, `reminder`, `other`
- **Event statuses** — `scheduled`, `completed`, `cancelled`
- **Rich metadata** — Attendees, location, meetingUrl, notes, linked lead/contact/task
- **Smart scheduling** — All-day event flag, time range validation, overlap detection
- **Full audit trail** — Every mutation logs to `activities` + `auditLogs` and triggers webhooks

#### Schema — `calendarEvents` Table (`convex/schema.ts`)
- **9 indexes** — `by_organization`, `by_organization_and_created`, `by_organization_and_start_time`, `by_organization_and_assigned`, `by_organization_and_event_type`, `by_lead`, `by_contact`, `by_parent_event`, `search_text`
- **Full-text search** — `searchText` field for title/description/location/notes
- **Recurrence tracking** — `parentEventId` links recurring instances to their parent
- **Cascade delete** — Deleting parent event deletes all child instances

#### HTTP API — Calendar Endpoints (`convex/router.ts`)
- **7 REST endpoints** at `/api/v1/calendar/events/*`:
  - `GET /api/v1/calendar/events` — List events in date range with filters (assignedTo, eventType, status, lead, contact, includeTasks)
  - `GET /api/v1/calendar/events/get` — Get single event
  - `POST /api/v1/calendar/events/create` — Create event with optional recurrence
  - `POST /api/v1/calendar/events/update` — Update event fields
  - `POST /api/v1/calendar/events/delete` — Delete event (cascades to children)
  - `POST /api/v1/calendar/events/reschedule` — Reschedule to new time
  - `POST /api/v1/calendar/events/complete` — Mark completed (auto-generates next if recurring)

#### MCP Tools — Calendar Integration (`mcp-server/src/tools/calendar.ts`)
- **6 calendar tools** for AI agents:
  - `calendar_list_events` — List events in date range with filters
  - `calendar_get_event` — Get single event details
  - `calendar_create_event` — Create event with full field support
  - `calendar_update_event` — Update event fields
  - `calendar_delete_event` — Delete event
  - `calendar_reschedule_event` — Reschedule to new time

#### Frontend — Calendar Views (`src/components/calendar/`)
- **15 components** — Complete calendar UI with three view modes:
  - **MonthView.tsx** — 7-column month grid with event dots (color-coded by type)
  - **WeekView.tsx** — 7-column time grid (06:00-22:00) with event blocks
  - **DayView.tsx** — Single column time grid with date strip navigation
- **Drag-to-reschedule** — `@dnd-kit/core` integration for drag-and-drop event rescheduling across time slots
- **CalendarPage.tsx** — Main calendar page with view state, DnD context, data queries
- **CalendarHeader.tsx** — View toggle (Dia/Semana/Mês), date navigation (Hoje/Anterior/Próximo), filter popover
- **TimeGrid.tsx** — Shared 06:00-22:00 time grid with current time indicator (red line)
- **EventBlock.tsx** — Draggable event block with type icon, time, title (useDraggable)
- **EventDot.tsx** — Small colored dot for month view
- **DayCell.tsx** — Day cell in month view with droppable support (useDroppable)
- **CalendarEventModal.tsx** — Create/edit event form with all fields, recurrence configuration
- **EventDetailSlideOver.tsx** — Event detail slide-over panel with edit/delete/complete actions
- **CalendarFilters.tsx** — Filter popover (team member, event type)
- **useCalendarState.ts** — Custom hook managing calendar state (view, date, filters)
- **constants.ts** — PT-BR labels, color mappings (event types, team members)
- **Mobile responsive** — Touch-friendly drag, compact header, stacked filters

#### Navigation
- New `/app/calendario` route in `src/lib/routes.ts`
- "Calendário" tab added to Sidebar (desktop) and BottomTabBar (mobile)
- Calendar icon from `lucide-react`

#### Documentation Updates
- Fixed tool count across all docs: **44 MCP tools** (was incorrectly stated as 26 or 46)
- Added **Tasks section** (12 tools) to SKILL.md, DevelopersPage.tsx, llmsTxt.ts
- Added **Calendar section** (6 tools) to SKILL.md, DevelopersPage.tsx, llmsTxt.ts
- Updated API_REFERENCE.md with calendar endpoints
- Updated DATA_MODEL.md with calendarEvents table schema
- Updated openapiSpec.ts with calendar endpoint definitions

## [0.15.1] - 2026-02-16

### Team Management UX — AI Agent Creation & API Key Management

Streamlined AI agent creation flow, auto-generated API key names, and full API key lifecycle management from the member detail panel.

#### AI Agent Creation UX (`src/components/team/InviteMemberModal.tsx`)
- **Type selection step** — Visual cards to choose between Human and AI Agent before entering form
- **Descriptive agent info** — Explains what agents are and how API keys work inline
- **Auto-generate API key** — Toggle (on by default) creates an API key immediately after agent creation
- **Slug-style key naming** — API key name auto-derived from bot name (e.g., "Bot de Vendas" → `bot-de-vendas`), no extra field to fill
- **Result step** — Shows generated API key with reveal/copy and security warning (matches human temp password UX)
- **Permissions editor** — Optional toggle to customize agent permissions at creation time

#### API Key Management in Member Detail (`src/components/team/MemberDetailSlideOver.tsx`)
- **Keys section** — AI agent members now show a "Chaves API" section listing all their keys
- **Key metadata** — Each key shows name, creation date, last used, and status badges (Revogada/Expirada)
- **Create new key** — "Nova Chave" button with pre-filled slug name from agent name
- **Key reveal flow** — Newly created key shown with eye toggle, copy button, and security warning
- **Revoke key** — Per-key revoke button with confirmation dialog

#### Backend
- **`getApiKeysForMember` query** (`convex/apiKeys.ts`) — New query using `by_team_member` index to fetch keys for a specific agent
- **`createTeamMember` mutation** — Now accepts optional `permissions` arg for setting agent permissions at creation
- **Fix: dynamic import crash** (`convex/teamMembers.ts`) — Removed `await import("./lib/permissions")` that caused `inviteHumanMember` to fail (Convex doesn't support dynamic imports)
- **Fix: openapiSpec.ts** — Fixed template literal backtick syntax error in description string

## [0.15.0] - 2026-02-16

### RBAC Permissions System & Human Invite Flow

Complete role-based access control implementation with granular permissions, admin-managed team invites with auto-generated passwords, and permission-scoped API keys.

#### Permissions System (`convex/lib/permissions.ts`)
- **9 permission categories** — `leads`, `contacts`, `inbox`, `tasks`, `reports`, `team`, `settings`, `auditLogs`, `apiKeys`
- **Hierarchical permission levels** — Each category has 3-6 levels (e.g., leads: `none` → `view_own` → `view_all` → `edit_own` → `edit_all` → `full`)
- **Role defaults** — Admin (full access), Manager (edit_all leads/contacts/tasks, manage team), Agent (view_all + edit_own), AI (view_all + edit_own, no settings/audit)
- **Permission overrides** — Admins can set explicit per-member permissions that override role defaults
- **Level comparison** — `hasPermission(actual, required)` checks hierarchical level sufficiency
- **Shared types** — Used by both backend (auth) and frontend (guards/hooks)

#### Backend — Permission Enforcement (`convex/lib/auth.ts`)
- **`requirePermission(ctx, organizationId, category, level)`** — Extends `requireAuth` with RBAC checks; throws if user lacks required permission level
- **`resolvePermissions(role, explicitPermissions?)`** — Falls back to role defaults when no explicit override exists
- Permission resolution used in `requirePermission`, API key validation, and team member queries

#### Schema Updates (`convex/schema.ts`)
- **`teamMembers.permissions`** — Optional explicit permission overrides (uses shared `permissionsValidator`)
- **`teamMembers.mustChangePassword`** — Flag for forcing password change on first login (invite flow)
- **`teamMembers.invitedBy`** — Tracks which team member sent the invite
- **`apiKeys.permissions`** — Optional permission scoping for API keys (defaults to creator's permissions)

#### Invite Flow (`convex/nodeActions.ts`, `convex/authHelpers.ts`, `convex/teamMembers.ts`)
- **`inviteHumanMember` action** — Admins invite humans by email; auto-generates temp password via `crypto.randomBytes(16)`, creates Convex user + password auth account via bcrypt, sets `mustChangePassword: true`, returns temp credentials
- **`changePassword` action** — Users change password (requires current password); hashes new password with bcrypt, updates auth account, clears `mustChangePassword` flag
- **`authHelpers.ts`** — Internal queries/mutations for auth table operations: `queryUserByEmail`, `queryAuthAccountForCurrentUser`, `updateAuthAccountPassword`, `queryUserById`
- **`updateTeamMemberRole` mutation** — Now accepts optional `permissions` arg for explicit overrides
- **Audit logging** — All invite/role/permission changes logged to `auditLogs` with actor tracking

#### Frontend — Permission Guards & Hooks
- **`usePermissions(organizationId)` hook** (`src/hooks/usePermissions.ts`) — Resolves current user's permissions; returns `{ permissions, hasPermission(category, level), isLoading }`
- **`<PermissionGate>` component** (`src/components/guards/PermissionGate.tsx`) — Declarative permission-based rendering; hides children if user lacks required permission
- **TeamPage overhaul** (`src/components/TeamPage.tsx`) — Invite member button (admin-only), member detail slide-over with permission editor, role change confirmation
- **ChangePasswordScreen** (`src/components/team/ChangePasswordScreen.tsx`) — Full-page forced password change screen for new invitees
- **InviteMemberModal** (`src/components/team/InviteMemberModal.tsx`) — Modal for inviting humans with email + optional explicit permissions
- **MemberDetailSlideOver** (`src/components/team/MemberDetailSlideOver.tsx`) — View/edit member role, permissions, status; deactivate/reactivate member
- **PermissionsEditor** (`src/components/team/PermissionsEditor.tsx`) — UI for editing all 9 permission categories with level dropdowns and role default fallbacks
- **App.tsx** — Intercepts users with `mustChangePassword: true` and shows ChangePasswordScreen instead of main app

#### Permission-Gated UI Updates (8 components)
- **Settings.tsx** — Webhooks section gated by `settings.manage`, API keys by `apiKeys.manage`, custom fields by `settings.manage`
- **TeamPage.tsx** — Invite button gated by `team.manage`, role/permission edits gated by `team.manage`
- **ContactsPage.tsx** — Create contact button gated by `contacts.edit`, delete gated by `contacts.full`
- **KanbanBoard.tsx** — Create lead gated by `leads.edit_own`, stage management gated by `settings.manage`
- **LeadDetailPanel.tsx** — Edit lead gated by `leads.edit_*` (checks ownership), assign gated by `leads.edit_all`, delete gated by `leads.full`
- **Inbox.tsx** — Reply gated by `inbox.reply`, conversation actions by `inbox.full`
- **TasksPage.tsx** — Create/edit tasks gated by `tasks.edit_*` (checks ownership)
- **AuditLogs.tsx** — Entire page gated by `auditLogs.view`
- **Sidebar/BottomTabBar** — Nav items hidden when user lacks view permission for that section

#### HTTP API — Permission Scoping (`convex/router.ts`, `convex/apiKeys.ts`)
- **API key permission resolution** — Keys inherit creator's permissions unless explicitly scoped; `getApiKeyPermissions(apiKey, keyTeamMember)` returns effective permissions
- **Permission enforcement** — All `/api/v1/*` endpoints now check permissions before executing (e.g., POST /leads requires `leads.edit_own`, DELETE requires `leads.full`)
- **`hasApiPermission(effectivePermissions, category, level)` helper** — Used in router to gate API operations

#### Developer Docs (`convex/CLAUDE.md`, `.claude/skills/hnbcrm/`)
- **CLAUDE.md** — Added permissions pattern section with `requirePermission` usage examples
- **SKILL.md** — Updated with permission categories and levels reference
- **API_REFERENCE.md** — Documented permission requirements for all MCP tools
- **DATA_MODEL.md** — Added `permissions` field docs to teamMembers and apiKeys

#### Miscellaneous
- **llms.txt** — Added permissions system documentation section
- **openapiSpec.ts** — Updated team member and API key schemas with `permissions` field
- **docs/IMPROVEMENTS.md** — Moved "Permissions System" from TODO to DONE
- **docs/PROJECT-STATUS.md** — Updated to reflect RBAC completion

## [0.14.1] - 2026-02-16

### API Playground UX — Request Builder Polish

- **Two-row URL bar header** (`RequestBuilder.tsx`) — Split single-row header into two rows (method+path / controls+Enviar) to fix "Enviar" button being clipped by `overflow-hidden` at narrow panel widths
- **Syntax-highlighted JSON editor** (`RequestBuilder.tsx`) — Replaced plain textarea with overlay editor using `highlightJson()` from `JsonHighlighter.tsx` (sky-blue keys, green strings, amber numbers, purple booleans); transparent textarea over highlighted `<pre>` with synced scroll
- **Full-height JSON editor** — JSON body textarea now fills all available vertical space (`flex-1`) instead of fixed `rows={15}`
- **Exported `highlightJson`** (`JsonHighlighter.tsx`) — Made highlight function reusable across components

## [0.14.0] - 2026-02-16

### API Playground v2 — Cursor Pagination, Resizable Panels, URL Routing, UX Polish

Backend cursor pagination for all list endpoints, resizable playground panels, URL-persisted endpoint selection, and response pagination UI.

#### Backend — Cursor Pagination (5 endpoints)
- **Shared cursor utilities** (`convex/lib/cursor.ts`) — Extracted `parseCursor`, `buildCursorFromCreationTime`, `buildCursorFromCreatedAt`, `paginateResults` into a shared module; `auditLogs.ts` refactored to use it
- **`GET /api/v1/leads`** — Added `cursor` query param; response now returns `{ leads, nextCursor, hasMore }`
- **`GET /api/v1/contacts`** — Added `cursor` query param; response now returns `{ contacts, nextCursor, hasMore }`
- **`GET /api/v1/conversations`** — Added `cursor` query param; response now returns `{ conversations, nextCursor, hasMore }`
- **`GET /api/v1/handoffs`** — Added `cursor` query param; response now returns `{ handoffs, nextCursor, hasMore }`
- **`GET /api/v1/activities`** — Added `cursor` query param; response now returns `{ activities, nextCursor, hasMore }`
- All 5 internal queries (`internalGetLeads`, `internalGetContacts`, `internalGetConversations`, `internalGetHandoffs`, `internalGetActivities`) now accept optional `cursor` arg and return paginated results

#### Frontend — API Playground Improvements
- **Resizable panels** (`ApiPlayground.tsx`) — Drag-to-resize handles between sidebar, request builder, and response viewer; widths persist to localStorage; min/max constraints (sidebar 180-320px, request 280-500px)
- **URL routing** (`PlaygroundPage.tsx`) — Selecting an endpoint updates URL to `?endpoint=list-leads`; deep-linking and refresh preserve selection
- **Sidebar UI polish** (`PlaygroundSidebar.tsx`) — Shows title as primary text + short path segment instead of full truncated paths; hover tooltip shows full path
- **Response pagination** (`ResponseViewer.tsx`) — When response includes `nextCursor` + `hasMore: true`, shows pagination bar with "Anterior" / page badge / "Proxima" buttons
- **API registry** (`apiRegistry.ts`) — Added `cursor` query param to all 5 list endpoint definitions; updated response examples with `nextCursor`

## [0.13.0] - 2026-02-16

### Developer Portal & API Playground Overhaul

Full-page API Playground, OpenAPI 3.1.0 spec, 2 new MCP tools, and complete tool name sync across docs.

#### Full-Page API Playground (`src/pages/PlaygroundPage.tsx`)
- New `/developers/playground` route — dedicated full-screen playground with breadcrumb header
- `PlaygroundConfigProvider` context — shared config state across playground components
- `JsonHighlighter` — regex-based JSON syntax highlighting (keys, strings, numbers, booleans, null)
- Mobile UX: request/response tab switcher with auto-switch on response, compact endpoint selector
- Desktop UX: 3-column layout (sidebar + request builder + response viewer)

#### Playground Component Improvements
- **RequestBuilder** — URL bar header with method badge + path, form validation with field-level errors and shake animation, JSON format button, type badges on all fields, support for PUT/DELETE methods, reset state on endpoint change
- **PlaygroundConfig** — Collapsible config bar (compact view with masked key when configured)
- **ResponseViewer** — Compact status bar with line count + byte size, `JsonHighlighter` replaces `CodeBlock`
- **PlaygroundSidebar** — Method color coding (GET green, POST blue, PUT yellow, DELETE red), tighter spacing

#### OpenAPI Spec (`convex/openapiSpec.ts`, `convex/router.ts`)
- Full OpenAPI 3.1.0 specification for all REST API endpoints
- Served at `GET /api/v1/openapi.json`

#### MCP Server — Missing Tools (`mcp-server/src/tools/`)
- Added `crm_reject_handoff` tool to `handoffs.ts` (was defined in REST API but not registered in MCP)
- Added `crm_get_dashboard` tool to `pipeline.ts` (was defined in REST API but not registered in MCP)

#### Developer Docs Sync
- **DevelopersPage** — Updated all MCP tool names to `crm_*` prefix, corrected tool counts (contacts 4→7, handoffs 3→4), added Pipeline (3 tools) and Activities (2 tools) sections, fixed MCP config examples (`-y` flag, `HNBCRM_API_URL` env var)
- **llms.txt** — Synced all 26 tool names to `crm_*` prefix, added missing `crm_list_handoffs`/`crm_accept_handoff`/`crm_reject_handoff` docs
- Playground section on DevelopersPage replaced with CTA card linking to full-page playground

#### Misc
- `.gitignore` — Added `.mcp.json` (contains API keys)
- `tailwind.config.js` — Added `shake` keyframe animation for form validation feedback

## [0.12.0] - 2026-02-16

### UX — Replace Native Dialogs with Design System Components

Eliminates all `alert()` and `confirm()` browser dialogs across the app, replacing them with elegant modal components that match the dark theme design system.

#### New Components
- **`ConfirmDialog`** (`src/components/ui/ConfirmDialog.tsx`) — Reusable confirmation modal wrapping `Modal` + `Button`, with `danger` variant (red button + AlertTriangle icon) and PT-BR default labels ("Confirmar" / "Cancelar")
- **`ApiKeyRevealModal`** (`src/components/ui/ApiKeyRevealModal.tsx`) — API key reveal modal with masked/revealed toggle (Eye/EyeOff), one-click copy with toast feedback, and security warning with ShieldAlert icon

#### Replacements (8 native dialogs removed)
- **Settings.tsx** — `alert()` for API key creation → `ApiKeyRevealModal`; 3 `confirm()` calls (custom fields, lead sources, webhooks) → `ConfirmDialog` with danger variant
- **ManageStagesModal.tsx** — `confirm()` for stage deletion → `ConfirmDialog`
- **ContactDetailPanel.tsx** — `confirm()` for contact deletion → `ConfirmDialog`
- **KanbanBoard.tsx** — 2 `confirm()` calls (stage deletion in popover, pipeline deletion) → `ConfirmDialog`

## [0.11.0] - 2026-02-15

### Agent Skills, Developer Portal & llms.txt Updates

Introduces an open Agent Skill (AgentSkills.io standard) for AI agents to connect to HNBCRM, updates the developer portal and landing page to surface it, expands llms.txt with missing endpoints, and fixes a bug where MCP activity tools were never registered.

#### Agent Skill (`.claude/skills/hnbcrm/`)
- **SKILL.md** — Main skill file with role definition, bootstrap sequence, 26 MCP tools listing, core workflows, best practices
- **references/WORKFLOWS.md** — 6 detailed step-by-step playbooks with `crm_*` tool call examples
- **references/API_REFERENCE.md** — Complete MCP tool ↔ REST endpoint mapping for all 26 tools
- **references/DATA_MODEL.md** — All entity tables, fields, and complete enum reference
- **references/SETUP.md** — Platform configs for Claude Code, Claude Desktop, Cursor, VS Code, Gemini CLI, OpenClaw, REST-only
- **scripts/verify-connection.sh** — Bash script to verify API connectivity

#### MCP Server Bug Fix (`mcp-server/src/index.ts`)
- Fixed `crm_get_activities` and `crm_create_activity` tools never being registered — `registerActivityTools` was defined in `tools/activities.ts` but never imported/called in the server entry point

#### llms.txt Updates (`convex/llmsTxt.ts`)
- Added Agent Skill section to both `/llms.txt` and `/llms-full.txt`
- Added 6 missing endpoint docs to `/llms-full.txt`: `GET/POST /api/v1/activities`, `GET /api/v1/dashboard`, `GET /api/v1/contacts/search`, `GET /api/v1/lead-sources`, `GET /api/v1/audit-logs`
- Added 4 missing MCP tools to the MCP Server Tools section: `search_contacts`, `get_dashboard`, `get_activities`, `create_activity`
- Updated MCP server tool count to 26

#### Landing Page (`src/components/LandingPage.tsx`)
- Added "Agent Skills" card to the Developer Section with link to `/developers#agent-skills`
- Updated developer grid from 3-col to 4-col layout
- Updated MCP Server card: 19 → 26 ferramentas

#### Developer Portal (`src/pages/DevelopersPage.tsx`)
- Added Agent Skills section with skill contents listing, quick setup steps, and compatible platforms
- Updated MCP tools count: 19 → 26 ferramentas

## [0.10.0] - 2026-02-15

### Audit Logs Overhaul — Human-Readable, Filterable, Agent-Friendly

Complete redesign of the audit log system: server-generated PT-BR descriptions, 6 filter dimensions with compound indexes, cursor-based pagination, expandable before/after diffs, and a world-class frontend inspired by Linear/Stripe/WorkOS.

#### Schema & Indexes (`convex/schema.ts`)
- Added `description` optional field to `auditLogs` table — server-generated PT-BR summary
- 4 new compound indexes for filtered queries: `by_organization_and_entity_type_and_created`, `by_organization_and_action_and_created`, `by_organization_and_severity_and_created`, `by_organization_and_actor_and_created`

#### Description Builder (`convex/lib/auditDescription.ts`)
- New `buildAuditDescription()` pure function — maps actions to PT-BR past-tense verbs and entity types to gendered articles
- Special handling for move (stage names), assign (assignee name), handoff (from/to member names)
- Examples: "Criou o lead 'João Silva'", "Moveu o lead 'Maria' de 'Prospecção' para 'Qualificação'"

#### Backend Query Rewrite (`convex/auditLogs.ts`)
- `getAuditLogs` rewritten — cursor-based pagination (replaces offset), 6 filter args (severity, entityType, action, actorId, startDate, endDate), smart index selection (priority: actorId > entityType > action > severity > org+created)
- New `getAuditLogFilters` query — returns actors, all 13 entity types, all 6 actions for filter dropdowns
- New `internalGetAuditLogs` — same logic for HTTP API layer
- Actor enrichment: `actorName`, `actorAvatar`, `actorMemberType`

#### Mutation File Updates (52 sites across 14 files)
- All `ctx.db.insert("auditLogs", ...)` calls now include `description` field via `buildAuditDescription`
- Enriched metadata: leads.ts moves include `fromStageName`/`toStageName`, assigns include `assigneeName`, handoffs include lead title + member names
- Files: leads, contacts, handoffs, boards, webhooks, leadSources, fieldDefinitions, organizations, teamMembers, conversations, savedViews, onboarding, apiKeys, seed

#### HTTP API (`convex/router.ts`)
- New `GET /api/v1/audit-logs` endpoint with all query params (entityType, action, severity, actorId, startDate, endDate, cursor, limit)

#### Frontend Redesign (`src/components/AuditLogs.tsx`)
- Date grouping (Hoje, Ontem, Esta Semana, Este Mês, Anteriores) with group headers
- 6 filter dropdowns (actor, action, entity type, severity) + date presets (24h, 7d, 30d, custom)
- Active filter chips with individual/bulk clear
- Expandable log rows with before/after diff table (responsive 3-col desktop, stacked mobile)
- Entity-type icons, action badges, severity dots, actor avatars with AI indicator
- Skeleton shimmer loading, contextual empty states
- Cursor-based pagination (next/prev with cursor stack)
- CSV export with UTF-8 BOM and PT-BR headers
- Client-side PT-BR fallback for old logs without server `description`

## [0.9.0] - 2026-02-15

### MCP Server Improvements & New API Endpoints

Major upgrade to the MCP server: 7 new tools (19→26), 1 new resource (3→4), 5 new REST API endpoints (23→28), SDK upgrade, structured error handling, and expanded field coverage.

#### MCP SDK & Infrastructure
- **SDK upgrade** — `@modelcontextprotocol/sdk` `^1.12.1` → `^1.26.0`
- **Structured error handling** — All 26 tools wrapped in try/catch with `isError: true` responses instead of raw exceptions
- **`errorResult()` / `successResult()` helpers** — New `mcp-server/src/utils.ts` for consistent MCP response formatting
- **Tool annotations** — All tools annotated with `readOnlyHint`, `destructiveHint`, `idempotentHint` per MCP spec

#### New MCP Tools (7 added)
- **`crm_enrich_contact`** — Write enrichment data to a contact with source/confidence tracking
- **`crm_get_contact_gaps`** — Get which contact fields are missing (guides AI research)
- **`crm_search_contacts`** — Full-text search on contacts by name, email, or company
- **`crm_reject_handoff`** — Reject a pending handoff with optional feedback
- **`crm_get_activities`** — Get activity timeline for a lead
- **`crm_create_activity`** — Log notes, calls, or emails on a lead
- **`crm_get_dashboard`** — Pipeline analytics overview (stage distribution, team performance, pending handoffs)

#### New MCP Resource
- **`hnbcrm://lead-sources`** — Lead source reference data for setting correct source on new leads

#### Expanded Contact Field Coverage
- `crm_create_contact` and `crm_update_contact` now expose 17 additional fields: `tags`, `whatsappNumber`, `telegramUsername`, `bio`, `linkedinUrl`, `instagramUrl`, `facebookUrl`, `twitterUrl`, `city`, `state`, `country`, `industry`, `companySize`, `cnpj`, `companyWebsite`, `acquisitionChannel`, `customFields`

#### New REST API Endpoints (5 added)
- `GET /api/v1/activities?leadId={id}&limit={n}` — Activity timeline for a lead
- `POST /api/v1/activities` — Create activity (note, call, email_sent) on a lead
- `GET /api/v1/dashboard` — Full dashboard analytics (pipeline stats, sources, team, handoffs)
- `GET /api/v1/contacts/search?q={text}&limit={n}` — Full-text contact search
- `GET /api/v1/lead-sources` — List configured lead sources

#### Backend Internal Functions (4 added)
- `convex/activities.ts` — `internalGetActivities`, `internalCreateActivity`
- `convex/dashboard.ts` — `internalGetDashboardStats`
- `convex/contacts.ts` — `internalSearchContacts`
- `convex/leadSources.ts` — `internalGetLeadSources`

## [0.8.0] - 2026-02-15

### Backend Performance & Query Optimization

Eliminates N+1 query patterns, adds query bounds to all unbounded `.collect()` calls, replaces `.filter()` with compound indexes, and adds pagination support to REST API endpoints.

#### Batch Fetch Utility (`convex/lib/batchGet.ts`)
- New `batchGet()` helper — deduplicates IDs, fetches in parallel, returns `Map` for O(1) lookup
- Replaces `Promise.all(items.map(async => ctx.db.get(...)))` N+1 patterns across 7 backend files

#### N+1 Query Elimination
- **activities.ts** — Batch actor name resolution
- **auditLogs.ts** — Batch actor name resolution
- **contacts.ts** — Batch stage + assignee lookup for contact leads
- **conversations.ts** — Batch lead + contact + assignee lookup (public + internal)
- **dashboard.ts** — Batch actor names in activity feeds
- **handoffs.ts** — Batch lead + member + contact lookup (public + internal)
- **leads.ts** — Batch contact + stage + assignee lookup (public + internal)

#### Unbounded Query Bounds (`.collect()` → `.take(N)`)
- **auditLogs** — `.take(500)`
- **boards/stages** — `.take(100)`
- **contacts** — `.take(500)`, leads per contact `.take(100)`
- **messages** — `.take(500)`
- **dashboard leads** — `.take(2000)`, handoffs `.take(200)`
- **fieldDefinitions** — `.take(100)`
- **leadSources** — `.take(100)`
- **organizations** — `.take(50)` on user orgs
- **savedViews** — `.take(100)`
- **teamMembers** — `.take(200)`
- **webhooks/webhookTrigger** — `.take(100)`

#### Compound Index Migration (`.filter()` → `.withIndex()`)
- New `by_organization_and_user` index on `teamMembers` — used in `requireAuth()` and 12+ auth checks across activities, apiKeys, auditLogs, fieldDefinitions, leadSources, teamMembers, webhooks
- Eliminates in-memory `.filter(q => q.eq(q.field("userId"), userId))` pattern

#### New Schema Indexes (`convex/schema.ts`)
- `teamMembers.by_organization_and_user` — compound auth lookups
- `handoffs.by_status_and_created` — time-sorted handoff queues
- `activities.by_organization_and_created` — dashboard activity feeds
- `auditLogs.by_organization_and_actor` — actor-scoped audit queries

#### REST API Pagination (`convex/router.ts`)
- `GET /api/v1/leads` — accepts `limit` param (max 500), returns `hasMore`
- `GET /api/v1/contacts` — accepts `limit` param (max 500), returns `hasMore`
- `GET /api/v1/conversations` — accepts `limit` param (max 500), returns `hasMore`
- `GET /api/v1/handoffs` — accepts `limit` param (max 500), returns `hasMore`
- `internalGetContacts` now accepts optional `limit` argument

#### Documentation
- **docs/GOING-PUBLIC.md** — Checklist for making the repository public (secrets audit, .gitignore, rename, visibility)
- **docs/IMPROVEMENTS.md** — Technical roadmap: performance, security, AI features, MCP, frontend, webhooks, DX

## [0.7.1] - 2026-02-15

### Fixed — Mobile Auto-Zoom on Input Focus

Prevents iOS Safari auto-zoom when tapping form inputs (triggered by `font-size < 16px`).

- **Viewport meta** (`index.html`) — Added `maximum-scale=1.0, user-scalable=no` to prevent auto-zoom and pinch-zoom
- **CSS** (`src/index.css`) — Added `touch-action: manipulation` on `html` to prevent double-tap zoom
- **Input.tsx** — Changed `text-sm` → `text-base md:text-sm` (16px on mobile, 14px on desktop)
- **Settings.tsx** — Two `<select>` elements: `text-sm` → `text-base md:text-sm`
- **CustomFieldsRenderer.tsx** — `inputClass`: `text-sm` → `text-base md:text-sm`

## [0.7.0] - 2026-02-15 (continued)

### Documentation Overhaul

Rewrites all documentation to professional open-source standards.

- **README.md** — Full rewrite: logo header, badges, features list, tech stack table, quick start, project structure, API & integrations section
- **LICENSE** — Added MIT license
- **CONTRIBUTING.md** — Added contribution guide with setup instructions, code style, PR process, commit conventions
- **mcp-server/README.md** — Removed PT-BR duplicate section, fixed GitHub URLs, added license link
- **convex/README.md** — Replaced generic Convex boilerplate with project-specific backend guide (file layout, auth, REST API)
- **CLAUDE.md** — Removed redundant Skills and Agents sections (auto-discoverable)
- **src/CLAUDE.md** — Added DevelopersPage to structure tree, removed Path Alias and Key Dependencies sections
- **convex/CLAUDE.md** — Added llmsTxt.ts and onboarding files to file layout table
- **vercel.json** — Added SPA routing rewrite for Vercel deployment
- **README.md** — Added Deploy section (Vercel + Convex production)
- **CONTRIBUTING.md** — Added environment variables section

## [0.7.0] - 2026-02-15

### MCP Server, Developer Portal & llms.txt

Adds an MCP server for AI agent integration, a developer portal page, llms.txt endpoints, new REST API endpoints, and renames all remaining ClawCRM references to HNBCRM.

#### MCP Server (`mcp-server/`)
- **hnbcrm-mcp** npm package — Model Context Protocol server for AI agent integration
- **HnbCrmClient** — TypeScript API client wrapping all REST endpoints
- **Tools** — leads (search, create, update, move stage, assign), contacts (search, create, update), conversations (list, get messages, send), handoffs (list pending, accept, reject), pipeline (list boards with stages)
- **Resources** — `hnbcrm://boards`, `hnbcrm://team-members`, `hnbcrm://field-definitions` with auto-refresh
- Auth via `HNBCRM_API_URL` + `HNBCRM_API_KEY` environment variables

#### Developer Portal (`src/pages/DevelopersPage.tsx`)
- Public page at `/developers` with REST API docs, MCP server setup, and SDK examples
- Tabbed code blocks for Claude Desktop, Cursor, and environment variable configs
- Added "Developers" link to LandingPage header and footer

#### llms.txt (`convex/llmsTxt.ts`, `convex/router.ts`)
- `/llms.txt` and `/llms-full.txt` HTTP endpoints for AI-readable project documentation
- Describes API capabilities, authentication, and endpoint reference

#### New REST API Endpoints (`convex/router.ts`)
- `GET /api/v1/boards` — List boards with stages (for MCP resources)
- `GET /api/v1/team-members` — List team members (for MCP resources)
- `GET /api/v1/field-definitions` — List field definitions (for MCP resources)

#### Internal (`convex/fieldDefinitions.ts`)
- Added `internalGetFieldDefinitions` query for HTTP API router access

#### Landing Page (`src/components/LandingPage.tsx`)
- Moved "Servidor MCP" from Coming Soon to built Features section
- Removed "Em Breve" badge from MCP in pricing tier

#### Rebrand Cleanup
- Renamed all remaining `ClawCRM` references to `HNBCRM` across 19 files
- Updated npm package name, API key prefix (`hnbcrm_`), localStorage keys, seed email domains, env var names, MCP resource URIs, TypeScript class names, config keys, and doc headings

## [0.6.0] - 2026-02-15

### URL Routing & Sales Landing Page

Adds react-router v7 for URL-based navigation and a public sales landing page for unauthenticated visitors.

#### URL Routing (`src/main.tsx`, `src/lib/routes.ts`)
- **react-router v7** in SPA/library mode with `createBrowserRouter` + `RouterProvider`
- Public routes: `/` (LandingPage), `/entrar` (AuthPage)
- App routes: `/app/painel`, `/app/pipeline`, `/app/contatos`, `/app/entrada`, `/app/repasses`, `/app/equipe`, `/app/auditoria`, `/app/configuracoes`
- **`TAB_ROUTES` / `PATH_TO_TAB`** shared route mapping constants in `src/lib/routes.ts`

#### AuthLayout (`src/components/layout/AuthLayout.tsx`)
- New route layout consolidating auth → org selection → onboarding wizard → team member gates
- Unauthenticated users redirected to `/entrar`; authenticated users on `/entrar` redirected to `/app`
- Passes `organizationId` to child routes via `useOutletContext<AppOutletContext>()`
- Wraps page content with `ErrorBoundary`

#### Sales Landing Page (`src/components/LandingPage.tsx`)
- **Hero** with radial orange glow, staggered fade-in animations, floating CTA pill (IntersectionObserver)
- **Social Proof Bar** — 3 capability highlights
- **Features Section** — 12 built feature cards in responsive grid
- **Coming Soon** — 8 upcoming features with "Em Breve" badges
- **How It Works** — 3 step cards
- **Pricing** — 3 tiers (Starter free, Pro highlighted, Enterprise) — all free during beta
- **CTA Section** + **Footer**
- Fully responsive (375px → 768px → 1024px), accessible landmarks, PT-BR text

#### Auth Page (`src/components/AuthPage.tsx`)
- Standalone auth screen at `/entrar` with back-to-landing link
- Auth redirect guard: already-authenticated users sent to `/app`

#### Navigation Refactor (`src/components/layout/`)
- **Sidebar** and **BottomTabBar** now derive active tab from `useLocation()` and navigate via `useNavigate()` — removed `activeTab`/`onTabChange` props
- **AppShell** simplified — no longer passes tab state props
- **OnboardingChecklist** uses `useNavigate` + `TAB_ROUTES` instead of `onTabChange` prop

#### Page Components
- All 8 page components (DashboardOverview, KanbanBoard, ContactsPage, Inbox, HandoffQueue, TeamPage, AuditLogs, Settings) now use `useOutletContext<AppOutletContext>()` for `organizationId` instead of receiving it as a prop
- `DashboardOverview` derives `onTabChange` via `useNavigate` + `TAB_ROUTES`

#### Cleanup
- `App.tsx` and `Dashboard.tsx` are now dead code (superseded by router + AuthLayout + Outlet)

## [0.5.3] - 2026-02-15

### @Mentions in Internal Notes & Onboarding System

Adds Slack-like @mention autocomplete for internal notes and a full onboarding experience for new organizations.

#### @Mentions (`src/lib/mentions.ts`, `src/components/ui/MentionTextarea.tsx`, `src/components/ui/MentionRenderer.tsx`)
- **MentionTextarea** — Custom textarea with @mention autocomplete dropdown; type `@` after space/start to trigger, fuzzy-filters team members, keyboard navigation (arrows, Enter/Tab to select, Escape to close), accessible with ARIA attributes
- **MentionRenderer** — Renders `@[Name](id)` tokens as brand-colored inline pills in message content
- **Mention utilities** — Pure functions for parsing, insertion, ID extraction, and accent-normalized fuzzy filtering
- Mentions only active for internal notes (`isInternal=true`), disabled for external messages
- `mentionedUserIds` field added to messages schema for tracking who was mentioned

#### Backend (`convex/conversations.ts`, `convex/router.ts`)
- Added `mentionedUserIds` arg to `sendMessage` and `internalSendMessage` mutations (only stored for internal notes)
- HTTP API `/api/v1/conversations/send` forwards `mentionedUserIds`

#### Onboarding System (`convex/onboarding.ts`, `src/components/onboarding/`)
- **OnboardingWizard** — 5-step wizard for new organizations: Welcome, Pipeline Setup, Sample Data, Team Invite, Complete
- **OnboardingChecklist** — Dashboard widget tracking first-use milestones with progress bar
- **SpotlightTooltip** — Contextual feature tooltips on first visit to key pages (Inbox, Contacts, Pipeline, etc.)
- **ConfettiCanvas** — Celebration animation on milestone completions
- `onboardingProgress` table tracks wizard state, checklist dismissal, seen spotlights, and celebrated milestones per team member
- `onboardingMeta` field on organizations stores industry, company size, and main goal from wizard
- Seed data templates for sample pipelines, leads, and contacts

## [0.5.2] - 2026-02-15

### Contact Enrichment & Enhanced UI

Adds 20+ enrichment fields to contacts, full REST API for contacts, and a major frontend upgrade to the contacts experience.

#### Schema & Backend (`convex/contacts.ts`, `convex/schema.ts`)
- **20+ enrichment fields** on contacts: social URLs (LinkedIn, Instagram, Facebook, Twitter), location (city, state, country), company info (industry, companySize, CNPJ, companyWebsite), acquisition data (utmSource, acquisitionChannel, deviceType), social metrics (instagramFollowers, linkedinConnections, socialInfluenceScore), custom fields, and enrichment metadata
- **`enrichContact` internal mutation** — AI-agent-friendly enrichment with per-field source/confidence tracking via `enrichmentMeta`
- **`getContactEnrichmentGaps` query** — Returns missing fields for a contact (public + internal variants)
- **`getContactWithLeads` query** — Contact with linked leads, stage info, and assignees
- **`diffChanges` helper** — Extracted shared change-tracking logic, replacing duplicated per-field if-blocks in update mutations
- **`buildSearchText` expanded** — Now indexes city, state, country, industry, and bio

#### REST API (`convex/router.ts`)
- Full contacts CRUD: `GET /api/v1/contacts`, `GET /api/v1/contacts/:id`, `POST /api/v1/contacts`, `PUT /api/v1/contacts/:id`, `DELETE /api/v1/contacts/:id`

#### Field Definitions (`convex/fieldDefinitions.ts`)
- Added `entityType` filter (`lead` | `contact`) to `getFieldDefinitions` query
- New `by_organization_and_entity` index for scoped field lookups
- `createFieldDefinition` now accepts optional `entityType`

#### Frontend
- **ContactDetailPanel** — Collapsible sections for social links, location, company info, acquisition data, custom fields; photo display; enrichment gap indicator
- **CreateContactModal** — Multi-step form (basic info → enrichment fields) with all new fields
- **ContactsPage** — Tag filters, enrichment gap badges on contact rows, improved search
- **CustomFieldsRenderer** — New component for rendering and editing custom fields on contacts
- **SocialIcons** — New component for social media link icons (LinkedIn, Instagram, Facebook, Twitter)
- **CollapsibleSection** — New reusable UI primitive for expandable content sections
- **Settings** — Added contact custom fields management section

#### Seed Data (`convex/seed.ts`)
- Enhanced seed contacts with social URLs, location, industry, and company data

## [0.5.1] - 2026-02-14

### Dashboard Home Page & Pipeline Widget Redesign

#### Dashboard Home Page
- **Hero section** — Personalized greeting with org name and HNBCRM tagline
- **Quick Stats row** — 4 metric cards: pipeline value, active leads, pending handoffs, team members
- **Quick Actions** — Horizontal-scroll (mobile) / 4-col grid (desktop) nav cards to Pipeline, Inbox, Handoffs, Team
- **Feature Overview grid** — 10 interactive cards showcasing existing platform features with live data badges
- **Coming Soon section** — 8 "Em Breve" cards for planned features (MCP Server, Automations, AI Co-pilot, etc.)
- **Recent Activity feed** — Latest 10 activities with type badges and PT-BR timestamps

#### Pipeline Widget — Board-Grouped with Tabs
- **Pill-tab board selector** — Stages now grouped by pipeline; tab row with colored dot per board (hidden when only 1 board)
- **Board summary header** — Shows board name, lead count, and total value per pipeline
- **Won/Lost badges** — Stages marked as closedWon/closedLost show "Ganho"/"Perdido" badge
- **Rate limiting** — Leads queried per-board via `by_organization_and_board` index with `.take(500)` cap; remaining org-wide queries capped at `.take(2000)`; handoffs capped at `.take(100)`

#### Backend (`convex/dashboard.ts`)
- `getDashboardStats` restructured: `pipelineStats` now returns board-grouped array instead of flat stage list
- `getPipelineStats` updated with same board-grouped structure
- Added `organizationName` and `teamMemberCount` to dashboard stats return

## [0.5.0] - 2026-02-14

### Contacts, Saved Views, Pipeline Management & Kanban UX Overhaul

Major feature release adding contacts management, saved views, pipeline CRUD modals, and a kanban UX overhaul based on research of Pipedrive, HubSpot, and modern CRM patterns.

#### Contacts Page & Management
- **ContactsPage** — New dedicated contacts tab with search, table view, and contact detail panel
- **ContactDetailPanel** — SlideOver panel showing contact info and linked leads
- **CreateContactModal** — Modal for creating new contacts with full field support
- **Contacts nav** — Added "Contatos" tab to both Sidebar (desktop) and BottomTabBar (mobile); moved "Equipe" to "Mais" menu on mobile
- Contact search text indexing (`searchText` field + `buildSearchText` helper) for full-text search
- **CreateLeadModal** improved — Contact selection now supports three modes: none, select existing, or create new

#### Saved Views
- **savedViews.ts** backend — CRUD queries/mutations for saved views with filters, sort, and column preferences
- **ViewSelector** — Dropdown component for selecting and managing saved views
- **CreateViewModal** — Modal for creating new saved views with filter configuration

#### Pipeline Management Modals
- **EditBoardModal** — Modal for editing pipeline name, description, and color
- **ManageStagesModal** — Full stage management: rename, recolor, reorder (up/down), add, delete, toggle closedWon/closedLost

#### Lead Detail Panel Overhaul
- **Contact link/unlink** — Interactive contact section replaces read-only text; searchable contact picker dropdown with link, change, and unlink buttons
- **Assignee selector** — Dropdown of all team members with role badges (Admin/Gerente/Agente/IA) and "Não atribuído" option
- **Stage/Pipeline selector** — Cascading pipeline > stage picker with closedWon/closedLost badges, move leads between pipelines from the detail panel

#### Deal Aging & Stage Stats
- **Days-in-stage indicator** on kanban cards — Clock icon with color-coded aging (green < 3d, yellow 3-7d, red > 7d)
- **Stage column summary stats** — Each column header now shows lead count and total value (e.g. "8 leads · R$ 125.000")

#### Win/Loss Reason Capture
- Added `closedAt`, `closedReason`, `closedType` fields to leads schema
- **CloseReasonModal** intercepts drag-to-close and stage-change-to-close, capturing reason (required for lost) and final value
- `moveLeadToStage` mutation now accepts `closedReason` and `finalValue`, auto-sets close fields for closedWon/closedLost stages

#### Pipeline & Stage Management UX
- **Pipeline selector redesign** — Color dot indicators, visible "+" Novo button in tab bar, gear icon for active pipeline only
- **Inline stage management** — "..." menu on each column header for rename, change color, mark as won/lost, delete stage
- **Add stage column** — Dashed placeholder column at the far right of the kanban for quick stage creation
- **Pipeline creation with default stages** — New pipelines auto-include 5 stages (Novo Lead, Qualificado, Proposta, Negociação, Fechado) via new `createBoardWithStages` mutation

#### UI Components
- **EmptyState** — Reusable empty state component with icon, title, description, and action button

#### Bug Fixes
- Fixed null safety in `conversations.ts` and `handoffs.ts` when accessing `lead.contactId` (could crash if contactId was undefined)

## [0.4.1] - 2026-02-14

### Fixed
- Logo distortion in AuthScreen and WelcomeScreen — added `object-contain` to prevent squeezing of non-square (528x488) image in square containers

### Improved
- **WelcomeScreen** is now the primary org selection/creation interface:
  - Displays existing organizations as interactive cards with icon, name, slug, and role badge
  - "Criar Organização" card opens a modal creation form with auto-generated slug
  - Auto-selects newly created org; works on both desktop and mobile
- **OrganizationSelector** simplified to just a `<select>` dropdown for switching orgs in the sidebar — removed buried absolute-positioned popup and inline creation form

## [0.4.0] - 2026-02-14

### HNBCRM Rebrand & Frontend Overhaul

Complete UI transformation from light-theme prototype to dark-theme-first, mobile-first, orange-branded CRM with Portuguese (BR) interface.

#### Brand & Identity
- Rebranded from ClawCRM to **HNBCRM** (Humans & Bots CRM)
- Orange handshake logo with 3 variants (orange/white/black on transparent)
- Updated `index.html`: `lang="pt-BR"`, `class="dark"`, favicon, title "HNBCRM"
- Created `STYLE_GUIDE.md` — comprehensive design system documentation (PT-BR)

#### Design System Foundation
- Rewrote `tailwind.config.js`: `darkMode: 'class'`, brand orange palette (50–900), surface/border/text CSS variable tokens, custom shadows, animations, keyframes
- Rewrote `src/index.css`: CSS custom properties (dark default + `.light` override), auth underline inputs, pill buttons, skeleton shimmer, custom scrollbar, safe-area utility, reduced-motion support
- Created `src/lib/utils.ts` with `cn()` utility (clsx + tailwind-merge)
- Added `lucide-react` for tree-shakeable SVG icons (replacing all emoji icons)

#### UI Component Library (`src/components/ui/`)
- `Button.tsx` — Pill button with 5 variants (primary, secondary, ghost, dark, danger) and 3 sizes
- `Input.tsx` — Bordered form input with label, error state, icon support
- `Badge.tsx` — Semantic status badge (default, brand, success, error, warning, info)
- `Card.tsx` — Dark surface card with 3 variants (default, sunken, interactive)
- `Modal.tsx` — Bottom sheet (mobile) / centered dialog (desktop) with Esc/click-outside
- `SlideOver.tsx` — Full-screen (mobile) / 480px side panel (desktop)
- `Spinner.tsx` — Brand-colored loading spinner with sr-only PT-BR text
- `Skeleton.tsx` — Shimmer loading placeholder (text, circle, card variants)
- `Avatar.tsx` — Initials avatar with AI bot badge and online/busy/offline status dot

#### Layout & Navigation (`src/components/layout/`)
- `AppShell.tsx` — Orchestrates responsive layout (sidebar vs bottom tab bar)
- `Sidebar.tsx` — Desktop fixed left nav, collapsed icons at md, expanded with labels at lg
- `BottomTabBar.tsx` — Mobile fixed bottom tabs (5 main + "Mais" menu for Audit/Settings)

#### App Shell Refactor
- `App.tsx` — Integrated `AppShell`, moved nav out, dark auth screen with orange logo
- `Dashboard.tsx` — Removed inline tab navigation (now handled by AppShell), simplified to content-only renderer

#### Component Restyling (all 13 components)
- Applied dark theme (surface tokens, border tokens, text tokens) to every component
- Translated all user-facing text to Portuguese (BR)
- Replaced all emoji icons with `lucide-react` icons
- Integrated reusable UI components (Button, Badge, Card, Modal, SlideOver, Avatar, Spinner)
- Made responsive: Inbox list/detail toggle on mobile, Kanban snap-scroll, stacked filters
- `SignInForm.tsx` — Underline inputs, pill button, PT-BR auth flow
- `KanbanBoard.tsx` — Dark columns, Badge/Avatar, mobile snap-scroll
- `LeadDetailPanel.tsx` — Uses SlideOver, dark message bubbles, PT-BR forms
- `CreateLeadModal.tsx` — Uses Modal component, dark form styling
- `Inbox.tsx` — Responsive list/detail with mobile toggle, dark message bubbles
- `HandoffQueue.tsx` — Card + Avatar, accept/reject with brand buttons
- `TeamPage.tsx` — Avatar with AI indicator, Modal for add member
- `AuditLogs.tsx` — Dark table with Badge for actions/severity, responsive filters
- `Settings.tsx` — All 5 sub-sections restyled with Modal, pill section tabs
- `OrganizationSelector.tsx` — Dark dropdown, sidebar-compatible
- `ErrorBoundary.tsx` — Dark error state, PT-BR text

#### Developer Tooling
- Created `.claude/agents/frontend-specialist.md` — Sonnet-powered agent for all frontend UI tasks
- Updated `src/CLAUDE.md` — new component tree, dark theme patterns, PT-BR notes

## [0.3.0] - 2026-02-14

### Security & Performance Hardening

#### Auth & Access Control
- Created `convex/lib/auth.ts` with shared `requireAuth()` helper, replacing duplicated 8-line auth boilerplate across all backend files
- Added authentication to `createConversation` and `getOrganizationBySlug` (previously unprotected)
- `getOrganizationBySlug` now returns only safe fields (`_id`, `name`, `slug`) instead of full org settings

#### Query Performance
- Added `limit` argument with `.take()` to `getLeads`, `getConversations`, `getHandoffs` (and internal variants) — default 200, prevents unbounded `.collect()`
- Added `by_organization_and_board` index on leads for efficient board-scoped queries
- Added `by_key_hash_and_active` compound index on apiKeys, eliminating in-memory `isActive` filtering
- `getConversations` now uses `by_lead_and_channel` index when `leadId` is provided instead of full org scan
- Split `getDashboardStats` into 4 focused queries: `getPipelineStats`, `getLeadsBySource`, `getTeamPerformance`, `getDashboardSummary`

#### Webhook Coverage
- Added webhook triggers to `updateLead`, `deleteLead`, `assignLead`, `updateLeadQualification` (and internal variants)
- Added webhook triggers to `acceptHandoff` and `rejectHandoff` (and internal variants)

#### Bug Fixes
- Fixed `rejectHandoff` incorrectly setting `acceptedBy` — now uses `resolvedBy` field
- Added `resolvedBy` field to handoffs schema; set on both accept and reject

#### Frontend Improvements
- Changed `organizationId` prop type from `string` to `Id<"organizations">` across all 12 components, removing unsafe `as` casts
- Replaced `console.error`/`alert` with `toast.error()` for consistent user-facing error handling
- Added `ErrorBoundary` component wrapping all dashboard tab contents
- Fixed `any` types in `Inbox.tsx` message styling and `Settings.tsx` org finder

#### Cleanup
- Renamed package from `flex-template` to `clawcrm`
- Deleted unused `src/lib/utils.ts`
- Typed `router.ts` helper functions — `jsonResponse` accepts `Record<string, unknown>`, typed `.find()` callbacks

## [0.2.0] - 2026-02-13

### Developer Tooling & AI Agent Support

- Added `convex-agent-plugins` submodule (18 best-practice rules, 7 skills, 2 agents)
- Created `CLAUDE.md` (root) — commands, architecture, mandatory Convex rules, skill/agent catalog
- Created `convex/CLAUDE.md` — backend file map, auth pattern, mutation side-effects checklist, index reference, HTTP API pattern
- Created `src/CLAUDE.md` — component tree, data fetching/mutation patterns, styling conventions
- Added PostToolUse hooks: auto-validate Convex functions for missing validators, auto-codegen after schema edits
- Added `convex/seed.ts` for development seeding

## [0.1.0] - 2026-02-11

### Initial MVP Release

#### Bug Fixes
- Fixed critical crash when Kanban board loaded with null `boardId` by using Convex `"skip"` pattern

#### Phase 1 — Core Functionality
- Added `activities` table to schema for lead activity tracking
- Created `convex/activities.ts` — getActivities, createActivity, addActivity (internal)
- Created `convex/auditLogs.ts` — getAuditLogs query with severity/entityType filters and pagination
- Added `updateLead` and `deleteLead` mutations to `convex/leads.ts`
- Wired activity logging into createLead, moveLeadToStage, assignLead, updateLeadQualification, sendMessage, requestHandoff, acceptHandoff
- Created `LeadDetailPanel` component with 3 tabs: Conversation, Details, Activity
- Created `CreateLeadModal` component with contact selection/creation
- Updated `KanbanBoard` with lead card click-to-open and "Create Lead" button
- Updated `AuditLogs` component to use real data with filters

#### Phase 2 — Complete CRUD
- Created `convex/fieldDefinitions.ts` — full CRUD for custom field definitions
- Created `convex/leadSources.ts` — full CRUD for lead sources
- Created `convex/webhooks.ts` — full CRUD for webhooks (admin only)
- Created `convex/dashboard.ts` — getDashboardStats query (pipeline stats, leads by source, team performance, pending handoffs, recent activities)
- Added `updateContact`, `deleteContact`, `getContact` to `convex/contacts.ts`
- Added `updateOrganization` mutation to `convex/organizations.ts`
- Created `DashboardOverview` component with summary cards, pipeline chart, team stats
- Added Dashboard tab as default tab in main Dashboard component
- Expanded `Settings` page with sections: General, API Keys, Custom Fields, Lead Sources, Webhooks

#### Phase 3 — HTTP API Expansion
- Expanded `convex/router.ts` with full REST API:
  - Lead endpoints: GET, update, delete, move-stage, assign, handoff
  - Contact endpoints: list, create, get, update
  - Conversation endpoints: list, get messages, send message
  - Handoff endpoints: list, pending, accept, reject
- Added CORS headers and OPTIONS preflight handlers
- Standardized error/success response format

#### Phase 4 — Polish
- Added Human/AI indicator badges on lead cards and assignee avatars
- Added message color coding by sender type: contact (gray), human (blue), AI (purple), internal notes (yellow dashed)
- Added CSV export to Audit Logs page
- Created `convex/webhookTrigger.ts` — webhook trigger system with HMAC signatures
- Wired webhook triggers into lead.created, lead.stage_changed, message.sent, handoff.requested events
