# RIPD: Relatório de Impacto à Proteção de Dados Pessoais

Projeto: Extrato Falado · Versão: 2 · Atualização: 3 de dezembro de 2026 · Responsável pela revisão: controlador (contato: eliascamposdev@gmail.com; [aviso de privacidade](PRIVACIDADE.md))

## 1. Descrição do tratamento

O Extrato Falado é um chat em português sobre extrato bancário. Fora da demo, é possível importar CSV/OFX/PDF, definir orçamentos e recorrências; na demo o visitante apenas consulta e registra lançamentos manuais. O planner é heurístico e offline por padrão; com `PLANNER=openai` e autorização `llm`, ele usa um provedor externo apenas para traduzir a pergunta em `QuerySpec`. Os números são sempre calculados pelo SQLite.

A demo pública em <https://extrato-falado.onrender.com> roda no Render (plano free, Oregon/EUA). A demo é ativada por `PUBLIC_DEMO=1`; fora dela (desenvolvimento local e testes), nada muda. Não há cadastro de usuário, analytics, telemetria nem fontes remotas de dados. O OCR com `tesseract.js` é local e o modelo `por.traineddata` é baixado no build do Docker.

Fora da demo, e com `PLUGGY_CLIENT_ID`/`PLUGGY_CLIENT_SECRET` configurados, também é possível conectar um banco pelo widget da Pluggy: o servidor emite um token de conexão, a senha e o MFA são digitados dentro do widget, num iframe do agregador, sem passar pelo código da página, e o agregador devolve o id da conexão, os dados da conta e os lançamentos dos últimos 12 meses. O app guarda o id do item, o rótulo da conta com os quatro últimos dígitos, o status e as datas; o id nunca é devolvido pela API, nem nas mensagens de erro. O servidor envia ao agregador o SHA-256 da sessão como `clientUserId`. Os lançamentos sincronizados entram em `transactions` com `session_hash` da sessão que pediu o sync, ficam visíveis para ela (somados aos dados globais da instalação) e apagam a amostra.

Os dados e as finalidades estão detalhados em [PRIVACIDADE.md](PRIVACIDADE.md) e [ROPA.md](ROPA.md).

## 2. Necessidade e proporcionalidade

O tratamento é necessário para a finalidade declarada: responder com precisão sobre um extrato e permitir a organização dos lançamentos. Medidas de minimização e proporcionalidade adotadas:

- pergunta limitada a 300 caracteres;
- planner heurístico por padrão, sem envio de dados a terceiros;
- LLM opcional, dependente de consentimento específico (`llm`);
- nenhum valor agregado passa pelo modelo; o SQLite produz os números;
- importação, edição do extrato, orçamentos e recorrências bloqueados na demo (`403`), eliminando a coleta de extrato real nela;
- redutor de `[CPF]`, `[CNPJ]`, `[RG]`, `[EMAIL]`, `[TELEFONE]` e `[NUMERO]` aplicado quando `REDACT_PII=1`;
- isolamento de manuais, consentimentos e lançamentos sincronizados do Open Finance por `extrato_sid` (HTTP) ou `__Host-extrato_sid` (HTTPS), com o servidor guardando apenas o SHA-256 do cookie;
- consentimento prévio e retirada facilitada; direitos acessíveis por `/api/me`, `DELETE /api/me` e `DELETE /api/consent`;
- retenção de 30 dias para registros com `session_hash` (manuais, consentimentos e extrato sincronizado), com purga automática em qualquer modo; importações de arquivo não são isoladas por sessão e dependem de `POST /api/reset`;
- `/api/reset` com modos explícitos: `imported` (padrão) apaga só transações importadas, `sample` restaura a amostra e `all` cobre todas as tabelas; modo inválido é recusado;
- `/api/health` sem contagens, contas e fontes na demo pública; rate limit em memória e logs sem dados pessoais.

Alternativa menos impactante recomendada ao visitante: usar a demo apenas para consulta e lançamentos manuais, ou rodar o projeto localmente com a amostra fictícia; nunca importar extrato real em instância compartilhada.

## 3. Riscos identificados

| ID | Risco | Impacto | Probabilidade | Observação |
|---|---|---|---|---|
| R-1 | Exposição de extrato real em instância compartilhada com importação aberta | Alto | Baixa | Na demo a importação está bloqueada; o risco remanescente exige uma instância fora da demo com dados reais |
| R-2 | PII de terceiros em descrições importadas fora da demo: nomes não são removidos pelo redutor de padrões | Médio/alto | Baixa | Sem importação na demo, só se aplica a instâncias locais compartilhadas; descrições de Caixa/BB/PicPay/Santander são citadas no mapeamento |
| R-3 | Transferência internacional e compartilhamento com Render e provedor de LLM sem instrumento contratual verificado | Médio | Média | Base prevista: cláusulas-padrão da Res. CD/ANPD nº 19/2024; formalização é responsabilidade do controlador |
| R-4 | Exposição adicional em PDFs exportados e em mensagens de erro de importação, que replicam descrições, SQL, parâmetros, `QuerySpec`, saldos e entradas inválidas | Médio | Média | Depende também do que o visitante faz com o arquivo baixado |
| R-5 | Perda ou indisponibilidade de dados importados no plano free (sem disco persistente; reciclagem por dormência/redeploy) | Médio (disponibilidade) | Alta | Baixo impacto para dados fictícios de demonstração |
| R-6 | Acesso indevido à sessão de outro visitante | Médio | Baixa | Cookie `HttpOnly`/`Secure`/`SameSite=Lax`; hash SHA-256 no servidor; isolamento por sessão para registros manuais e extrato sincronizado |
| R-7 | Dado sensível por inferência (art. 5, II e art. 11, §1º) presente em descrição importada | Alto | Baixa | O banner não coleta consentimento específico para dado sensível; a orientação é não importar esse arquivo |
| R-8 | Consentimento inválido por informação insuficiente ou ausência de prova | Médio | Baixa | Banner bloqueia os manuais; registro com timestamp em `consents`; aviso precisa ser mantido atualizado |
| R-9 | Credencial bancária e token de conexão manipulados na página ou por terceiro | Alto | Baixa | O Open Finance só existe fora da demo, com agregador configurado; a senha é digitada no widget da Pluggy, o token vive só em memória e a CSP libera apenas as três origens do agregador. O script do widget vem de `cdn.pluggy.ai` sem SRI e roda na origem do app: a CSP limita as origens, não o conteúdo do script |

## 4. Mitigações: implementado x pendente

### Implementado (conforme decisões de implementação)

| Risco atendido | Medida |
|---|---|
| R-1, R-6 | Demo por `PUBLIC_DEMO=1`, com importação e edição do extrato bloqueadas; cookie anônimo `extrato_sid` com SHA-256 no servidor; isolamento de lançamentos manuais e consentimentos por sessão; aviso explícito de que a demo é compartilhada |
| R-2, R-7 | Redutor de CPF/e-mail/sequências longas mantido como defesa em profundidade; risco de nomes de terceiros documentado como residual para instâncias com importação aberta |
| R-3 | Aviso sobre Render (EUA/Oregon), LLM opcional e base contratual via Res. CD/ANPD nº 19/2024; consentimento separado para `llm` |
| R-4, R-6 | `/api/health` sem contagens/contas/fontes na demo, `publicDemo: true` e `ephemeral` calculado; rate limit de 30 consultas/min, 120 requisições/min por hash de sessão e 300/min por IP (em memória, sem log); eventos sem dados pessoais em log; aviso sobre PDFs e erros |
| R-5 | TTL de 30 dias (`RETENTION_DAYS`) para registros com `session_hash`, incluindo o extrato sincronizado, com purga automática em qualquer modo; dados locais sem sessão dependem de ação manual. `/api/reset`: padrão `imported` remove as transações importadas no alcance da sessão, `sample` restaura a amostra e `all` cobre todas as tabelas |
| R-8 | Banner de consentimento com `privacy`, `over18`, `shareNotice`, `llm`, registrado com timestamp; retirada por `DELETE /api/consent`; direitos via `GET/DELETE /api/me` |
| R-9 | Token de conexão só na memória da página; widget em iframe do agregador para digitar a senha; `external_id` removido das respostas (`toPublicItem`) e das mensagens de erro do agregador, que trazem só o status; CSP restrita a `cdn.pluggy.ai`, `connect.pluggy.ai` e `api.pluggy.ai`; rate limit de 20/min no connect, 10/min no registro e 6/min no sync; credenciais do agregador só no servidor; ao agregador vai o SHA-256 da sessão como `clientUserId`, nunca o cookie |

### Pendências do controlador

1. Formalizar/verificar instrumentos contratuais e cláusulas-padrão (Res. CD/ANPD nº 19/2024) com Render e com cada provedor de LLM efetivamente usado; manter registro das entidades compartilhadas.
2. Publicar os dados completos de identificação do controlador; o e-mail de contato já está publicado e não há DPO designado.
3. Para instâncias com importação aberta, avaliar remoção ou ofuscação de nomes de terceiros nas descrições e revisar a exposição de saldos/entradas inválidas em mensagens de erro.
4. Definir e documentar prazo/critérios de retenção dos logs operacionais sem dados pessoais; o limite de requisições usa hash de sessão e IP apenas em memória, sem gravar nem logar o endereço.
5. Para uso com extrato real, migrar para instância privada ou persistente com controle de acesso; a demo pública não aceita importação.
6. Revisar PDFs exportados antes de compartilhá-los e orientar o visitante sobre o conteúdo replicado.
7. Formalizar e verificar o instrumento com o agregador de Open Finance e documentar onde ele processa os dados; o app não guarda senha, mas a credencial é digitada dentro do widget dele. Confirmar também o contrato com o agregador antes de usar o recurso com dados reais, o tratamento que ele dá ao `clientUserId` (hash da sessão) e o efeito real da exclusão local: apagar a linha de `of_items` não revoga a conexão no agregador, e a revogação pela tela não apaga a linha.

## 5. Conclusão

Para a **demo pública**, os riscos residualmente aceitáveis são: exposição de arquivos exportados pelo próprio visitante, natureza compartilhada da instância e instituições contratuais ainda não formalizadas. Como a demo não importa arquivos, não há dados de extrato globalmente visíveis nela; o isolamento por sessão protege os lançamentos manuais.

O tratamento **não deve ser considerado adequado para extrato bancário real** enquanto as pendências 1, 2 e 5 não forem resolvidas. O uso local, com planner heurístico e amostra fictícia, é a via recomendada.

## 6. Revisão

Este RIPD deve ser revisado quando houver mudança de finalidade, de provedores, de hospedagem, de configuração de persistência ou de mecanismos de consentimento, e ao menos uma vez ao ano. Registre a data e o responsável da revisão no repositório e comunique alterações relevantes pelo e-mail de contato.
