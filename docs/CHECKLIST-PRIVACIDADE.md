# Checklist de privacidade para futuras alterações

Use antes de mexer em rotas, banco, interface ou textos LGPD. A regra é simples: se o dado muda de escopo, de prazo ou de destino, todos os documentos e testes precisam acompanhar.

## 1. Escopo do dado

- [ ] O dado é da sessão ou global? Dados da sessão usam `session_hash` (cookie `extrato_sid` em HTTP, `__Host-extrato_sid` em HTTPS, com SHA-256). Lançamentos sincronizados pelo Open Finance usam `session_hash` e entram em `/api/me`; importação de arquivo e amostra são globais por instalação e **não** entram em `/api/me`.
- [ ] Se entrou uma tabela nova, ela foi incluída em `sessionData`, `deleteSessionData` e, se for dado de sessão, em `deleteExpiredSessionData` (`src/privacy.ts`)? `of_items` e `consents` já estão nas três e em `clearAllUserData`.
- [ ] Se for dado de sessão, a consulta filtra por `session_hash`? Rotas novas precisam passar o `scope` de `sessionScope(req, res)`.
- [ ] Se for global, a documentação diz explicitamente que não é isolado por visitante?
- [ ] Se um identificador novo sai do servidor para um terceiro (por exemplo o `clientUserId` do agregador de Open Finance), ele está descrito no aviso, no ROPA e no RIPD?

## 2. Demo pública (`PUBLIC_DEMO=1`)

- [ ] A rota nova é leitura ou escrita do visitante? Escrita fora de manuais/consentimento deve continuar respondendo `403` pelo guard em `src/server.ts`.
- [ ] Se a rota faz envio a terceiro, ela depende do consentimento `llm`? Sem ele, o planner heurístico permanece (`plannerFor`).
- [ ] Rota que fala com o agregador de Open Finance continua respondendo `403` na demo e só aparece com credenciais no servidor?
- [ ] Nenhuma rota nova cai em modo destrutivo com valor inválido: enumere os valores aceitos, recuse qualquer outro com `400` antes de qualquer `DELETE`/`UPDATE` amplo.
- [ ] Nenhuma contagem, conta ou fonte do extrato vazou no `/api/health` da demo.
- [ ] Com `HOST` não-loopback, o servidor só sobe com `APP_PASSWORD` ou `PUBLIC_DEMO=1` (`unsafeDeployReason` em `src/deploy.ts`)?
- [ ] Em HTTPS o cookie de sessão sai como `__Host-` com `Secure` e sem `Domain`?

## 3. Retenção e reset

- [ ] A purga de 30 dias roda em qualquer modo e só apaga registros com `session_hash` (`deleteExpiredSessionData`), inclusive `transactions` sincronizadas; dados locais sem sessão continuam dependendo de `POST /api/reset` ou exclusão manual.
- [ ] Se o prazo mudou, `RETENTION_DAYS`, o cookie e os textos (README, aviso em HTML, PRIVACIDADE, ROPA, RIPD) foram atualizados juntos?
- [ ] `/api/reset` manteve os modos `imported`, `sample` e `all` com valor inválido recusado? O padrão continua `imported`, o menos destrutivo.
- [ ] Se uma tabela nova puder conter dado sensível, ela entrou em `clearAllUserData` (`src/privacy.ts`, modo `all`)?

## 4. Documentação e interface

- [ ] Aviso de privacidade (`docs/PRIVACIDADE.md`), ROPA, RIPD e a versão HTML (`web/public/privacidade.html`) concordam entre si e com o código.
- [ ] Se um terceiro novo recebe dados (agregador de Open Finance, LLM), o compartilhamento entrou na seção 7 do aviso (md e HTML), no ROPA e no RIPD, com o que sai e o que nunca sai do app?
- [ ] O e-mail de contato está correto: **eliascamposdev@gmail.com**.
- [ ] Capitalização restrita à interface: código, comandos e nomes de arquivo permanecem minúsculos.
- [ ] Nenhum travessão longo (U+2014) foi reintroduzido; meios-travessões (U+2013) de intervalo e código são permitidos.

## 5. Validação antes do push

- [ ] `npm test`, `npm run typecheck`, `npm run build` e `git diff --check` passaram.
- [ ] Teste novo cobre o comportamento de privacidade alterado (isolamento entre sessões, consentimento, retenção, modo inválido).
- [ ] Se a contagem de testes mudou, README e perfil do GitHub foram atualizados. O LinkedIn **nunca** recebe número de testes.
- [ ] Render respondeu `ok: true` com `publicDemo: true` após o deploy, e `/privacidade.html` está no ar.

## Armadilhas já encontradas

- `kind`, `applyAll`, `internalTransfer` e `refund` só ativam com valores estritos; typo não pode virar ação global.
- A importação apaga a amostra (`source='sample'`) após um arquivo reconhecido, mas nunca apaga dado importado por causa de parâmetro inválido.
- `source=all` é leitura ampla, não modo de exclusão.
- O `/api/reset` não existe na demo (responde `403`), então a validação do modo só é observável fora dela.
- O id do agregador (`external_id`) fica no banco mas nunca sai numa resposta: use `toPublicItem`, nunca a linha crua, e não monte mensagem de erro com o caminho da requisição ao agregador (`?itemId=`, `/items/<id>`).
- Revogar uma conexão na tela (`DELETE /api/openfinance/items/:id`) apaga a conexão no agregador e **não** apaga a linha de `of_items`, que fica com `status='revoked'`. Apagar a linha (purga de 30 dias, `DELETE /api/me`, `/api/reset` modo `all`) **não** revoga a conexão no agregador. Nenhum texto pode prometer as duas coisas ao mesmo tempo.
- No Open Finance, a senha do banco é digitada dentro do widget da Pluggy; nada de formulário próprio para credencial, nem token em `localStorage`, cookie, URL ou log.
