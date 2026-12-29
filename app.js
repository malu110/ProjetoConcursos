// app.js — ConcursoFoco (HTML/CSS/JS puros, offline-first, amigável a TDAH)

const SR_INTERVALS = [1, 3, 7, 14];
const TIMER_PHASES = [
  { label: 'Bloco 1 · Específicas', seconds: 25 * 60 },
  { label: 'Pausa curta', seconds: 5 * 60 },
  { label: 'Bloco 2 · Gerais', seconds: 25 * 60 }
];

const state = {
  screen: 'home',
  mtab: 'concursos',
  concursos: [],
  logs: [],
  activeConcursoId: null,
  items: [],
  revFilter: 'all',
  session: null, // { concursoId, mode, queueIds, index, totalInitial, revealed, selectedOpt, answered, doneCount, startedAt }
  timer: { phaseIdx: 0, remaining: TIMER_PHASES[0].seconds, running: false, interval: null },
  editalText: '',
  editalDraft: null,
  starting: false,
  generating: false,
  planWeekOffset: 0,
  studyType: 'mixed',
  editingConcursoId: null
};

// ---------- Util ----------
const $ = (id) => document.getElementById(id);

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function toast(msg, ms = 2800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function getActiveConcurso() {
  return state.concursos.find((c) => c.id === state.activeConcursoId) || null;
}

function formatClock(sec) {
  const m = Math.floor(Math.max(0, sec) / 60);
  const s = Math.max(0, sec) % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatDateBR(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

// ---------- Plano diário (sem acumular dias perdidos) ----------
function generatePlan(concurso) {
  if (!concurso) return [];
  const today = window.todayKey(0);
  const materias = Array.isArray(concurso.materias) ? concurso.materias : [];
  if (!materias.length) return [];

  const totalDays = concurso.dataProva && concurso.dataProva > today
    ? Math.max(3, Math.min(365, window.daysBetween(today, concurso.dataProva)))
    : 30;

  // Reserva o último terço para revisão e distribui todos os tópicos nos dias de conteúdo.
  const studyDays = Math.max(1, Math.floor((totalDays * 2) / 3));
  const allTopics = [];
  const seen = new Set();
  for (const materia of materias) {
    const topics = materia.topicos && materia.topicos.length ? materia.topicos : ['Geral'];
    for (const topico of topics) {
      const key = `${materia.nome}::${topico}`.toLocaleLowerCase('pt-BR');
      if (seen.has(key)) continue;
      seen.add(key);
      allTopics.push({ materia: materia.nome || 'Matéria', topico, tipo: materia.tipo === 'especifica' ? 'especifica' : 'geral' });
    }
  }
  const byDay = Array.from({ length: studyDays }, () => []);
  for (const type of ['especifica', 'geral']) {
    allTopics.filter((topic) => topic.tipo === type).forEach((topic, index) => byDay[index % studyDays].push(topic));
  }

  const plan = [];
  for (let d = 0; d < totalDays; d++) {
    const date = window.todayKey(d);
    const isRevision = d >= studyDays;
    if (isRevision) {
      plan.push({
        date,
        phase: 'revisao',
        topicos: [],
        especifica: { materia: 'Revisão geral', topico: 'Específicas + erros recentes' },
        geral: { materia: 'Revisão geral', topico: 'Gerais + flashcards' }
      });
    } else {
      const topics = byDay[d] || [];
      const e = topics.find((topic) => topic.tipo === 'especifica') || topics[0] || { materia: 'Específicas', topico: 'Estudo livre' };
      const g = topics.find((topic) => topic.tipo === 'geral') || topics.find((topic) => topic !== e) || { materia: 'Gerais', topico: 'Estudo livre' };
      plan.push({
        date,
        phase: 'conteudo',
        topicos: topics,
        especifica: { materia: e.materia, topico: e.topico },
        geral: { materia: g.materia, topico: g.topico }
      });
    }
  }
  return plan;
}

function getTodayPlan(concurso) {
  if (!concurso) return null;
  const needsTopicCoverage = Array.isArray(concurso.plan) && concurso.plan.some((day) => day.phase === 'conteudo' && !Array.isArray(day.topicos));
  if (!Array.isArray(concurso.plan) || !concurso.plan.length || needsTopicCoverage) {
    concurso.plan = generatePlan(concurso);
    window.db.put('concursos', concurso);
  }
  const today = window.todayKey(0);
  let entry = concurso.plan.find((p) => p.date === today);
  // Se o dia de hoje não existe (dias perdidos / data mudou), redistribui a partir de hoje
  if (!entry && concurso.materias && concurso.materias.length) {
    concurso.plan = generatePlan(concurso);
    window.db.put('concursos', concurso);
    entry = concurso.plan.find((p) => p.date === today) || concurso.plan[0] || null;
  }
  return entry;
}

// ---------- Inicialização ----------
async function init() {
  await window.db.open();
  await loadTheme();
  await refreshAll();
  const paused = await window.db.getSetting('pausedSession', null);
  if (paused && paused.concursoId === state.activeConcursoId && Array.isArray(paused.queueIds) && paused.queueIds.length) {
    state.session = paused;
    state.studyType = paused.contentType || 'mixed';
  }
  bindEvents();
  await loadSettingsUI();
  renderAll();
  registerSW();
}

async function refreshAll() {
  [state.concursos, state.logs] = await Promise.all([window.db.getAll('concursos'), window.db.getAll('logs')]);
  const savedActive = await window.db.getSetting('activeConcursoId', null);
  if (savedActive && state.concursos.some((c) => c.id === savedActive)) {
    state.activeConcursoId = savedActive;
  } else if (state.concursos.length) {
    state.activeConcursoId = state.concursos[0].id;
    await window.db.setSetting('activeConcursoId', state.activeConcursoId);
  } else {
    state.activeConcursoId = null;
  }
  state.items = state.activeConcursoId
    ? await window.db.getItemsByConcurso(state.activeConcursoId)
    : [];
}

async function loadTheme() {
  const theme = await window.db.getSetting('theme', 'dark');
  document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
  $('theme-toggle').textContent = theme === 'light' ? '🌙' : '☀️';
}

async function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  $('theme-toggle').textContent = next === 'light' ? '🌙' : '☀️';
  await window.db.setSetting('theme', next);
}

function registerSW() {
  const el = $('sw-status');
  if (!('serviceWorker' in navigator)) {
    el.textContent = 'Este navegador não suporta modo offline.';
    return;
  }
  navigator.serviceWorker.register('./sw.js')
    .then(() => { el.textContent = 'Modo offline ativo: seus dados e telas funcionam sem internet.'; })
    .catch(() => { el.textContent = 'Modo offline disponível quando acessado via HTTPS (GitHub Pages).'; });
}

// ---------- Navegação ----------
function showScreen(name) {
  state.screen = name;
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  $(`screen-${name}`).classList.add('active');
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.screen === name));
  if (name === 'home') renderHome();
  if (name === 'study') renderStudy();
  if (name === 'review') renderReview();
  if (name === 'manage') renderManage();
  if (name === 'settings') loadSettingsUI();
}

function showManageTab(tab) {
  state.mtab = tab;
  document.querySelectorAll('[data-mtab]').forEach((b) => b.classList.toggle('active', b.dataset.mtab === tab));
  ['concursos', 'edital', 'gerar', 'provas', 'plano'].forEach((t) => {
    $(`mtab-${t}`).classList.toggle('hidden', t !== tab);
  });
  renderManage();
}

function showCreateMode(mode) {
  $('create-link').classList.toggle('hidden', mode !== 'link');
  $('manual-form').classList.toggle('hidden', mode !== 'manual');
  showManageTab(mode === 'pdf' ? 'edital' : 'concursos');
}

function renderAll() {
  renderConcursoSelect();
  renderBackupReminder();
  renderHome();
  renderStudy();
  renderReview();
  renderManage();
}

function renderConcursoSelect() {
  const sel = $('concurso-select');
  if (!state.concursos.length) {
    sel.innerHTML = '<option value="">Sem concurso</option>';
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  sel.innerHTML = state.concursos.map((c) =>
    `<option value="${esc(c.id)}" ${c.id === state.activeConcursoId ? 'selected' : ''}>${esc(c.nome)}</option>`
  ).join('');
}

async function renderBackupReminder() {
  const banner = $('backup-reminder');
  if (!state.items.length) { banner.classList.add('hidden'); return; }
  const last = await window.db.getSetting('lastBackupAt', null);
  if (!last) {
    banner.querySelector('span').textContent = 'Lembrete semanal: faça seu primeiro backup em JSON.';
    banner.classList.remove('hidden');
    return;
  }
  const diffDays = (Date.now() - new Date(last).getTime()) / 86400000;
  banner.classList.toggle('hidden', diffDays < 7);
}

// ---------- HOJE ----------
function getActiveItems() {
  return state.items.filter((i) => !i.removed);
}

function getDueItems(onlyQuestions = false, studyType = 'mixed') {
  const today = window.todayKey(0);
  return getActiveItems().filter((i) => {
    if (onlyQuestions && i.tipo !== 'questao') return false;
    if (studyType !== 'mixed' && i.tipo !== studyType) return false;
    const sr = i.sr || {};
    if (sr.mastered) return false;
    return !sr.due || sr.due <= today;
  });
}

function renderHome() {
  const c = getActiveConcurso();
  const activeItems = getActiveItems();
  const due = getDueItems(false);
  const mastered = activeItems.filter((i) => i.sr && i.sr.mastered).length;

  $('stat-due').textContent = String(due.length);
  $('stat-mastered').textContent = String(mastered);
  $('load-sample-btn').classList.toggle('hidden', activeItems.length > 0);

  if (state.session && state.session.queueIds && state.session.index < state.session.queueIds.length) {
    $('start-now-btn').textContent = 'Continuar bloco';
    document.querySelectorAll('[data-study-type]').forEach((button) => { button.disabled = true; });
  } else {
    $('start-now-btn').textContent = 'Começar agora';
    document.querySelectorAll('[data-study-type]').forEach((button) => { button.disabled = false; });
  }
  document.querySelectorAll('[data-study-type]').forEach((button) => {
    const active = button.dataset.studyType === state.studyType;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  if (!c) {
    $('home-concurso-label').textContent = 'Nenhum concurso selecionado';
    $('home-title').textContent = 'Pronto para começar devagar?';
    $('home-subtitle').textContent = 'Carregue um exemplo rápido ou crie seu concurso em "Concursos".';
    $('home-phase-chip').textContent = 'Sem plano';
    $('home-today-summary').textContent = 'Você pode testar agora mesmo com o botão "Carregar exemplo rápido".';
    $('home-plan-warning').classList.add('hidden');
    $('block-1-label').textContent = 'Específicas';
    $('block-2-label').textContent = 'Gerais';
    $('home-countdown').textContent = 'Cadastre ou selecione um concurso para ver a data da prova.';
    $('packing-list').innerHTML = '<p class="small">Selecione um concurso para montar sua lista.</p>';
    $('enrollment-alert').classList.add('hidden');
    ['enroll-start', 'enroll-end', 'enroll-payment', 'enroll-url'].forEach((id) => { $(id).value = ''; });
    ['enroll-done', 'payment-done', 'payment-exempt'].forEach((id) => { $(id).checked = false; });
    $('enroll-open-link').classList.add('hidden');
    return;
  }

  const daysLeft = c.dataProva ? window.daysBetween(window.todayKey(0), c.dataProva) : null;
  $('home-concurso-label').textContent = `${c.nome}${c.cargo ? ' · ' + c.cargo : ''}`;
  $('home-countdown').textContent = daysLeft === null ? 'Sem data de prova. Preencha no cadastro.' : daysLeft < 0 ? 'Prova realizada' : daysLeft === 0 ? 'É hoje' : `Faltam ${daysLeft} ${daysLeft === 1 ? 'dia' : 'dias'} para a prova`;
  $('home-title').textContent = due.length ? `Você tem ${due.length} para revisar` : 'Tudo em dia por hoje!';
  $('home-subtitle').textContent = due.length
    ? 'Um bloco curto de 5 itens já faz diferença.'
    : 'Sem cobrança: descanse ou estude mais em Revisão.';

  const plan = getTodayPlan(c);
  if (plan) {
    $('home-phase-chip').textContent = plan.phase === 'revisao' ? 'Fase: Revisão' : 'Fase: Conteúdo';
    $('home-phase-chip').className = `chip ${plan.phase === 'revisao' ? 'warn' : 'ok'}`;
    $('home-today-summary').textContent = plan.phase === 'revisao'
      ? 'Último terço até a prova: foco em revisão e erros.'
      : 'Dois blocos leves de 25 min, com pausa de 5 min entre eles.';
    $('block-1-label').textContent = `${plan.especifica.materia} — ${plan.especifica.topico}`;
    $('block-2-label').textContent = `${plan.geral.materia} — ${plan.geral.topico}`;
    const extraCount = (c.plan || []).filter((day) => day.phase === 'conteudo' && (day.topicos || []).length > 2).length;
    $('home-plan-warning').textContent = extraCount ? `Seu plano tem mais assuntos que dias disponíveis. ${extraCount} dia(s) incluem mais de dois tópicos para não deixar nenhum de fora.` : '';
    $('home-plan-warning').classList.toggle('hidden', !extraCount);
  } else {
    $('home-phase-chip').textContent = 'Sem matérias';
    $('home-today-summary').textContent = 'Adicione matérias no edital ou manualmente em "Concursos".';
    $('home-plan-warning').classList.add('hidden');
  }
  renderPackingList(c);
  renderEnrollment(c);
}

function renderPackingList(concurso) {
  const list = $('packing-list');
  const items = Array.isArray(concurso.oQueLevar) ? concurso.oQueLevar : [];
  if (!items.length) {
    list.innerHTML = '<p class="small">Adicione os itens confirmados para esta prova.</p>';
  } else {
    list.innerHTML = items.map((item, index) => {
      const entry = typeof item === 'string' ? { text: item, checked: false } : item;
      return `<div class="check-row"><input type="checkbox" data-pack-check="${index}" ${entry.checked ? 'checked' : ''} aria-label="Marcar ${esc(entry.text || 'item')}"><input type="text" data-pack-text="${index}" value="${esc(entry.text || '')}" aria-label="Editar item"><button class="btn-link" data-pack-remove="${index}" aria-label="Excluir item">×</button></div>`;
    }).join('');
    list.querySelectorAll('[data-pack-check], [data-pack-text]').forEach((input) => input.onchange = async () => {
      const index = Number(input.dataset.packCheck ?? input.dataset.packText);
      const updated = [...(concurso.oQueLevar || [])].map((entry) => typeof entry === 'string' ? { text: entry, checked: false } : { ...entry });
      if (input.dataset.packCheck !== undefined) updated[index].checked = input.checked;
      else updated[index].text = input.value.trim();
      concurso.oQueLevar = updated; await window.db.put('concursos', concurso);
    });
    list.querySelectorAll('[data-pack-remove]').forEach((button) => button.onclick = async () => {
      concurso.oQueLevar.splice(Number(button.dataset.packRemove), 1); await window.db.put('concursos', concurso); renderHome();
    });
  }
}

function enrollmentWarnings(concurso) {
  const info = concurso.inscricao || {};
  const today = window.todayKey(0);
  const messages = [];
  const add = (date, label, done) => {
    if (!date || done) return;
    const days = window.daysBetween(today, date);
    if (days < 0) messages.push(`${label}: prazo encerrado.`);
    else if (days <= 7) messages.push(days === 0 ? `${label}: é hoje.` : `${label}: faltam ${days} dias.`);
  };
  if (!info.jaMeInscrevi && info.inicio) {
    const daysToStart = window.daysBetween(today, info.inicio);
    if (daysToStart >= 0 && daysToStart <= 7) messages.push(daysToStart === 0 ? 'Inscrições começam hoje.' : `Inscrições começam em ${daysToStart} dias.`);
  }
  if (!info.jaMeInscrevi) add(info.fim, 'Inscrição', false);
  if (!info.jaPaguei && !info.isento) add(info.pagamentoAte, 'Pagamento', false);
  return messages;
}

function renderEnrollment(concurso) {
  const info = concurso.inscricao || {};
  $('enroll-start').value = info.inicio || '';
  $('enroll-end').value = info.fim || '';
  $('enroll-payment').value = info.pagamentoAte || '';
  $('enroll-url').value = info.linkOficial || '';
  $('enroll-open-link').classList.toggle('hidden', !/^https?:\/\//i.test(info.linkOficial || ''));
  $('enroll-done').checked = Boolean(info.jaMeInscrevi);
  $('payment-done').checked = Boolean(info.jaPaguei);
  $('payment-exempt').checked = Boolean(info.isento);
  const warnings = enrollmentWarnings(concurso);
  $('enrollment-alert').textContent = warnings.join(' ');
  $('enrollment-alert').classList.toggle('hidden', warnings.length === 0);
}

async function saveEnrollmentField(field, value) {
  const c = getActiveConcurso(); if (!c) return;
  c.inscricao = { ...(c.inscricao || {}), [field]: value };
  await window.db.put('concursos', c);
  renderEnrollment(c);
}

function openContestEditor(id) {
  const target = state.concursos.find((item) => item.id === id);
  if (!target) return;
  state.editingConcursoId = target.id;
  $('new-c-name').value = target.nome || '';
  $('new-c-cargo').value = target.cargo || '';
  $('new-c-date').value = target.dataProva || '';
  $('new-c-format').value = target.formatoAlternativas || '5 (A-E)';
  $('new-c-subjects').value = (target.materias || []).map((subject) => subject.nome).join('\n');
  $('add-concurso-btn').textContent = 'Salvar alterações';
  $('manual-form').classList.remove('hidden');
  showScreen('manage');
  showManageTab('concursos');
  $('manual-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- ESTUDO (blocos de 5 + repetição espaçada) ----------
function getTodayStudyTopics(concurso) {
  const day = getTodayPlan(concurso);
  if (!day || day.phase === 'revisao') return [];
  const topics = [day.especifica, day.geral].filter((item) => item && item.materia && item.topico && item.topico !== 'Estudo livre');
  return topics.filter((item, index) => topics.findIndex((other) => other.materia === item.materia && other.topico === item.topico) === index);
}

function getTopicItems(concursoId, topic, studyType = 'mixed') {
  return getActiveItems().filter((item) => item.concursoId === concursoId && item.materia === topic.materia && item.topico === topic.topico && (studyType === 'mixed' || item.tipo === studyType));
}

function openGeneratorForTopic(topic) {
  showScreen('manage');
  showManageTab('gerar');
  const subject = $('gen-subject');
  subject.value = topic.materia;
  subject.dispatchEvent(new Event('change'));
  $('gen-topic').value = topic.topico;
  toast('Sem chave do Gemini: gere os itens para este tópico ou cole um JSON.');
}

async function generateTopicItems(concurso, topic, apiKey, model, contentType = 'mixed') {
  const hasFlashcards = getTopicItems(concurso.id, topic, 'flashcard').length > 0;
  const hasQuestions = getTopicItems(concurso.id, topic, 'questao').length > 0;
  const prompt = window.aiPdf.buildTopicBatchPrompt({
    concursoNome: concurso.nome,
    cargo: concurso.cargo,
    materia: topic.materia,
    topico: topic.topico,
    formatoAlternativas: concurso.formatoAlternativas,
    qtdFlashcards: contentType === 'questao' || hasFlashcards ? 0 : 3,
    qtdQuestoes: contentType === 'flashcard' || hasQuestions ? 0 : 3
  });
  const raw = await window.aiPdf.callGemini({ prompt, apiKey, model });
  const parsed = window.aiPdf.extractJson(raw);
  const { items } = window.aiPdf.normalizeItems(parsed, concurso.id, topic.materia, topic.topico);
  for (const item of items) await window.db.put('items', item);
  const cacheKey = `${concurso.id}::${topic.materia}::${topic.topico}`.toLowerCase();
  await window.db.put('cache', { key: cacheKey, at: new Date().toISOString(), count: items.length });
  return items;
}

async function startSession({ mode = 'normal', customIds = null, contentType = state.studyType } = {}) {
  if (state.starting) return;
  state.starting = true;
  $('start-now-btn').disabled = true;
  try {
  const c = getActiveConcurso();
  if (mode === 'hard') contentType = 'questao';
  if (!c) {
    toast('Crie ou carregue um concurso primeiro.');
    showScreen('manage');
    return;
  }
  let queueIds = [];
  if (Array.isArray(customIds) && customIds.length) {
    queueIds = customIds.slice(0, 20);
  } else if (mode === 'hard') {
    const dueQ = getDueItems(true);
    const anyQ = getActiveItems().filter((i) => i.tipo === 'questao');
    const pool = dueQ.length >= 5 ? dueQ : [...dueQ, ...anyQ.filter((x) => !dueQ.some((d) => d.id === x.id))];
    queueIds = pool.slice(0, 5).map((i) => i.id);
    if (!queueIds.length) {
      toast('Ainda não há questões cadastradas. Use "Carregar exemplo rápido" ou importe JSON.');
      return;
    }
  } else {
    const topics = getTodayStudyTopics(c);
    const missing = topics.filter((topic) => !getTopicItems(c.id, topic, contentType).length);
    if (missing.length) {
      const apiKey = await window.db.getSetting('geminiApiKey', '');
      if (!apiKey) { openGeneratorForTopic(missing[0]); return; }
      if (state.generating) return;
      state.generating = true;
      try {
        for (const topic of missing) await generateTopicItems(c, topic, apiKey, await window.db.getSetting('geminiModel', window.DEFAULT_MODEL), contentType);
      } catch (error) {
        toast(`Não consegui gerar o tópico de hoje: ${error.message}`);
        return;
      } finally { state.generating = false; }
      await refreshAll();
    }
    const pendingErrors = getActiveItems().filter((item) => item.sr && item.sr.lastResult === 'wrong' && !item.sr.mastered && (contentType === 'mixed' || item.tipo === contentType)).slice(0, 2);
    queueIds = pendingErrors.map((item) => item.id);
    const topicPools = topics.map((topic) => getTopicItems(c.id, topic, contentType).filter((item) => !queueIds.includes(item.id)));
    // Reserve at least one space for each of today's specific and general topics.
    for (const pool of topicPools) if (pool.length && queueIds.length < 5) queueIds.push(pool.shift().id);
    for (const pool of topicPools) while (pool.length && queueIds.length < 5) queueIds.push(pool.shift().id);
    const due = getDueItems(false, contentType).filter((item) => !queueIds.includes(item.id));
    for (const item of due) if (queueIds.length < 5) queueIds.push(item.id);
  }

  state.session = {
    concursoId: c.id,
    mode,
    contentType,
    queueIds,
    index: 0,
    totalInitial: queueIds.length,
    revealed: false,
    selectedOpt: null,
    answered: false,
    doneCount: 0,
    startedAt: new Date().toISOString()
  };
  await window.db.setSetting('pausedSession', state.session);
  showScreen('study');
  } finally {
    state.starting = false;
    $('start-now-btn').disabled = false;
  }
}

function getCurrentStudyItem() {
  const s = state.session;
  if (!s || !s.queueIds || s.index >= s.queueIds.length) return null;
  const id = s.queueIds[s.index];
  return state.items.find((i) => i.id === id && !i.removed) || null;
}

function renderStudy() {
  const s = state.session;
  const area = $('study-card-area');
  const empty = $('study-empty');
  updateTimerUI();

  if (!s || !s.queueIds.length) {
    area.classList.add('hidden');
    empty.classList.remove('hidden');
    $('study-counter').textContent = '0 de 0';
    $('study-progress-fill').style.width = '0%';
    $('study-mode-chip').textContent = 'Sem sessão';
    return;
  }

  if (s.index >= s.queueIds.length) {
    empty.classList.add('hidden');
    area.classList.remove('hidden');
    $('study-counter').textContent = `Concluído (${s.doneCount})`;
    $('study-progress-fill').style.width = '100%';
    $('study-origin-chip').textContent = 'Bloco feito';
    area.innerHTML = `
      <div class="center" style="display:flex;flex-direction:column;gap:12px;">
        <h2>${s.mode === 'hard' ? 'Dia difícil concluído! Conta como dia feito.' : 'Bloco concluído!'}</h2>
        <p class="muted">Você passou por ${s.doneCount} item(ns). Respire um pouco.</p>
        <button class="btn-primary" id="btn-another-block">Fazer mais um bloco de 5</button>
        <button class="btn-ghost" id="btn-finish-home">Voltar para Hoje</button>
      </div>`;
    $('btn-another-block').onclick = () => startSession({ mode: 'normal' });
    $('btn-finish-home').onclick = async () => {
      state.session = null;
      await window.db.setSetting('pausedSession', null);
      showScreen('home');
    };
    return;
  }

  const item = getCurrentStudyItem();
  if (!item) {
    s.index++;
    renderStudy();
    return;
  }

  empty.classList.add('hidden');
  area.classList.remove('hidden');
  $('study-mode-chip').textContent = s.mode === 'hard' ? 'Dia difícil · questões' : (s.mode === 'filter' ? 'Revisão filtrada' : `${s.contentType === 'flashcard' ? 'Flashcards' : s.contentType === 'questao' ? 'Questões' : 'Flashcards e questões'} · bloco de 5`);
  const total = s.queueIds.length;
  $('study-counter').textContent = `Item ${s.index + 1} de ${total}`;
  $('study-progress-fill').style.width = `${Math.round(((s.index) / Math.max(1, total)) * 100)}%`;
  $('study-origin-chip').textContent = item.origem === 'prova_antiga' ? 'Prova antiga' : 'IA';

  const meta = `<div class="row-between">
    <span class="small">${esc(item.materia)} · ${esc(item.topico)}</span>
    ${item.precisaConferencia ? '<span class="chip warn">Conferir</span>' : ''}
  </div>`;

  if (item.tipo === 'flashcard') {
    area.innerHTML = `
      ${meta}
      <div class="study-prompt">${esc(item.frente)}</div>
      ${s.revealed ? `
        <div class="study-answer">
          <strong>Resposta:</strong><br>${esc(item.verso)}
          ${item.explicacao ? `<p class="small mt-1"><strong>Explicação:</strong> ${esc(item.explicacao)}</p>` : ''}
        </div>
        <div class="grid-2">
          <button class="btn-bad" id="fc-wrong">Errei</button>
          <button class="btn-ok" id="fc-right">Acertei</button>
        </div>
      ` : `<button class="btn-primary" id="fc-reveal">Mostrar resposta</button>`}
      <div class="row-between">
        <button class="btn-link" id="item-mark-wrong">Marcar como errada (retirar)</button>
      </div>`;
    if (s.revealed) {
      $('fc-wrong').onclick = () => gradeCurrent(false);
      $('fc-right').onclick = () => gradeCurrent(true);
    } else {
      $('fc-reveal').onclick = async () => { s.revealed = true; await window.db.setSetting('pausedSession', s); renderStudy(); };
    }
  } else {
    const hasKey = typeof item.correta === 'number';
    const optsHtml = item.alternativas.map((alt, idx) => {
      let cls = 'option-btn';
      if (s.answered) {
        if (hasKey && idx === item.correta) cls += ' correct';
        else if (idx === s.selectedOpt && (!hasKey || idx !== item.correta)) cls += ' wrong';
      } else if (s.selectedOpt === idx) {
        cls += ' selected';
      }
      return `<button class="${cls}" data-opt="${idx}" ${s.answered ? 'disabled' : ''}>${esc(alt)}</button>`;
    }).join('');

    area.innerHTML = `
      ${meta}
      ${item.precisaConferencia && item.motivoConferencia ? `<div class="banner"><span>${esc(item.motivoConferencia)}</span></div>` : ''}
      <div class="study-prompt">${esc(item.enunciado)}</div>
      <div class="list">${optsHtml}</div>
      ${!s.answered ? `
        <button class="btn-primary" id="q-confirm" ${s.selectedOpt === null ? 'disabled' : ''}>${hasKey ? 'Responder' : 'Sem gabarito — ver próximo'}</button>
      ` : `
        ${hasKey ? `<div class="banner ${s.selectedOpt === item.correta ? 'ok' : 'err'}"><span>${s.selectedOpt === item.correta ? 'Acertou!' : 'Errou — volta no fim da sessão e depois em 1 dia.'}</span></div>` : '<div class="banner"><span>Questão sem gabarito salvo (não foi inventado).</span></div>'}
        ${item.explicacao ? `<p class="small"><strong>Explicação:</strong> ${esc(item.explicacao)}</p>` : ''}
        <button class="btn-primary" id="q-next">Próximo</button>
      `}
      <div class="row-between">
        <button class="btn-link" id="item-mark-wrong">Marcar como errada (retirar)</button>
      </div>`;

    area.querySelectorAll('[data-opt]').forEach((b) => {
      b.onclick = async () => {
        s.selectedOpt = Number(b.dataset.opt);
        await window.db.setSetting('pausedSession', s);
        renderStudy();
      };
    });
    if (!s.answered) {
      $('q-confirm').onclick = async () => {
        if (!hasKey) {
          s.answered = true;
          await window.db.setSetting('pausedSession', s);
          renderStudy();
          return;
        }
        s.answered = true;
        await applySR(item, s.selectedOpt === item.correta);
        renderStudy();
      };
    } else {
      $('q-next').onclick = () => advanceSession();
    }
  }

  const markBtn = $('item-mark-wrong');
  if (markBtn) markBtn.onclick = () => markItemRemoved(item);
}

async function applySR(item, isCorrect) {
  const today = window.todayKey(0);
  const sr = item.sr || { stage: -1, due: today, correctDays: [], wrongCount: 0, lastResult: null, lastSeen: null, mastered: false };
  sr.lastSeen = today;

  if (isCorrect) {
    sr.lastResult = 'right';
    if (!Array.isArray(sr.correctDays)) sr.correctDays = [];
    if (!sr.correctDays.includes(today)) sr.correctDays.push(today);
    if (sr.correctDays.length >= 3) {
      sr.mastered = true;
      sr.stage = SR_INTERVALS.length;
      sr.due = null;
    } else {
      sr.stage = Math.min(SR_INTERVALS.length - 1, (sr.stage < 0 ? 0 : sr.stage + 1));
      sr.due = window.todayKey(SR_INTERVALS[sr.stage]);
    }
  } else {
    sr.lastResult = 'wrong';
    sr.wrongCount = (sr.wrongCount || 0) + 1;
    sr.stage = 0; // volta ao começo: 1, 3, 7, 14
    sr.correctDays = [];
    sr.mastered = false;
    sr.due = window.todayKey(1);
    // Volta no fim da sessão atual
    if (state.session && !state.session.queueIds.slice(state.session.index + 1).includes(item.id)) {
      state.session.queueIds.push(item.id);
    }
  }
  item.sr = sr;
  await window.db.put('items', item);
  await window.db.setSetting('pausedSession', state.session);
}

async function gradeCurrent(isCorrect) {
  const item = getCurrentStudyItem();
  if (!item) return;
  await applySR(item, isCorrect);
  toast(isCorrect ? 'Acertou!' : 'Errou — volta no fim da sessão.', 1600);
  await advanceSession();
}

async function advanceSession() {
  const s = state.session;
  if (!s) return;
  s.index++;
  s.doneCount++;
  s.revealed = false;
  s.selectedOpt = null;
  s.answered = false;

  if (s.index >= s.queueIds.length) {
    // Registra dia feito (especialmente útil no Dia difícil)
    const log = {
      id: `${window.todayKey(0)}_${s.concursoId}`,
      date: window.todayKey(0),
      concursoId: s.concursoId,
      mode: s.mode,
      count: s.doneCount
    };
    await window.db.put('logs', log);
    state.logs = [...state.logs.filter((entry) => entry.id !== log.id), log];
    await window.db.setSetting('pausedSession', null);
  } else {
    await window.db.setSetting('pausedSession', s);
  }
  renderStudy();
  renderHome();
}

async function markItemRemoved(item) {
  item.removed = true;
  await window.db.put('items', item);
  toast('Item retirado do estudo.');
  if (state.session) {
    state.session.queueIds = state.session.queueIds.filter((id, idx) => idx < state.session.index || id !== item.id);
    state.session.revealed = false;
    state.session.selectedOpt = null;
    state.session.answered = false;
    await window.db.setSetting('pausedSession', state.session);
  }
  renderStudy();
  renderReview();
}

// ---------- Timer 25 / 5 / 25 ----------
function updateTimerUI() {
  const p = TIMER_PHASES[state.timer.phaseIdx];
  $('timer-phase-label').textContent = p.label;
  $('timer-display').textContent = formatClock(state.timer.remaining);
  $('timer-toggle-btn').textContent = state.timer.running ? 'Pausar timer' : 'Iniciar timer';
}

function toggleTimer() {
  if (state.timer.running) {
    clearInterval(state.timer.interval);
    state.timer.running = false;
    state.timer.interval = null;
    updateTimerUI();
    return;
  }
  state.timer.running = true;
  state.timer.interval = setInterval(() => {
    state.timer.remaining--;
    if (state.timer.remaining <= 0) {
      clearInterval(state.timer.interval);
      state.timer.running = false;
      state.timer.interval = null;
      state.timer.phaseIdx = (state.timer.phaseIdx + 1) % TIMER_PHASES.length;
      state.timer.remaining = TIMER_PHASES[state.timer.phaseIdx].seconds;
      toast(`Próxima fase: ${TIMER_PHASES[state.timer.phaseIdx].label}`, 3500);
    }
    updateTimerUI();
  }, 1000);
  updateTimerUI();
}

function nextTimerPhase() {
  clearInterval(state.timer.interval);
  state.timer.running = false;
  state.timer.interval = null;
  state.timer.phaseIdx = (state.timer.phaseIdx + 1) % TIMER_PHASES.length;
  state.timer.remaining = TIMER_PHASES[state.timer.phaseIdx].seconds;
  updateTimerUI();
}

// ---------- REVISÃO ----------
function getFilteredReviewItems() {
  const subj = $('rev-subject').value;
  const topic = $('rev-topic').value;
  return getActiveItems().filter((i) => {
    if (subj && i.materia !== subj) return false;
    if (topic && i.topico !== topic) return false;
    if (state.revFilter === 'errors' && !(i.sr && (i.sr.lastResult === 'wrong' || i.sr.wrongCount > 0))) return false;
    if (state.revFilter === 'flashcard' && i.tipo !== 'flashcard') return false;
    if (state.revFilter === 'questao' && i.tipo !== 'questao') return false;
    if (state.revFilter === 'check' && !i.precisaConferencia) return false;
    return true;
  });
}

function renderReview() {
  const active = getActiveItems();
  const subjects = [...new Set(active.map((i) => i.materia))].sort();
  const curSubj = $('rev-subject').value;
  $('rev-subject').innerHTML = '<option value="">Todas</option>' + subjects.map((s) => `<option value="${esc(s)}" ${s === curSubj ? 'selected' : ''}>${esc(s)}</option>`).join('');

  const topics = [...new Set(active.filter((i) => !curSubj || i.materia === curSubj).map((i) => i.topico))].sort();
  const curTop = $('rev-topic').value;
  $('rev-topic').innerHTML = '<option value="">Todos</option>' + topics.map((t) => `<option value="${esc(t)}" ${t === curTop ? 'selected' : ''}>${esc(t)}</option>`).join('');

  const filtered = getFilteredReviewItems();
  $('rev-count').textContent = `${filtered.length} item(ns)`;
  $('rev-start-filtered').disabled = filtered.length === 0;

  const list = $('rev-list');
  if (!filtered.length) {
    list.innerHTML = '<div class="card center"><p class="muted">Nenhum item para este filtro.</p></div>';
    return;
  }
  list.innerHTML = filtered.slice(0, 60).map((it) => {
    const sr = it.sr || {};
    const statusChip = sr.mastered
      ? '<span class="chip ok">Dominado</span>'
      : sr.lastResult === 'wrong'
        ? '<span class="chip bad">Errou</span>'
        : `<span class="chip">${it.tipo === 'flashcard' ? 'Flashcard' : 'Questão'}</span>`;
    return `<div class="item-row">
      <div class="row-between">
        <span class="small">${esc(it.materia)} · ${esc(it.topico)}</span>
        <div class="row">
          ${it.precisaConferencia ? '<span class="chip warn">Conferir</span>' : ''}
          ${statusChip}
        </div>
      </div>
      <div>${esc((it.tipo === 'flashcard' ? it.frente : it.enunciado).slice(0, 180))}</div>
      <div class="row-between">
        <span class="small">${it.origem === 'prova_antiga' ? 'Prova antiga' : 'IA'}${sr.due ? ' · Próx.: ' + formatDateBR(sr.due) : ''}</span>
        <button class="btn-link" data-remove-id="${esc(it.id)}">Marcar como errada</button>
      </div>
    </div>`;
  }).join('');

  list.querySelectorAll('[data-remove-id]').forEach((b) => {
    b.onclick = () => {
      const it = state.items.find((x) => x.id === b.dataset.removeId);
      if (it) markItemRemoved(it);
    };
  });
}

// ---------- CONCURSOS / EDITAL / GERAR / PROVAS / PLANO ----------
function renderManage() {
  // Lista de concursos
  const cl = $('concursos-list');
  if (!state.concursos.length) {
    cl.innerHTML = '<div class="card center"><p class="muted">Nenhum concurso cadastrado ainda.</p></div>';
  } else {
    cl.innerHTML = state.concursos.map((c) => {
      const active = c.id === state.activeConcursoId;
      const matCount = (c.materias || []).length;
      return `<div class="card">
        <div class="row-between">
          <div>
            <strong>${esc(c.nome)}</strong> ${active ? '<span class="chip ok">Ativo</span>' : ''}
            <div class="small">${esc(c.cargo || 'Cargo não informado')}${c.dataProva ? ' · Prova: ' + formatDateBR(c.dataProva) : ''}</div>
            <div class="small">${matCount} matéria(s) · ${esc(c.formatoAlternativas || '5 (A-E)')}</div>
          </div>
          <div class="row">
            ${active ? '' : `<button class="btn-sm btn-primary" data-activate="${esc(c.id)}">Usar</button>`}
            <button class="btn-sm btn-ghost" data-edit="${esc(c.id)}">Editar</button>
            <button class="btn-sm btn-ghost" data-del="${esc(c.id)}">Excluir</button>
          </div>
        </div>
      </div>`;
    }).join('');
    cl.querySelectorAll('[data-activate]').forEach((b) => {
      b.onclick = async () => {
        state.activeConcursoId = b.dataset.activate;
        await window.db.setSetting('activeConcursoId', state.activeConcursoId);
        state.items = await window.db.getItemsByConcurso(state.activeConcursoId);
        state.session = null;
        renderAll();
        toast('Concurso selecionado.');
      };
    });
    cl.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.del;
        if (!confirm('Excluir este concurso e todos os itens dele?')) return;
        const its = await window.db.getItemsByConcurso(id);
        for (const it of its) await window.db.delete('items', it.id);
        await window.db.delete('concursos', id);
        await refreshAll();
        renderAll();
        toast('Concurso excluído.');
      };
    });
    cl.querySelectorAll('[data-edit]').forEach((b) => {
      b.onclick = () => openContestEditor(b.dataset.edit);
    });
  }

  // Gerar lote por tópico
  const c = getActiveConcurso();
  const gs = $('gen-subject');
  const gt = $('gen-topic');
  if (c && c.materias && c.materias.length) {
    const prevS = gs.value;
    gs.innerHTML = c.materias.map((m) => `<option value="${esc(m.nome)}" ${m.nome === prevS ? 'selected' : ''}>${esc(m.nome)}</option>`).join('');
    const mat = c.materias.find((m) => m.nome === gs.value) || c.materias[0];
    const topics = (mat.topicos && mat.topicos.length) ? mat.topicos : ['Geral'];
    gt.innerHTML = topics.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
  } else {
    gs.innerHTML = '<option value="Geral">Geral (adicione matérias no Edital)</option>';
    gt.innerHTML = '<option value="Geral">Geral</option>';
  }

  // Plano
  const pl = $('plan-list');
  if (!c) {
    pl.innerHTML = '<p class="muted">Selecione um concurso primeiro.</p>';
  } else {
    if (!c.plan || !c.plan.length) c.plan = generatePlan(c);
    const today = window.todayKey(0);
    const monday = new Date(`${today}T00:00:00`);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) + (state.planWeekOffset * 7));
    const weekDates = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(monday); date.setDate(monday.getDate() + index);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    });
    const multipleDays = c.plan.filter((day) => day.phase === 'conteudo' && (day.topicos || []).length > 2).length;
    $('plan-meta').textContent = `${c.plan.length} dias no plano. Todos os tópicos estão incluídos; ${multipleDays} dia(s) têm mais de dois quando necessário.`;
    $('plan-week-label').textContent = `${formatDateBR(weekDates[0])} a ${formatDateBR(weekDates[6])}`;
    const dayMap = new Map(c.plan.map((day) => [day.date, day]));
    pl.innerHTML = weekDates.map((date) => {
      const day = dayMap.get(date);
      const done = state.logs.some((log) => log.concursoId === c.id && log.date === date);
      const topics = day && day.topicos && day.topicos.length ? day.topicos : day ? [day.especifica, day.geral] : [];
      return `<div class="plan-day ${date === today ? 'today' : ''} ${done ? 'completed' : ''}">
        <div><strong>${formatDateBR(date)}${date === today ? ' (Hoje)' : ''}</strong>${topics.map((topic) => `<div class="small">${esc(topic.materia)} — ${esc(topic.topico)}</div>`).join('') || '<div class="small">Sem atividade planejada</div>'}</div>
        <span class="chip ${done ? 'ok' : (day && day.phase === 'revisao' ? 'warn' : 'ok')}">${done ? 'Concluído' : (day ? (day.phase === 'revisao' ? 'Revisão' : 'Conteúdo') : '—')}</span>
      </div>`;
    }).join('');
  }
}

// ---------- Preview de Edital ----------
function renderEditalPreview() {
  const d = state.editalDraft;
  if (!d) return;
  $('edital-preview-card').classList.remove('hidden');
  $('pv-name').value = d.nome || '';
  $('pv-cargo').value = d.cargo || '';
  $('pv-date').value = /^\d{4}-\d{2}-\d{2}$/.test(d.dataProva || '') ? d.dataProva : '';
  $('pv-format').value = d.formatoAlternativas || '5 (A-E)';
  $('pv-packing').value = (d.oQueLevar || []).map((item) => typeof item === 'string' ? item : item.text || '').filter(Boolean).join('\n');
  $('pv-enroll-start').value = d.inscricao && d.inscricao.inicio || '';
  $('pv-enroll-end').value = d.inscricao && d.inscricao.fim || '';
  $('pv-enroll-payment').value = d.inscricao && d.inscricao.pagamentoAte || '';
  $('pv-enroll-url').value = d.inscricao && d.inscricao.linkOficial || '';

  const box = $('pv-subjects');
  box.innerHTML = (d.materias || []).map((m, i) => `
    <div class="subject-block" data-idx="${i}">
      <div class="row-between">
        <strong>Matéria ${i + 1}</strong>
        <button class="btn-link" data-rm-subj="${i}">Remover</button>
      </div>
      <div class="grid-2">
        <label>Nome <input type="text" data-f="nome" value="${esc(m.nome || '')}" /></label>
        <label>Tipo
          <select data-f="tipo">
            <option value="especifica" ${m.tipo === 'especifica' ? 'selected' : ''}>Específica</option>
            <option value="geral" ${m.tipo !== 'especifica' ? 'selected' : ''}>Geral</option>
          </select>
        </label>
      </div>
      <div class="grid-2">
        <label>Nº questões <input type="number" data-f="questoes" min="1" value="${m.questoes == null ? '' : esc(m.questoes)}" /></label>
        <label>Peso <input type="number" data-f="peso" min="1" step="0.5" value="${m.peso == null ? '' : esc(m.peso)}" /></label>
      </div>
      <label>Tópicos (um por linha)
        <textarea data-f="topicos" style="min-height:70px">${esc((m.topicos || []).join('\n'))}</textarea>
      </label>
    </div>`).join('');

  box.querySelectorAll('[data-rm-subj]').forEach((b) => {
    b.onclick = () => {
      syncDraftFromInputs();
      state.editalDraft.materias.splice(Number(b.dataset.rmSubj), 1);
      renderEditalPreview();
    };
  });
}

function syncDraftFromInputs() {
  if (!state.editalDraft) return;
  state.editalDraft.nome = $('pv-name').value.trim();
  state.editalDraft.cargo = $('pv-cargo').value.trim();
  state.editalDraft.dataProva = $('pv-date').value.trim();
  state.editalDraft.formatoAlternativas = $('pv-format').value.trim() || '5 (A-E)';
  state.editalDraft.oQueLevar = $('pv-packing').value.split('\n').map((line) => line.trim()).filter(Boolean);
  state.editalDraft.inscricao = {
    ...(state.editalDraft.inscricao || {}),
    inicio: $('pv-enroll-start').value,
    fim: $('pv-enroll-end').value,
    pagamentoAte: $('pv-enroll-payment').value,
    linkOficial: $('pv-enroll-url').value.trim()
  };
  const mats = [];
  document.querySelectorAll('#pv-subjects .subject-block').forEach((el) => {
    mats.push({
      nome: el.querySelector('[data-f="nome"]').value.trim() || 'Matéria',
      tipo: el.querySelector('[data-f="tipo"]').value,
      questoes: el.querySelector('[data-f="questoes"]').value ? Number(el.querySelector('[data-f="questoes"]').value) : null,
      peso: el.querySelector('[data-f="peso"]').value ? Number(el.querySelector('[data-f="peso"]').value) : null,
      topicos: el.querySelector('[data-f="topicos"]').value.split('\n').map((x) => x.trim()).filter(Boolean)
    });
  });
  state.editalDraft.materias = mats;
}

// ---------- Ajustes ----------
async function loadSettingsUI() {
  const key = await window.db.getSetting('geminiApiKey', '');
  const model = await window.db.getSetting('geminiModel', window.DEFAULT_MODEL);
  const lastBackup = await window.db.getSetting('lastBackupAt', null);
  $('set-api-key').value = key || '';
  $('set-model').value = model || window.DEFAULT_MODEL;
  $('set-api-status').textContent = key ? 'Chave salva apenas neste aparelho.' : 'Sem chave configurada (você pode usar o modo copiar prompt).';
  $('last-backup-label').textContent = lastBackup
    ? `Último backup: ${new Date(lastBackup).toLocaleString('pt-BR')}`
    : 'Nenhum backup exportado ainda.';
}

// ---------- Exemplo rápido ----------
async function loadSample() {
  let c = getActiveConcurso();
  if (!c) {
    c = {
      id: window.uid('c'),
      nome: 'Concurso Exemplo',
      cargo: 'Assistente Administrativo',
      dataProva: window.todayKey(45),
      formatoAlternativas: '5 (A-E)',
      materias: [
        { nome: 'Língua Portuguesa', tipo: 'geral', questoes: 10, peso: 1, topicos: ['Crase', 'Concordância verbal'] },
        { nome: 'Direito Administrativo', tipo: 'especifica', questoes: 15, peso: 2, topicos: ['Princípios (LIMPE)', 'Atos administrativos'] }
      ]
    };
    c.plan = generatePlan(c);
    await window.db.put('concursos', c);
    state.activeConcursoId = c.id;
    await window.db.setSetting('activeConcursoId', c.id);
  }
  const sampleRaw = {
    itens: [
      { tipo: 'flashcard', materia: 'Direito Administrativo', topico: 'Princípios (LIMPE)', origem: 'ia', frente: 'O que significa a sigla LIMPE no art. 37 da CF/88?', verso: 'Legalidade, Impessoalidade, Moralidade, Publicidade e Eficiência.', explicacao: 'São os 5 princípios constitucionais expressos da Administração Pública.' },
      { tipo: 'questao', materia: 'Direito Administrativo', topico: 'Princípios (LIMPE)', origem: 'ia', enunciado: 'Qual princípio proíbe a promoção pessoal de autoridades na publicidade oficial?', alternativas: ['A) Legalidade', 'B) Impessoalidade', 'C) Eficiência', 'D) Publicidade', 'E) Autotutela'], correta: 1, explicacao: 'A impessoalidade exige que atos públicos sirvam ao interesse coletivo, sem promoção pessoal.' },
      { tipo: 'flashcard', materia: 'Língua Portuguesa', topico: 'Crase', origem: 'ia', frente: 'Quando ocorre crase antes de horas determinadas?', verso: 'Sempre antes de horas exatas (ex.: às 14h), salvo após preposições como "para", "desde" ou "até".', explicacao: 'Há fusão da preposição "a" com o artigo feminino "a" implícito em "hora".' },
      { tipo: 'questao', materia: 'Língua Portuguesa', topico: 'Crase', origem: 'ia', enunciado: 'Assinale a opção em que o uso da crase está CORRETO:', alternativas: ['A) Ele começou à trabalhar cedo.', 'B) Entreguei o relatório à diretora.', 'C) Fomos à pé até o prédio.', 'D) Voltou à casa de sua mãe sem demora.', 'E) Disse à ela toda a verdade.'], correta: 1, explicacao: 'Quem entrega, entrega algo "a" alguém + artigo "a" antes de "diretora".' },
      { tipo: 'questao', materia: 'Direito Administrativo', topico: 'Atos administrativos', origem: 'ia', enunciado: 'A presunção de legitimidade dos atos administrativos é absoluta (não admite prova em contrário)?', alternativas: ['A) Sim, sempre absoluta', 'B) Não, é relativa (juris tantum)', 'C) Só para atos vinculados', 'D) Só para decretos', 'E) Não existe presunção'], correta: 1, explicacao: 'É relativa: admite prova em contrário pelo administrado.' }
    ]
  };
  const { items } = window.aiPdf.normalizeItems(sampleRaw, c.id);
  for (const it of items) await window.db.put('items', it);
  await refreshAll();
  renderAll();
  toast('Exemplo de 5 itens carregado!');
}

// ---------- Eventos ----------
function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((b) => b.onclick = () => showScreen(b.dataset.screen));
  document.querySelectorAll('[data-mtab]').forEach((b) => b.onclick = () => showManageTab(b.dataset.mtab));
  $('theme-toggle').onclick = toggleTheme;
  $('reminder-backup-btn').onclick = () => showScreen('settings');

  $('concurso-select').onchange = async (e) => {
    state.activeConcursoId = e.target.value || null;
    await window.db.setSetting('activeConcursoId', state.activeConcursoId);
    state.items = state.activeConcursoId ? await window.db.getItemsByConcurso(state.activeConcursoId) : [];
    state.session = null;
    renderAll();
  };

  // Hoje
  $('start-now-btn').onclick = async () => {
    if (state.starting) return;
    if (state.session && state.session.queueIds && state.session.index < state.session.queueIds.length) showScreen('study');
    else await startSession({ mode: 'normal' });
  };
  document.querySelectorAll('[data-study-type]').forEach((button) => {
    button.onclick = () => {
      if (state.starting || (state.session && state.session.index < state.session.queueIds.length)) return;
      state.studyType = button.dataset.studyType;
      renderHome();
    };
  });
  $('hard-day-btn').onclick = () => startSession({ mode: 'hard', contentType: 'questao' });
  $('load-sample-btn').onclick = loadSample;
  $('home-plan-btn').onclick = () => { state.planWeekOffset = 0; showScreen('manage'); showManageTab('plano'); };
  $('home-edit-contest').onclick = () => {
    const c = getActiveConcurso();
    if (c) openContestEditor(c.id); else showScreen('manage');
  };
  $('packing-add-btn').onclick = async () => {
    const c = getActiveConcurso(); if (!c) return;
    c.oQueLevar = [...(c.oQueLevar || []), { text: '', checked: false }];
    await window.db.put('concursos', c); renderHome();
    const fields = $('packing-list').querySelectorAll('[data-pack-text]'); fields[fields.length - 1]?.focus();
  };
  $('enroll-start').onchange = (event) => saveEnrollmentField('inicio', event.target.value);
  $('enroll-end').onchange = (event) => saveEnrollmentField('fim', event.target.value);
  $('enroll-payment').onchange = (event) => saveEnrollmentField('pagamentoAte', event.target.value);
  $('enroll-url').onchange = (event) => saveEnrollmentField('linkOficial', event.target.value.trim());
  $('enroll-done').onchange = (event) => saveEnrollmentField('jaMeInscrevi', event.target.checked);
  $('payment-done').onchange = async (event) => {
    const c = getActiveConcurso(); if (!c) return;
    c.inscricao = { ...(c.inscricao || {}), jaPaguei: event.target.checked, isento: event.target.checked ? false : Boolean(c.inscricao && c.inscricao.isento) };
    await window.db.put('concursos', c); renderEnrollment(c);
  };
  $('payment-exempt').onchange = async (event) => {
    const c = getActiveConcurso(); if (!c) return;
    c.inscricao = { ...(c.inscricao || {}), isento: event.target.checked, jaPaguei: event.target.checked ? false : Boolean(c.inscricao && c.inscricao.jaPaguei) };
    await window.db.put('concursos', c); renderEnrollment(c);
  };
  $('enroll-open-link').onclick = () => {
    const url = $('enroll-url').value.trim();
    if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener');
  };
  $('plan-week-prev').onclick = () => { state.planWeekOffset--; renderManage(); };
  $('plan-week-next').onclick = () => { state.planWeekOffset++; renderManage(); };

  // Estudo
  $('study-pause-btn').onclick = async () => {
    if (state.timer.running) toggleTimer();
    if (state.session) await window.db.setSetting('pausedSession', state.session);
    showScreen('home');
    toast('Ponto salvo. Volte quando quiser.');
  };
  $('study-empty-home').onclick = () => showScreen('home');
  $('timer-toggle-btn').onclick = toggleTimer;
  $('timer-next-phase-btn').onclick = nextTimerPhase;

  // Revisão
  $('rev-subject').onchange = renderReview;
  $('rev-topic').onchange = renderReview;
  document.querySelectorAll('[data-rev-filter]').forEach((b) => {
    b.onclick = () => {
      state.revFilter = b.dataset.revFilter;
      document.querySelectorAll('[data-rev-filter]').forEach((x) => x.classList.toggle('active', x === b));
      renderReview();
    };
  });
  $('rev-start-filtered').onclick = () => {
    const ids = getFilteredReviewItems().map((i) => i.id);
    if (ids.length) startSession({ mode: 'filter', customIds: ids });
  };

  // Fluxo simples de cadastro
  document.querySelectorAll('[data-create-mode]').forEach((b) => b.onclick = () => showCreateMode(b.dataset.createMode));
  $('edital-url-open').onclick = async () => {
    try {
      const u = new URL($('edital-url').value.trim()); if (!/^https?:$/.test(u.protocol)) throw new Error();
      try {
        const response = await fetch(u.href);
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (/pdf/i.test(blob.type) || /\.pdf(?:$|[?#])/i.test(u.href)) {
          const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'edital.pdf', { type: 'application/pdf' }));
          $('edital-file').files = transfer.files; showManageTab('edital'); $('edital-read-btn').click(); return;
        }
        throw new Error();
      } catch {
        window.open(u.href, '_blank', 'noopener');
        toast('O site bloqueou o acesso automático. Baixe o PDF e envie-o aqui.');
      }
    } catch { toast('Cole um link válido começando com http:// ou https://.'); }
  };
  $('edital-url-prompt').onclick = async () => {
    showManageTab('edital');
    $('edital-extract-card').classList.remove('hidden');
    const prompt = `Pesquise na web o edital deste concurso: ${$('edital-url').value.trim() || '[link]'}\nCargo: [informe o cargo]. Liste TODAS as matérias gerais e específicas e todos os tópicos, sem resumir. Responda somente com JSON: {"nome":"","cargo":"","dataProva":"AAAA-MM-DD ou vazio","formatoAlternativas":"","materias":[{"nome":"","tipo":"geral ou especifica","questoes":5,"peso":1,"topicos":[]}]}`;
    try { await navigator.clipboard.writeText(prompt); toast('Pedido copiado. Cole em uma IA com busca na web.'); }
    catch { $('edital-json-input').value = prompt; showManageTab('edital'); }
  };

  // Criar concurso manual
  $('add-concurso-btn').onclick = async () => {
    const nome = $('new-c-name').value.trim();
    if (!nome) { toast('Digite o nome do concurso.'); return; }
    const existing = state.editingConcursoId ? state.concursos.find((item) => item.id === state.editingConcursoId) : null;
    const c = {
      ...(existing || {}),
      id: existing ? existing.id : window.uid('c'),
      nome,
      cargo: $('new-c-cargo').value.trim(),
      dataProva: $('new-c-date').value,
      formatoAlternativas: $('new-c-format').value,
      materias: existing ? (existing.materias || []) : $('new-c-subjects').value.split('\n').map((s) => s.trim()).filter(Boolean).map((subject) => ({ nome: subject, tipo: 'geral', questoes: 5, peso: 1, topicos: [] }))
    };
    if (existing && existing.dataProva !== c.dataProva) c.plan = generatePlan(c);
    await window.db.put('concursos', c);
    state.activeConcursoId = c.id;
    await window.db.setSetting('activeConcursoId', c.id);
    $('new-c-name').value = '';
    $('new-c-cargo').value = '';
    $('new-c-subjects').value = '';
    state.editingConcursoId = null;
    $('add-concurso-btn').textContent = 'Criar concurso';
    $('manual-form').classList.add('hidden');
    await refreshAll();
    renderAll();
    toast(existing ? 'Concurso atualizado!' : 'Concurso criado!');
  };

  // Edital PDF
  $('edital-read-btn').onclick = async () => {
    const file = $('edital-file').files[0];
    if (!file) { toast('Selecione o arquivo PDF do edital.'); return; }
    const st = $('edital-pdf-status');
    const warn = $('edital-empty-warning');
    warn.classList.add('hidden');
    st.textContent = 'Carregando leitor de PDF…';
    try {
      const res = await window.aiPdf.readPdfFile(file, (p, total) => {
        st.textContent = `Lendo página ${p} de ${total}…`;
      });
      state.editalText = res.fullText;
      $('edital-analysis-info').textContent = `Texto encontrado: ${res.numPages} páginas e ${res.fullText.length.toLocaleString('pt-BR')} caracteres. O Gemini receberá o texto inteiro em uma solicitação. Sem texto detectável nas páginas: ${res.emptyPages.length || 'nenhuma'}.`;
      st.textContent = `PDF lido: ${res.numPages} página(s).`;
      if (res.emptyPages.length) {
        warn.textContent = `Atenção: página(s) sem texto (talvez escaneada/imagem): ${res.emptyPages.join(', ')}.`;
        warn.classList.remove('hidden');
      }
      $('edital-extract-card').classList.remove('hidden');
    } catch (err) {
      st.textContent = err.message || 'Erro ao ler o PDF.';
    }
  };

  $('edital-copy-prompt-btn').onclick = async () => {
    if (!state.editalText) { toast('Leia um edital PDF primeiro.'); return; }
    const analysis = window.aiPdf.splitEditalText(state.editalText, 28000, $('edital-cargo').value.trim());
    const parts = $('edital-prompt-parts'); parts.innerHTML = ''; parts.classList.toggle('hidden', analysis.chunks.length < 2);
    for (let i = 1; i <= analysis.chunks.length; i++) {
      const button = document.createElement('button'); button.className = 'btn-ghost'; button.textContent = `Copiar parte ${i} de ${analysis.chunks.length}`;
      button.onclick = async () => { await navigator.clipboard.writeText(window.aiPdf.buildEditalPrompt(state.editalText, $('edital-cargo').value.trim(), { part: i })); toast(`Parte ${i} copiada.`); };
      parts.appendChild(button);
    }
    const prompt = window.aiPdf.buildEditalPrompt(state.editalText, $('edital-cargo').value.trim());
    try { await navigator.clipboard.writeText(prompt); toast(analysis.chunks.length > 1 ? 'Prompt completo copiado. Se a IA recusar, use as partes abaixo.' : 'Pedido copiado para a IA.'); }
    catch { $('edital-json-input').value = prompt; toast('Copie o pedido no campo abaixo.'); }
  };

  $('edital-gemini-btn').onclick = async () => {
    if (!state.editalText) { toast('Leia um edital PDF primeiro.'); return; }
    const apiKey = await window.db.getSetting('geminiApiKey', '');
    const model = await window.db.getSetting('geminiModel', window.DEFAULT_MODEL);
    const st = $('edital-pdf-status');
    st.textContent = 'Extraindo dados com o Gemini…';
    try {
      const prompt = window.aiPdf.buildEditalPrompt(state.editalText, $('edital-cargo').value.trim());
      const raw = await window.aiPdf.callGemini({ prompt, apiKey, model });
      state.editalDraft = window.aiPdf.extractJson(raw);
      renderEditalPreview();
      st.textContent = 'Pronto! Confira e edite abaixo antes de salvar.';
    } catch (err) {
      st.textContent = apiKey && state.editalText.length > 45000
        ? `${err.message} O edital inteiro (${state.editalText.length.toLocaleString('pt-BR')} caracteres) foi enviado, sem corte. Se a falha for por tamanho, use “Copiar prompt” por partes.`
        : err.message;
    }
  };

  $('edital-parse-json-btn').onclick = () => {
    try {
      state.editalDraft = window.aiPdf.extractJson($('edital-json-input').value);
      renderEditalPreview();
      toast('Confira e edite os dados antes de salvar.');
    } catch (err) {
      toast(err.message, 3500);
    }
  };

  $('pv-add-subject-btn').onclick = () => {
    if (!state.editalDraft) state.editalDraft = { materias: [] };
    syncDraftFromInputs();
    state.editalDraft.materias.push({ nome: '', tipo: 'geral', questoes: 5, peso: 1, topicos: [] });
    renderEditalPreview();
  };

  $('pv-save-concurso-btn').onclick = async () => {
    syncDraftFromInputs();
    const d = state.editalDraft;
    if (!d || !d.nome) { toast('Informe o nome do concurso.'); return; }
    const c = {
      id: window.uid('c'),
      nome: d.nome,
      cargo: d.cargo,
      dataProva: d.dataProva,
      formatoAlternativas: d.formatoAlternativas || '5 (A-E)',
      materias: d.materias || [],
      oQueLevar: (d.oQueLevar || []).map((item) => ({ text: typeof item === 'string' ? item : item.text || '', checked: false })),
      inscricao: { ...(d.inscricao || {}), jaMeInscrevi: false, jaPaguei: false, isento: false }
    };
    c.plan = generatePlan(c);
    await window.db.put('concursos', c);
    state.activeConcursoId = c.id;
    await window.db.setSetting('activeConcursoId', c.id);
    await refreshAll();
    renderAll();
    toast('Concurso salvo e plano gerado!');
    showManageTab('plano');
  };

  // Gerar lote por tópico
  $('gen-subject').onchange = () => {
    const c = getActiveConcurso();
    if (!c || !c.materias) return;
    const mat = c.materias.find((m) => m.nome === $('gen-subject').value);
    const topics = (mat && mat.topicos && mat.topicos.length) ? mat.topicos : ['Geral'];
    $('gen-topic').innerHTML = topics.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
  };

  $('gen-copy-prompt-btn').onclick = async () => {
    const c = getActiveConcurso();
    const prompt = window.aiPdf.buildTopicBatchPrompt({
      concursoNome: c ? c.nome : '',
      cargo: c ? c.cargo : '',
      materia: $('gen-subject').value,
      topico: $('gen-topic').value,
      formatoAlternativas: c ? c.formatoAlternativas : '5 (A-E)',
      qtdFlashcards: Number($('gen-qtd-fc').value) || 3,
      qtdQuestoes: Number($('gen-qtd-q').value) || 3
    });
    try { await navigator.clipboard.writeText(prompt); toast('Prompt copiado! Cole na IA e traga o JSON.'); }
    catch { $('json-paste-input').value = prompt; toast('Copie o prompt no campo abaixo.'); }
  };

  $('gen-gemini-btn').onclick = async () => {
    if (state.generating) return;
    state.generating = true;
    $('gen-gemini-btn').disabled = true;
    try {
    const c = getActiveConcurso();
    if (!c) { toast('Crie ou selecione um concurso primeiro.'); return; }
    const materia = $('gen-subject').value;
    const topico = $('gen-topic').value;
    const cacheKey = `${c.id}::${materia}::${topico}`.toLowerCase();
    const st = $('gen-status');

    const cached = await window.db.get('cache', cacheKey);
    const topicItems = getTopicItems(c.id, { materia, topico });
    if (cached && topicItems.length) {
      st.textContent = `Este tópico já foi gerado em ${new Date(cached.at).toLocaleDateString('pt-BR')} (${cached.count} itens salvos). Não geramos de novo para economizar.`;
      return;
    }

    const apiKey = await window.db.getSetting('geminiApiKey', '');
    const model = await window.db.getSetting('geminiModel', window.DEFAULT_MODEL);
    st.textContent = 'Gerando lote para este tópico…';
    try {
      const prompt = window.aiPdf.buildTopicBatchPrompt({
        concursoNome: c.nome,
        cargo: c.cargo,
        materia,
        topico,
        formatoAlternativas: c.formatoAlternativas,
        qtdFlashcards: Number($('gen-qtd-fc').value) || 3,
        qtdQuestoes: Number($('gen-qtd-q').value) || 3
      });
      const raw = await window.aiPdf.callGemini({ prompt, apiKey, model });
      const parsed = window.aiPdf.extractJson(raw);
      const { items, warnings } = window.aiPdf.normalizeItems(parsed, c.id, materia, topico);
      for (const it of items) await window.db.put('items', it);
      await window.db.put('cache', { key: cacheKey, at: new Date().toISOString(), count: items.length });
      await refreshAll();
      renderAll();
      st.textContent = `Salvos ${items.length} item(ns)!${warnings.length ? ' Avisos: ' + warnings.join(' ') : ''}`;
    } catch (err) {
      st.textContent = err.message + ' Você pode tentar de novo depois.';
    }
    } finally {
      state.generating = false;
      $('gen-gemini-btn').disabled = false;
    }
  };

  $('json-import-btn').onclick = async () => {
    const c = getActiveConcurso();
    if (!c) { toast('Crie ou selecione um concurso primeiro.'); return; }
    const st = $('json-import-status');
    try {
      const parsed = window.aiPdf.extractJson($('json-paste-input').value);
      const { items, warnings } = window.aiPdf.normalizeItems(parsed, c.id, $('gen-subject').value, $('gen-topic').value);
      for (const it of items) await window.db.put('items', it);
      $('json-paste-input').value = '';
      await refreshAll();
      renderAll();
      st.textContent = `Importados ${items.length} item(ns) com sucesso!${warnings.length ? ' Avisos: ' + warnings.join(' ') : ''}`;
    } catch (err) {
      st.textContent = err.message;
    }
  };

  // Provas antigas
  $('prova-process-btn').onclick = async () => {
    const c = getActiveConcurso();
    if (!c) { toast('Selecione um concurso primeiro.'); return; }
    const provaFile = $('prova-file').files[0];
    const gabFile = $('gabarito-file').files[0];
    if (!provaFile) { toast('Selecione o PDF da prova antiga.'); return; }
    const st = $('prova-status');
    const warn = $('prova-empty-warning');
    warn.classList.add('hidden');
    st.textContent = 'Lendo PDF da prova…';
    try {
      const provaRes = await window.aiPdf.readPdfFile(provaFile, (p, t) => st.textContent = `Prova: página ${p}/${t}`);
      let gabText = '';
      const emptyWarnings = [];
      if (provaRes.emptyPages.length) emptyWarnings.push(`Prova sem texto nas págs.: ${provaRes.emptyPages.join(', ')}`);
      if (gabFile) {
        st.textContent = 'Lendo PDF do gabarito…';
        const gabRes = await window.aiPdf.readPdfFile(gabFile, (p, t) => st.textContent = `Gabarito: página ${p}/${t}`);
        gabText = gabRes.fullText;
        if (gabRes.emptyPages.length) emptyWarnings.push(`Gabarito sem texto nas págs.: ${gabRes.emptyPages.join(', ')}`);
      }
      if (emptyWarnings.length) {
        warn.textContent = emptyWarnings.join(' | ');
        warn.classList.remove('hidden');
      }
      const { items, stats } = window.aiPdf.matchProvaAndGabarito(
        provaRes.fullText,
        gabText,
        c.id,
        $('prova-materia').value.trim() || 'Prova antiga',
        $('prova-topico').value.trim() || 'Geral'
      );
      for (const it of items) await window.db.put('items', it);
      await refreshAll();
      renderAll();
      st.textContent = `Importadas ${stats.imported} de ${stats.totalParsed} questões • ${stats.ignoredAnnulled} anulada(s) ignorada(s) • ${stats.withoutKey} sem gabarito • ${stats.imageFlagged} marcada(s) p/ conferir (imagem/tabela).`;
    } catch (err) {
      st.textContent = err.message || 'Erro ao processar prova.';
    }
  };

  // Plano
  $('plan-regen-btn').onclick = async () => {
    const c = getActiveConcurso();
    if (!c) return;
    c.plan = generatePlan(c);
    await window.db.put('concursos', c);
    renderAll();
    toast('Plano redistribuído a partir de hoje.');
  };

  // Ajustes — API
  $('set-save-api-btn').onclick = async () => {
    const key = $('set-api-key').value.trim();
    const model = $('set-model').value.trim() || window.DEFAULT_MODEL;
    await window.db.setSetting('geminiApiKey', key);
    await window.db.setSetting('geminiModel', model);
    loadSettingsUI();
    toast('Configuração salva só neste aparelho.');
  };
  $('set-clear-api-btn').onclick = async () => {
    await window.db.setSetting('geminiApiKey', '');
    loadSettingsUI();
    toast('Chave removida deste aparelho.');
  };

  // Ajustes — Backup
  $('export-backup-btn').onclick = async () => {
    const data = await window.db.exportBackup();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `concursofoco-backup-${window.todayKey(0)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    loadSettingsUI();
    renderBackupReminder();
    toast('Backup exportado (sem a chave de API).');
  };

  $('import-backup-btn').onclick = async () => {
    const file = $('import-backup-file').files[0];
    if (!file) { toast('Selecione um arquivo .json.'); return; }
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      await window.db.importBackup(json);
      await refreshAll();
      renderAll();
      loadSettingsUI();
      toast('Backup importado com sucesso!');
    } catch (err) {
      toast(err.message || 'Arquivo de backup inválido.', 3500);
    }
  };
}

document.addEventListener('DOMContentLoaded', init);
