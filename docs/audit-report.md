# Relatorio de auditoria: codigo, seguranca e UX

Data: 2026-12-03
Escopo: backend Node/SQLite, frontend React, ingestao CSV/OFX/PDF/OCR, Open Finance, privacidade/LGPD, build/deploy e testes.

## Resumo

Nao foram encontradas vulnerabilidades criticas ou altas no estado atual do codigo. Os checks oficiais passaram. A auditoria resultou em duas correcoes de seguranca de severidade media, documentadas abaixo, e em verificacao manual de fluxos no navegador em desktop e mobile.

## Achados priorizados

### Critico

Nenhum.

### Alto

Nenhum.

### Medio

- M1 - Deteccao de HTTPS confiava em `X-Forwarded-Proto` mesmo sem proxy confiavel.
  - Arquivo: `src/server.ts`, funcao `secureRequest`.
  - Risco: um cliente direto podia forcar o cookie `__Host-`/`Secure`, atrapalhando a sessao.
  - Correcao: o header so e considerado quando `TRUST_PROXY_HOPS > 0`; usa o ultimo valor da cadeia; caso contrario usa apenas o estado TLS do socket.
  - Commit: `Seguranca: endurece deteccao de HTTPS e cookie malformado`.

- M2 - `decodeURIComponent` em `cookieValue` podia lancar em cookie malformado.
  - Arquivo: `src/server.ts`, funcao `cookieValue`.
  - Risco: requisicao com cookie invalido podia virar erro 500 em vez de ser tratada como sessao ausente.
  - Correcao: falha de decodificacao retorna string vazia.
  - Commit: mesmo commit acima.

- M3 - Importacao aceita corpo JSON de ate 12 MB e OCR pode ser custoso.
  - Arquivos: `src/server.ts`, `src/ingest/import.ts`, `src/ingest/ocr.ts`.
  - Risco residual: em modo local nao ha rate limit; um arquivo grande pode consumir memoria/CPU.
  - Mitigacao existente: limite de 8 MB para PDF, timeout de OCR, limites de rate limit na demo publica.
  - Status: documentado como residual; nao alterado para nao mudar o comportamento esperado de importacao.

- M4 - Contrato do agregador Open Finance nao foi exercitado contra a API real.
  - Arquivo: `src/openfinance/pluggy.ts`.
  - Risco residual: campos e rotas podem diferir da documentacao publica.
  - Status: testes usam servidor falso; ver secao de residuais.

### Baixo

- B1 - `account_balances` e global, nao escopado por sessao.
  - Arquivo: `src/db.ts`, funcoes `getAccountBalance` e `setAccountBalance`.
  - Impacto: em uso local com varias sessoes, saldos de conta podem se sobrescrever.
  - Status: nao afeta a demo publica, onde importacao e bloqueada.

- B2 - `allowedHost` ignora porta em origens loopback.
  - Arquivo: `src/server.ts`, funcao `allowedHost`.
  - Impacto: aceita qualquer porta em `localhost`, necessario para o Vite em desenvolvimento.
  - Status: comportamento intencional para dev; em deploy a origem e validada pelo host declarado.

- B3 - Mensagens genericas de erro retornam texto ao cliente.
  - Arquivo: `src/server.ts`, bloco `catch` do handler.
  - Impacto: nao ha stack trace, mas a mensagem pode expor detalhe interno de validacao.
  - Status: aceitavel; mensagens sao voltadas ao usuario.

- B4 - Auditoria formal de acessibilidade executada com Lighthouse e axe-core em desktop e mobile.
  - Resultado: Lighthouse acessibilidade 100/100; axe-core sem violacoes nas vistas principal, prova da consulta e modal.
  - Correcao aplicada: indicador de foco visivel restaurado para o campo de pergunta e para os campos do formulario manual, que tinham `outline: none` sem substituto suficiente.
  - Status: ver secao de UX e o commit de acessibilidade.

## Correcoes aplicadas

- `src/server.ts`: deteccao de HTTPS e cookie malformado.
- Commits locais criados, sem push.

## Checks oficiais

- `npm audit`: 0 vulnerabilidades.
- `npm ci`: executado com sucesso em 2026-12-03 apos encerrar os processos locais que mantinham arquivos travados. 108 pacotes adicionados, 109 auditados, 0 vulnerabilidades.
- `npm run typecheck`: limpo.
- `npm run build`: sucesso.
- `npm test`: 165/165 testes passando.
- `npm run eval`: 12/12 casos.
- `git diff --check`: sem saida.

## Verificacao no navegador

Fluxos exercitados manualmente com as ferramentas de preview do navegador:

- Desktop (1280x900): pagina inicial, consulta, lancamento manual, orcamento, exportacao PDF.
- Mobile (390x844): pagina inicial e layout responsivo.
- Erro de upload: importacao de PDF invalido retorna mensagem de erro.
- Evidencias salvas em `docs/audit-desktop-home.png`, `docs/audit-desktop-manual.png`, `docs/audit-desktop-query.png` e `docs/audit-mobile-home.png`.

Resultados observados:

- Lancamento manual foi criado e apareceu na lista.
- Orcamento foi definido para Supermercado.
- Consulta retornou valor calculado pelo SQLite.
- Exportacao PDF respondeu HTTP 200.
- Upload invalido retornou erro legivel.
- Nao foi observado overflow horizontal no mobile.

## Revisao de privacidade

Documentos em `docs/PRIVACIDADE.md`, `docs/ROPA.md`, `docs/RIPD.md`, `docs/CHECKLIST-PRIVACIDADE.md` e `web/public/privacidade.html` foram confrontados com o codigo de escopo por sessao, `/api/me`, `DELETE /api/me`, reset e retencao. Nao foram encontradas promessas implementadas de forma divergente nesta rodada; as tabelas de sessao continuam escopadas por `session_hash`.

## Itens residuais

1. Open Finance real: nao ha credenciais Pluggy validas no ambiente. Apenas o servidor falso e os testes de unidade foram exercitados. Validar campos, rotas e revogacao contra a API real antes de producao.
2. E2E automatizado: nao foi adicionado um suite Playwright ao repositorio. A verificacao foi feita com automacao de navegador equivalente e evidencias visuais.
3. OCR com PDF grande: exercitado com PDF sintetico de extrato escaneado no formato Caixa, com 1, 4 e 6 paginas e imagem de ate 24 MP. O OCR reconheceu o texto e o parse gerou lancamentos em menos de 5 s com timeout de 45 s; 6 paginas resultaram em 2 imagens ignoradas, conforme o teto de 4. Nao foi necessario ajustar limites ou timeout. Um extrato escaneado real ainda pode ter ruido de imagem e deve ser conferido em producao.
4. Rate limit local: o modo local nao aplica rate limit. Isso e esperado para desenvolvimento, mas deve ser considerado em qualquer exposicao publica sem `PUBLIC_DEMO`.
5. Acessibilidade formal: Lighthouse e axe-core executados em desktop e mobile; sem violacoes automaticas. A correcao aplicada foi o indicador de foco visivel em campos que usavam `outline: none`.

## Conclusao

A base esta estavel e os checks oficiais passam. As correcoes aplicadas reduzem risco de manipulacao de cookie e sessao em deploy com ou sem proxy. Os itens residuais dependem de credenciais externas ou de infraestrutura de teste que nao esta disponivel neste ambiente.
EOF