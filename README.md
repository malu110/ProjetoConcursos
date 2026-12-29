# ConcursoFoco

Aplicativo web instalável (PWA) em **português do Brasil** para estudar para concursos com flashcards, questões, plano diário e revisão espaçada.  
Funciona **sem login, sem servidor e sem banco remoto** — todos os dados ficam no **IndexedDB** do próprio celular.

## Recursos
- HTML, CSS e JavaScript puros, sem etapa de build e com caminhos relativos (pronto para GitHub Pages).
- Modo escuro limpo, foco em uma coisa por tela, blocos curtos de 5 itens, botão grande **Começar agora**, timer opcional (25 min / 5 min / 25 min) e pausa sem perder o ponto.
- **Dia difícil**: apenas 5 questões e conta como dia feito. Dias perdidos não acumulam (o plano redistribui).
- **Repetição espaçada**: erro volta no fim da sessão e depois em 1, 3, 7 e 14 dias; errou de novo, volta ao início; sai da fila após 3 acertos seguidos em dias diferentes.
- **Vários concursos**, cada um com edital, cargo, data da prova, plano e progresso próprios.
- Leitura de **edital em PDF** no navegador (`pdf.js`), com aviso de páginas sem texto e conferência/edição antes de salvar.
- Leitura de **provas antigas e gabaritos em PDF**: associa pelo número, ignora anuladas, nunca inventa gabarito e marca questões que citam imagem/tabela para conferência.
- **IA opcional (Gemini)** com chave salva apenas no aparelho (modelo configurável, padrão `gemini-3.5-flash-lite`) ou **modo sem chave** (copiar prompt + colar JSON).
- **Backup em JSON** (exportar/importar) com lembrete semanal. A chave de API **nunca** entra no backup nem no código.

---

## Como publicar no GitHub Pages
1. Suba todos os arquivos deste projeto para a branch `main` do repositório (ex.: `https://github.com/malu110/ProjetoConcursos`).
2. No GitHub, abra o repositório → **Settings** → **Pages**.
3. Em **Build and deployment**, selecione:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` / `/ (root)`
4. Clique em **Save** e aguarde 1–2 minutos.
5. Seu site ficará disponível em: `https://malu110.github.io/ProjetoConcursos/`.

---

## Como instalar nos celulares

### Android (Chrome)
1. Abra `https://malu110.github.io/ProjetoConcursos/` no **Chrome**.
2. Toque no menu **⋮** (três pontos no canto superior direito).
3. Toque em **Instalar app** (ou **Adicionar à tela inicial**).
4. Confirme e abra pelo ícone criado na tela inicial.

### iPhone (Safari)
1. Abra `https://malu110.github.io/ProjetoConcursos/` no **Safari** (precisa ser o Safari).
2. Toque no botão **Compartilhar** (quadrado com seta para cima).
3. Role e toque em **Adicionar à Tela de Início**.
4. Confirme o nome e toque em **Adicionar**.

> Depois de abrir uma vez com internet, o app funciona **offline** para revisar e responder seus flashcards e questões. (A leitura de novos PDFs via `pdf.js` e chamadas à API do Gemini exigem internet.)

---

## Como criar a chave da API do Gemini (opcional)
Cada pessoa deve criar e guardar a própria chave em **Ajustes → API do Gemini**:
1. Acesse [Google AI Studio](https://aistudio.google.com/apikey) e faça login com sua conta Google.
2. Clique em **Create API key** (Criar chave de API).
3. Copie a chave gerada.
4. No app, abra **Ajustes**, cole a chave, mantenha o modelo padrão (`gemini-3.5-flash-lite`) e toque em **Salvar chave**.

> **Segurança:** nunca cole sua chave no código ou no GitHub. No ConcursoFoco ela fica gravada apenas no navegador do seu celular e é automaticamente excluída do arquivo de backup.
