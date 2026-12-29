// ai-pdf.js — Leitura de PDF no navegador (pdf.js), provas antigas, Gemini API e modo sem chave.

const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

let pdfjsLoadPromise = null;

function loadPdfJs() {
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    return Promise.resolve(window.pdfjsLib);
  }
  if (pdfjsLoadPromise) return pdfjsLoadPromise;
  pdfjsLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PDFJS_CDN;
    script.onload = () => {
      if (!window.pdfjsLib) {
        reject(new Error('Não foi possível iniciar o leitor de PDF.'));
        return;
      }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      resolve(window.pdfjsLib);
    };
    script.onerror = () => {
      pdfjsLoadPromise = null;
      reject(new Error('Sem internet para carregar o leitor de PDF. Tente conectado ou cole o texto manualmente.'));
    };
    document.head.appendChild(script);
  });
  return pdfjsLoadPromise;
}

async function readPdfFile(file, onProgress) {
  const lib = await loadPdfJs();
  const buf = await file.arrayBuffer();
  const pdf = await lib.getDocument({ data: buf }).promise;
  const pages = [];
  const emptyPages = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    if (onProgress) onProgress(p, pdf.numPages);
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const lines = [];
    let lastY = null;
    for (const item of content.items) {
      const str = item.str || '';
      const y = item.transform ? Math.round(item.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) lines.push('\n');
      else if (lines.length && !lines[lines.length - 1].endsWith('\n') && !lines[lines.length - 1].endsWith(' ')) lines.push(' ');
      lines.push(str);
      lastY = y;
    }
    const text = lines.join('').replace(/[ \t]{2,}/g, ' ').trim();
    if (text.length < 15) emptyPages.push(p);
    pages.push({ page: p, text });
  }

  return {
    numPages: pdf.numPages,
    pages,
    emptyPages,
    fullText: pages.map((p) => `--- Página ${p.page} ---\n${p.text}`).join('\n\n')
  };
}

// ---------- Gemini API ----------
function friendlyGeminiError(status, rawMsg) {
  if (status === 400) return 'Pedido recusado pelo Gemini. Verifique se o nome do modelo está correto em Ajustes.';
  if (status === 401 || status === 403) return 'Chave de API inválida ou sem permissão. Confira sua chave em Ajustes.';
  if (status === 404) return 'Modelo não encontrado. Confira o nome do modelo em Ajustes (padrão: gemini-3.5-flash-lite).';
  if (status === 429) return 'Limite de uso atingido por agora. Aguarde alguns minutos e tente novamente (ou use o modo copiar prompt).';
  if (status >= 500) return 'O serviço do Gemini está instável agora. Tente novamente mais tarde.';
  return rawMsg || 'Não foi possível falar com a IA agora. Tente novamente mais tarde.';
}

async function callGemini({ prompt, apiKey, model }) {
  if (!apiKey) throw new Error('Nenhuma chave de API configurada. Digite em Ajustes ou use o modo "Copiar prompt".');
  const m = (model || window.DEFAULT_MODEL).trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 8192,
          responseMimeType: 'application/json'
        }
      })
    });
  } catch {
    throw new Error('Sem conexão com a internet para acessar o Gemini. Tente quando estiver online.');
  }

  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const msg = data && data.error && data.error.message ? data.error.message : '';
    throw new Error(friendlyGeminiError(res.status, msg));
  }

  const text = data && data.candidates && data.candidates[0] &&
    data.candidates[0].content && data.candidates[0].content.parts
    ? data.candidates[0].content.parts.map((p) => p.text || '').join('')
    : '';
  if (!text) throw new Error('A IA respondeu vazio. Tente novamente.');
  return text;
}

function extractJson(raw) {
  let s = String(raw || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s);
  } catch {
    const firstObj = s.indexOf('{');
    const lastObj = s.lastIndexOf('}');
    const firstArr = s.indexOf('[');
    const lastArr = s.lastIndexOf(']');
    if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj) && lastArr > firstArr) {
      return JSON.parse(s.slice(firstArr, lastArr + 1));
    }
    if (firstObj !== -1 && lastObj > firstObj) {
      return JSON.parse(s.slice(firstObj, lastObj + 1));
    }
    throw new Error('O texto colado não é um JSON válido. Copie apenas a resposta em JSON da IA.');
  }
}

// ---------- Prompts ----------
function splitEditalText(editalText, maxChars = 28000, cargo = '') {
  const pages = String(editalText || '').split(/(?=--- P.{0,2}gina \d+ ---)/g).filter(Boolean);
  const terms = [/conte.{0,2}do program.{0,2}tico/i, /conhecimentos gerais/i, /conhecimentos espec.{0,2}ficos/i, /anexo/i, /quadro de provas/i, /data da prova/i, /cargo/i];
  if (cargo.trim()) terms.unshift(new RegExp(cargo.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  const ranked = pages.map((text, index) => ({ text, index, score: terms.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0) }) ).sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = ranked;
  chosen.sort((a, b) => a.index - b.index);
  const chunks = [];
  let current = '';
  for (const page of chosen) {
    let remaining = page.text + '\n\n';
    while (remaining.length) {
      const room = maxChars - current.length;
      if (room <= 0) { chunks.push(current); current = ''; continue; }
      const take = Math.min(room, remaining.length);
      current += remaining.slice(0, take);
      remaining = remaining.slice(take);
      if (current.length >= maxChars) { chunks.push(current); current = ''; }
    }
  }
  if (current) chunks.push(current);
  return { chunks, totalPages: pages.length, analyzedPages: chosen.length, totalChars: String(editalText || '').length,
    analyzedChars: chosen.reduce((n, p) => n + p.text.length, 0), omittedPages: pages.length - chosen.length };
}

function buildEditalPrompt(editalText, cargo, options = {}) {
  const fullText = String(editalText || '');
  const analysis = options.part ? splitEditalText(fullText, 28000, cargo || '') : null;
  const part = options.part ? Math.min(Math.max(1, options.part), analysis.chunks.length || 1) : null;
  const promptText = part ? analysis.chunks[part - 1] : fullText;
  return `Você é um assistente especialista em editais de concursos públicos brasileiros.
Analise o texto do edital abaixo para o cargo: "${cargo || 'Cargo principal mencionado no edital'}".

Responda SOMENTE com JSON válido neste formato exato:
{
  "nome": "Nome curto do concurso / órgão",
  "cargo": "Nome do cargo escolhido",
  "dataProva": "AAAA-MM-DD ou vazio se não constar",
  "formatoAlternativas": "5 (A-E)" ,
  "oQueLevar": ["Item escrito no edital"],
  "inscricao": {"inicio": "AAAA-MM-DD ou vazio", "fim": "AAAA-MM-DD ou vazio", "pagamentoAte": "AAAA-MM-DD ou vazio", "linkOficial": "URL ou vazio"},
  "materias": [
    {
      "nome": "Língua Portuguesa",
      "tipo": "geral",
      "questoes": 10,
      "peso": 1,
      "topicos": ["Interpretação de texto", "Concordância verbal"]
    }
  ]
}

Regras:
- Leia o texto ${part ? `da parte ${part} de ${analysis.chunks.length}` : 'inteiro'}, inclusive todos os anexos no final. Liste cada disciplina separadamente e todos os tópicos, sem resumir ou omitir.
- Divida conhecimentos específicos por assunto em tópicos separados.
- Extraia itens de "O que levar" e datas/link de inscrição e pagamento somente quando estiverem escritos. Nunca invente, deduza ou complete informação ausente; use lista vazia ou texto vazio.
- Se a informação estiver ambígua, preserve o texto e marque a matéria com "precisaConferencia": true para a pessoa conferir.
- "tipo" deve ser "especifica" (conhecimentos específicos do cargo) ou "geral".
- Não estime número de questões nem peso: use null quando não estiverem escritos.
- Extraia todos os tópicos cobrados para o cargo escolhido em português claro.
- Não invente data da prova se não estiver escrita no edital.

TEXTO ${part ? `DA PARTE ${part}` : 'COMPLETO'} DO EDITAL (${promptText.length} caracteres${part ? '' : '; não omita o final'}):
${promptText}`;
}

function buildTopicBatchPrompt({ concursoNome, cargo, materia, topico, formatoAlternativas, qtdFlashcards = 3, qtdQuestoes = 3 }) {
  const isCertoErrado = /certo|errado|cebraspe|cespe/i.test(formatoAlternativas || '');
  const altDesc = isCertoErrado
    ? 'Certo / Errado (alternativas: ["Certo", "Errado"], correta: 0 ou 1)'
    : `Múltipla escolha no formato ${formatoAlternativas || '5 (A-E)'} (correta: índice 0, 1, 2...)`;

  return `Crie material de estudo para concurso público em português do Brasil.
Concurso: ${concursoNome || 'Concurso'}
Cargo: ${cargo || 'Geral'}
Matéria: ${materia}
Tópico: ${topico}
Formato das questões: ${altDesc}

Responda SOMENTE com JSON válido neste formato:
{
  "itens": [
    {
      "tipo": "flashcard",
      "materia": "${materia}",
      "topico": "${topico}",
      "origem": "ia",
      "frente": "Pergunta direta e curta",
      "verso": "Resposta clara e objetiva",
      "explicacao": "Explicação curta (1 a 2 frases)"
    },
    {
      "tipo": "questao",
      "materia": "${materia}",
      "topico": "${topico}",
      "origem": "ia",
      "enunciado": "Enunciado claro no estilo de prova",
      "alternativas": ["A) ...", "B) ...", "C) ...", "D) ...", "E) ..."],
      "correta": 0,
      "explicacao": "Explicação curta do porquê a resposta está certa"
    }
  ]
}

Gere exatamente ${qtdFlashcards} flashcards e ${qtdQuestoes} questões inéditas somente sobre "${topico}".`;
}

// ---------- Validação de itens JSON ----------
function normalizeItems(rawData, concursoId, fallbackMateria = '', fallbackTopico = '') {
  const list = Array.isArray(rawData) ? rawData : (rawData && Array.isArray(rawData.itens) ? rawData.itens : (rawData && Array.isArray(rawData.items) ? rawData.items : null));
  if (!list || !list.length) {
    throw new Error('JSON válido, mas sem nenhuma lista "itens" com flashcards ou questões.');
  }
  const out = [];
  const errors = [];

  list.forEach((r, i) => {
    const tipo = (r.tipo || '').toLowerCase();
    const materia = String(r.materia || fallbackMateria || 'Geral').trim();
    const topico = String(r.topico || fallbackTopico || 'Geral').trim();
    const origem = r.origem === 'prova_antiga' ? 'prova_antiga' : 'ia';
    const explicacao = String(r.explicacao || '').trim();

    if (tipo === 'flashcard') {
      const frente = String(r.frente || '').trim();
      const verso = String(r.verso || '').trim();
      if (!frente || !verso) { errors.push(`Item ${i + 1}: flashcard sem frente ou verso.`); return; }
      out.push({
        id: window.uid('it'),
        concursoId,
        tipo: 'flashcard',
        materia,
        topico,
        origem,
        frente,
        verso,
        explicacao,
        precisaConferencia: Boolean(r.precisaConferencia),
        motivoConferencia: r.motivoConferencia || '',
        removed: false,
        sr: { stage: -1, due: window.todayKey(0), correctDays: [], wrongCount: 0, lastResult: null, lastSeen: null, mastered: false }
      });
    } else if (tipo === 'questao' || tipo === 'questão') {
      const enunciado = String(r.enunciado || r.pergunta || '').trim();
      const alternativas = Array.isArray(r.alternativas) ? r.alternativas.map((a) => String(a).trim()).filter(Boolean) : [];
      const correta = typeof r.correta === 'number' ? r.correta : (typeof r.correta === 'string' && /^[A-Ea-e]$/.test(r.correta.trim()) ? r.correta.trim().toUpperCase().charCodeAt(0) - 65 : null);
      if (!enunciado || alternativas.length < 2) { errors.push(`Item ${i + 1}: questão sem enunciado ou alternativas.`); return; }
      if (correta !== null && (correta < 0 || correta >= alternativas.length)) { errors.push(`Item ${i + 1}: índice de resposta correta inválido.`); return; }
      out.push({
        id: window.uid('it'),
        concursoId,
        tipo: 'questao',
        materia,
        topico,
        origem,
        enunciado,
        alternativas,
        correta, // pode ser null se não houver gabarito (nunca inventa!)
        explicacao,
        precisaConferencia: Boolean(r.precisaConferencia) || correta === null,
        motivoConferencia: r.motivoConferencia || (correta === null ? 'Sem gabarito informado' : ''),
        removed: false,
        sr: { stage: -1, due: window.todayKey(0), correctDays: [], wrongCount: 0, lastResult: null, lastSeen: null, mastered: false }
      });
    } else {
      errors.push(`Item ${i + 1}: tipo deve ser "flashcard" ou "questao".`);
    }
  });

  if (!out.length) {
    throw new Error(errors.join(' ') || 'Nenhum item válido encontrado.');
  }
  return { items: out, warnings: errors };
}

// ---------- Parser de Prova Antiga e Gabarito ----------
const IMAGE_DEPENDENCY_RE = /\b(figura|imagem|gr[aá]fico|tabela|charge|tirinha|mapa|diagrama|esquema|quadro|ilustra[cç][aã]o|foto|no desenho|na imagem|na figura|no gr[aá]fico|a seguir\s*:|abaixo\s*:)/i;

function parseGabaritoText(text) {
  const map = {};
  const annulled = new Set();
  const clean = String(text || '').replace(/\r/g, '\n');

  // Aceita formatos: "1 A", "01 - C", "12: ANULADA", "12 X", "1. E", "3 CERTO", "4 ERRADO", "5 *"
  const re = /(?:^|[\s;|])(\d{1,3})\s*(?:[-–—.:)\/]\s*|\s+)([A-Ea-e]|CERTO|ERRADO|C|E|ANULAD[AO]?|X|\*)(?=$|[\s,;|)])/gi;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const num = parseInt(m[1], 10);
    if (!num || num > 300) continue;
    const raw = m[2].toUpperCase();
    if (raw.startsWith('ANUL') || raw === 'X' || raw === '*') {
      annulled.add(num);
      delete map[num];
    } else if (!annulled.has(num)) {
      map[num] = raw;
    }
  }
  return { map, annulled };
}

function parseProvaText(text) {
  const questions = [];
  const norm = String(text || '').replace(/\r/g, '\n').replace(/--- Página \d+ ---/g, '\n');
  // Divide por "QUESTÃO 01" ou início de linha "01." / "1)"
  const headerRe = /(?:^|\n)\s*(?:QUEST[ÃA]O\s+|Q\.?\s*)?(\d{1,3})\s*[.):\-–—]\s*/gi;
  const matches = [];
  let m;
  while ((m = headerRe.exec(norm)) !== null) {
    const num = parseInt(m[1], 10);
    if (num >= 1 && num <= 250) {
      matches.push({ num, idx: m.index, startBody: m.index + m[0].length });
    }
  }

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const next = matches[i + 1];
    const body = norm.slice(cur.startBody, next ? next.idx : norm.length).trim();
    if (body.length < 15) continue;

    // Extrai alternativas (A) ... (B) ... ou A) ... B) ... ou Certo/Errado
    const altRe = /(?:^|\n|\s)\(?([A-E])\)[\s.)\-]+/g;
    const altsPos = [];
    let am;
    while ((am = altRe.exec(body)) !== null) {
      const letter = am[1];
      if (!altsPos.length && letter !== 'A') continue;
      const expected = String.fromCharCode(65 + altsPos.length);
      if (letter === expected) {
        altsPos.push({ letter, idx: am.index, bodyStart: am.index + am[0].length });
      }
    }

    let enunciado = body;
    let alternativas = [];
    if (altsPos.length >= 2) {
      enunciado = body.slice(0, altsPos[0].idx).trim();
      for (let j = 0; j < altsPos.length; j++) {
        const end = altsPos[j + 1] ? altsPos[j + 1].idx : body.length;
        alternativas.push(`${altsPos[j].letter}) ${body.slice(altsPos[j].bodyStart, end).trim()}`);
      }
    } else {
      alternativas = ['Certo', 'Errado'];
    }

    const needsImage = IMAGE_DEPENDENCY_RE.test(body);
    questions.push({ num: cur.num, enunciado, alternativas, needsImage });
  }
  return questions;
}

function matchProvaAndGabarito(provaText, gabaritoText, concursoId, materia = 'Prova antiga', topico = 'Geral') {
  const questions = parseProvaText(provaText);
  const { map, annulled } = parseGabaritoText(gabaritoText);
  const items = [];
  let ignoredAnnulled = 0;
  let withoutKey = 0;
  let imageFlagged = 0;

  for (const q of questions) {
    if (annulled.has(q.num)) {
      ignoredAnnulled++;
      continue;
    }
    const ans = map[q.num];
    let correta = null;
    if (ans) {
      if (q.alternativas.length === 2 && q.alternativas[0] === 'Certo') {
        if (ans === 'C' || ans === 'CERTO') correta = 0;
        else if (ans === 'E' || ans === 'ERRADO') correta = 1;
      } else if (/^[A-E]$/.test(ans)) {
        const idx = ans.charCodeAt(0) - 65;
        if (idx >= 0 && idx < q.alternativas.length) correta = idx;
      }
    }
    const motivos = [];
    if (correta === null) { withoutKey++; motivos.push('Gabarito não encontrado (não foi inventado)'); }
    if (q.needsImage) { imageFlagged++; motivos.push('Pode depender de imagem/tabela — conferir'); }

    items.push({
      id: window.uid('it'),
      concursoId,
      tipo: 'questao',
      numeroProva: q.num,
      materia,
      topico,
      origem: 'prova_antiga',
      enunciado: `[Q${q.num}] ${q.enunciado}`,
      alternativas: q.alternativas,
      correta,
      explicacao: '',
      precisaConferencia: motivos.length > 0,
      motivoConferencia: motivos.join(' • '),
      removed: false,
      sr: { stage: -1, due: window.todayKey(0), correctDays: [], wrongCount: 0, lastResult: null, lastSeen: null, mastered: false }
    });
  }

  return {
    items,
    stats: {
      totalParsed: questions.length,
      imported: items.length,
      ignoredAnnulled,
      withoutKey,
      imageFlagged
    }
  };
}

window.aiPdf = {
  readPdfFile,
  callGemini,
  extractJson,
  buildEditalPrompt,
  splitEditalText,
  buildTopicBatchPrompt,
  normalizeItems,
  matchProvaAndGabarito
};
