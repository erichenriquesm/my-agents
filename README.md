# my-agents

Experimento de construção de agentes de IA com [Mastra](https://mastra.ai), Bun e Postgres. O projeto explora ferramentas, memória por usuário, busca em uma base de conhecimento e avaliação de respostas por meio de um agente de clima acessível por API.

## A PoC no Mastra Studio

### Agente de clima

O agente usa o Open-Meteo para consultar condições atuais e previsões. A API recebe uma mensagem e um `user_id`, recupera o contexto daquele usuário e devolve texto pronto para encaminhar.

![Agente de clima registrado no Mastra Studio](docs/images/studio-agente.png)

### Base de conhecimento compartilhada

Os Markdown em `knowledge/` são sincronizados com o Postgres a cada início do servidor. O agente usa a busca no Knowledge para responder a perguntas sobre o conteúdo do repositório.

![Grafo e página da base de conhecimento no Mastra Studio](docs/images/studio-knowledge.png)

### Avaliação de respostas

O scorer compara o local e as medições citadas na resposta com os dados retornados pela ferramenta de clima. Traces e métricas permitem inspecionar a execução no Studio.

![Scorer de precisão das respostas meteorológicas no Mastra Studio](docs/images/studio-scorer.png)

## Arquitetura do agente

```mermaid
flowchart LR
    I["Integração HTTP"] --> API["API de clima"]
    API --> A["Weather Agent no Mastra"]
    A --> L["Modelo OpenAI"]
    A --> W["Ferramenta Open-Meteo"]
    A --> K["Busca e leitura no Knowledge"]
    A --> M["Memória de conversa"]
    K --> P["PostgreSQL"]
    M --> P
    D["Markdown em knowledge/"] -->|Sincronização na inicialização| K
```

- **Modelo e ferramentas.** O agente usa `openai/gpt-5.4-nano`. A ferramenta `lookupWeather` consulta o Open-Meteo para localizar cidades e obter condições atuais ou previsões. A rota valida a resposta estruturada do agente e exige um resultado compatível da ferramenta para devolver conteúdo meteorológico. A ferramenta de pausa de agendamentos é registrada no Mastra separadamente. [Agente](src/mastra/agents/weatherAgent.ts) · [Ferramenta de clima](src/mastra/tools/weatherTool.ts) · [Composição do serviço](src/mastra/index.ts)
- **Memória.** A rota deriva os identificadores de recurso e thread de um hash do `user_id`. O Mastra usa até as 20 mensagens mais recentes como contexto de conversa e persiste os dados no PostgreSQL. A integração fornece o identificador e precisa manter a associação correta com seu próprio usuário. O bloqueio de turnos simultâneos é local ao processo. [API e endereçamento da memória](src/mastra/api/weatherMessages.ts)
- **Recuperação de conhecimento.** O agente consulta a base compartilhada por palavras-chave e lê uma página encontrada para fundamentar respostas sobre o repositório. A unidade de sincronização é um arquivo Markdown por página e a base compartilhada é exposta ao agente para leitura. Esse pipeline usa recuperação lexical pelo Knowledge. [Configuração da base](src/mastra/knowledge/repositoryKnowledge.ts) · [Factory do agente](src/mastra/agents/createRepositoryAgent.ts)

## Execução local

A execução requer Bun, Node.js 22.13 ou superior para o CLI do Mastra e Docker Compose para o PostgreSQL local.

```sh
bun install
cp .env.example .env
bun run db:up
bun run dev
```

Antes de iniciar o servidor, o `.env` precisa definir `OPENAI_API_KEY`, `WEATHER_API_KEY` e ao menos um administrador em `STUDIO_ADMIN_USERS`. O `DATABASE_URL` de exemplo aponta para o Postgres do Compose. [Variáveis de exemplo](.env.example) · [Configuração do Postgres](docker-compose.yml)

## API do agente de clima

A integração autentica com `WEATHER_API_KEY`, que pode ser gerada com `openssl rand -hex 32`. A ferramenta consulta o endpoint público do Open-Meteo sem chave.

```sh
# Teste manual com provedores reais. Gera consumo na OpenAI.
curl -sS http://localhost:4111/v1/weather/messages \
  -H "x-api-key: ${WEATHER_API_KEY}" \
  -H 'content-type: application/json' \
  --data '{"user_id":"contato-42","input":"Qual a previsão para Recife, Brasil, amanhã?"}'
```

Disponibilize a variável `WEATHER_API_KEY` no shell que executar o exemplo. Em HTTP 200, encaminhe o campo `response`. Use o mesmo `user_id` para perguntas de acompanhamento da mesma pessoa. Mensagens simultâneas para o mesmo identificador podem receber 409.

Na publicação, use HTTPS no proxy. No host público da integração, encaminhe somente `POST /v1/weather/messages`. Para administrar o serviço, use o host do Studio protegido pelo login. A API nativa do Mastra inclui rotas de agente, ferramenta e memória. O contrato de lançamento usa uma réplica e uma chave por ambiente.

Em desenvolvimento e produção, o Studio autenticado exibe os traces e métricas das novas chamadas da API de clima, incluindo entrada e saída. Memória, avaliações e observabilidade usam o Postgres de `DATABASE_URL`. Traces e métricas ficam no esquema `mastra_observability`. A conta do Postgres precisa poder criar o esquema e as tabelas de observabilidade.

O scorer `weather-accuracy` avalia as chamadas da API de clima em desenvolvimento, sem usar outro modelo. A nota de 0 a 1 compara a cidade e as medições com unidade citadas na resposta aos resultados da ferramenta naquele turno. Esclarecimentos sem dados meteorológicos ficam fora da média. A nota mede correspondência com os valores consultados. Verificar a previsão contra o clima observado ou associar cada valor ao dia exato fica fora do escopo do scorer.

## Base de conhecimento do repositório

Use a skill `$ingerir-conhecimento` no Codex para transformar uma fonte em Markdown ou atualizar o documento que já trata daquele assunto. Os arquivos ficam em `knowledge/`, com nomes em kebab-case e um título H1. Mantenha o nome do arquivo ao atualizar o mesmo assunto.

A cada subida do servidor, o Mastra sincroniza os arquivos com o Knowledge no Postgres. Arquivos novos criam páginas, alterações atualizam a página existente e arquivos iguais são ignorados. A exclusão de um arquivo remove a página criada pela sincronização. Os agentes do projeto usam `createRepositoryAgent` para consultar a mesma base por palavras-chave, em modo somente leitura. O agente de clima usa o Open-Meteo para dados atuais.

O script `bun run build` inclui a pasta `knowledge/` no artefato de produção, fora dos arquivos públicos do servidor. Em desenvolvimento, o servidor lê a pasta do repositório ao iniciar. Reinicie `bun run dev` após alterar somente os Markdown para sincronizá-los.

## Login do Mastra Studio

Gere um token para cada administrador com `openssl rand -hex 32`. Configure `STUDIO_ADMIN_USERS` com um array JSON no gerenciador de segredos ou no `.env` local. Substitua os valores de exemplo por tokens gerados:

```dotenv
STUDIO_ADMIN_USERS='[{"id":"admin-1","name":"Administrador 1","token":"SUBSTITUA_PELO_TOKEN_1"},{"id":"admin-2","name":"Administrador 2","token":"SUBSTITUA_PELO_TOKEN_2"}]'
```

Mantenha pelo menos uma conta em `STUDIO_ADMIN_USERS`. No Studio, informe um e-mail no formulário e use o token individual no campo de senha. A conta é identificada pelo token. Todas essas contas têm acesso administrativo. Para revogar um acesso, remova a entrada correspondente e reinicie o servidor.

`bun run dev` disponibiliza o Studio local. Em produção, `bun run build` inclui o Studio no artefato e `bun run start` serve a interface junto com a API. As rotas nativas do Mastra exigem autenticação. O endpoint de clima mantém a credencial própria `WEATHER_API_KEY` no cabeçalho `x-api-key`. Use HTTPS ao acessar o Studio em produção.

## Testes

```sh
bun test
```

A suíte cobre validação e autenticação da API, isolamento de conversas, resolução de locais, formatação dos dados meteorológicos e pontuação de respostas. Os testes com PostgreSQL exercitam a sincronização de páginas e a persistência de memória e observabilidade. Para incluí-los, `WEATHER_TEST_DATABASE_URL` deve apontar para um banco descartável. O exemplo HTTP acima é a verificação manual com OpenAI e Open-Meteo reais. [Testes](test/)
