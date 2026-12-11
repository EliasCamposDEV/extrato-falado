# AGENTS.md

Convenções deste repositório para qualquer agente ou pessoa que mexa no código.

## Commits

- Commit não leva atribuição de ferramenta: sem `Co-Authored-By: Codebuff`, sem `Generated with Codebuff` e sem qualquer outro rodapé de coautor. A mensagem termina no próprio texto.
- Assunto curto em português, no estilo do histórico (`Open Finance: ...`, `docs: ...`, `UI: ...`), e corpo explicando por que a mudança foi feita, não o que o diff já mostra.
- Um assunto por commit: código, documentos e textos de privacidade não se misturam no mesmo commit quando são mudanças independentes.
- Nada de travessão U+2014 nas mensagens de commit nem nos documentos. Use vírgula, dois-pontos, parênteses ou hífen.

## Antes de commitar

- `npm test` passa (é o comando do CI: `npm ci`, `npm run typecheck`, `npm run build`, `npm test`, `npm run eval`).
- `npm run typecheck` limpo quando o commit toca TypeScript.
- `git diff --check` sem saída, para não levar espaço sobrando.
- Verificar o que entrou com `git status` e `git diff --stat`; nunca commitar arquivo alheio ao assunto.

## Branch e PR

- Mudança pesada (feature, refactor, mudança de comportamento, bump de dependência major, mudança que toca vários arquivos) vai em branch própria, nunca direto na `main`.
- Mudança leve (typo, ajuste de uma linha em doc ou comentário) pode ir direto na `main`.
- Nome da branch: `tipo/descricao-curta`, com tipo em `feat`, `fix`, `docs`, `ci`, `chore` ou `refactor`. Exemplo: `feat/filtro-por-mes`.
- Fluxo:

  ```
  git switch -c feat/minha-mudanca
  # trabalho...
  git push -u origin feat/minha-mudanca
  gh pr create --fill
  gh pr merge --merge --delete-branch
  ```

- Merge só com o CI verde (`npm ci`, `npm run typecheck`, `npm run build`, `npm test`, `npm run eval`). Apagar a branch depois do merge.

## Push

- Só com pedido explícito do dono do repositório. Commits locais ficam locais até lá.
- Sem `git push --force` e sem reescrever histórico já enviado.

## Textos

- Documentos e mensagens de tela seguem a identidade visual e o vocabulário do app.
- Mensagens de tela levam acento; mensagens internas de log ficam em ASCII.
- Afirmação sobre dados pessoais nos documentos de privacidade (`docs/ROPA.md`, `docs/RIPD.md`, `docs/PRIVACIDADE.md`, `web/public/privacidade.html`) precisa corresponder ao código. Prometer o que a implementação não faz é bug de privacidade.
