// src/lib/api.js
//
// Camada de acesso a dados do Supabase. Toda função aqui devolve objetos já
// no formato camelCase que o resto do app (Header, QuizEngine, Leaderboard,
// AdminDashboard, UserProfile...) já espera — assim GameContext.jsx é o
// único lugar que realmente precisa saber que os dados agora vêm de rede.
//
// Convenção: funções lançam (throw) o erro do Supabase quando falham;
// quem chama decide como tratar (GameContext costuma capturar e guardar em
// `authError`/estado de erro).

import { supabase } from './supabase';

// ---------------------------------------------------------------------------
// Mapeamento DB (snake_case) <-> app (camelCase)
// ---------------------------------------------------------------------------
export function mapUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.full_name,
    jobTitle: row.job_title,
    role: row.role,
    companyId: row.company_id,
    avatarUrl: row.avatar_url,
    xp: row.xp,
    level: row.level,
    // Vidas (lives/maxLives/lastHeartLostAt) NÃO vêm mais daqui — são por
    // curso agora, buscadas à parte via fetchUserCourseHearts e mescladas em
    // user.heartsByCourse pelo GameContext (ver loadHeartsSafely).
    streak: row.streak,
    streakFreezes: row.streak_freezes,
    gems: row.gems,
    weeklyXp: row.weekly_xp,
    weekStart: row.week_start,
    lastStudyDate: row.last_study_date,
    currentLevelId: row.current_level_id,
    currentLevelSince: row.current_level_since,
    timeSpentMinutes: row.time_spent_minutes,
    trialExpiresAt: row.trial_expires_at,
    lastSeenChangelogVersion: row.last_seen_changelog_version,
    // CNPJ do escritório, digitado voluntariamente no perfil — só um
    // agrupamento pro Ranking do Escritório (get_office_leaderboard), sem
    // relação com companies.cnpj (esse é de cobrança).
    officeCnpj: row.office_cnpj,
    // Vem de um select aninhado (`companies(expires_at)`, ver fetchProfile)
    // quando o usuário tem company_id — vencimento herdado do plano
    // Corporativo da empresa, ver isAccessExpired() em GameContext.jsx.
    companyExpiresAt: row.companies?.expires_at ?? null,
  };
}

// Inverso de mapUserRow, só para as colunas que a UI tem permissão de
// alterar via updateProfile/updateGameStats (nunca id, email, role, company_id).
function toUserPatch(patch) {
  const map = {
    name: 'full_name',
    jobTitle: 'job_title',
    avatarUrl: 'avatar_url',
    xp: 'xp',
    level: 'level',
    streak: 'streak',
    streakFreezes: 'streak_freezes',
    gems: 'gems',
    weeklyXp: 'weekly_xp',
    weekStart: 'week_start',
    lastStudyDate: 'last_study_date',
    currentLevelId: 'current_level_id',
    currentLevelSince: 'current_level_since',
    timeSpentMinutes: 'time_spent_minutes',
    lastSeenChangelogVersion: 'last_seen_changelog_version',
    officeCnpj: 'office_cnpj',
  };
  const dbPatch = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const column = map[key];
    if (column) dbPatch[column] = value;
  }
  return dbPatch;
}

export function mapLessonRow(row) {
  return {
    id: row.id,
    courseId: row.course_id,
    careerLevelId: row.career_level_id,
    type: row.type,
    title: row.title,
    xpReward: row.xp_reward,
    questionCount: row.question_count,
    passThreshold: row.pass_threshold,
    orderIndex: row.order_index,
  };
}

export function mapQuestionRow(row) {
  return {
    id: row.id,
    level: row.level,
    type: row.type,
    scenario: row.scenario,
    question: row.question,
    options: row.options,
    correctAnswer: row.correct_answer,
    explanation: row.explanation,
    pacciTip: row.pacci_tip,
    topic: row.topic,
  };
}

export function mapCourseRow(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    icon: row.icon,
    color: row.color,
    bannerUrl: row.banner_url,
    contentVersion: row.content_version,
    locked: !row.is_active,
    orderIndex: row.order_index,
  };
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
export async function getCompanyByCode(code) {
  const normalized = String(code ?? '').trim().toUpperCase();
  const { data, error } = await supabase
    .from('companies')
    .select('id, name, company_code')
    .eq('company_code', normalized)
    .maybeSingle();
  if (error) throw error;
  return data ? { id: data.id, name: data.name, code: data.company_code } : null;
}

// Checa código de empresa + plano ativo + vaga disponível ANTES de tentar
// criar a conta (RPC SECURITY DEFINER, ver check_company_capacity() no
// schema.sql — precisa rodar antes de existir sessão, por isso não é uma
// query direta em `companies`/`users`). Devolve mensagem amigável pronta
// pra mostrar; a garantia de verdade continua sendo o trigger
// handle_new_auth_user() no banco (roda de novo, dentro da transação).
export async function checkCompanyCapacity(companyCode) {
  const { data, error } = await supabase.rpc('check_company_capacity', { p_company_code: companyCode });
  if (error) throw error;
  return data?.[0] ?? { is_valid: false, reason: 'Código de empresa inválido.', company_id: null };
}

// Cadastro público — vai pra Edge Function public-register em vez de
// supabase.auth.signUp() direto: essa function cria a conta já confirmada
// (email_confirm: true) igual ao "Testar Grátis"/Painel de Contingência,
// então não depende do "Confirm email" do painel do Supabase nem do envio
// de e-mail de ninguém. Uma vez criada, faz signInWithPassword logo em
// seguida com as mesmas credenciais pra já devolver uma sessão ativa.
export async function signUp({ email, password, fullName, jobTitle, companyCode }) {
  const { error: registerError } = await supabase.functions.invoke('public-register', {
    body: { email, password, fullName, jobTitle, companyCode },
  });
  if (registerError) {
    throw new Error(await functionErrorMessage(registerError, 'Não foi possível cadastrar.'));
  }

  const { data, error: signInError } = await supabase.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;
  return data;
}

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

// Chama a Edge Function que cria a conta de teste de 24h e dispara o
// e-mail com as credenciais (ver supabase/functions/send-trial-email).
export async function requestTrialAccess(email, fullName) {
  const { data, error } = await supabase.functions.invoke('send-trial-email', { body: { email, fullName } });
  if (error) {
    // supabase-js embrulha erros HTTP não-2xx em FunctionsHttpError; o corpo
    // com a mensagem amigável da function fica em error.context.
    const message = data?.error || error.message || 'Não foi possível criar o acesso de teste.';
    throw new Error(message);
  }
  return data;
}

// Best-effort: registra o lead (mesma Edge Function/tabela/e-mail de aviso
// "Novo lead recebido" usada por public/comece.html) sempre que alguém
// inicia o Teste Grátis pelo próprio app. Nunca deve travar o fluxo de
// criação da conta de teste — por isso engole o erro em vez de lançar.
export async function captureMarketingLead({ fullName, email, phone, companyName, source }) {
  try {
    const { error } = await supabase.functions.invoke('capture-marketing-lead', {
      body: { fullName, email, phone, companyName, source },
    });
    if (error) console.error('captureMarketingLead failed (non-fatal):', error);
  } catch (err) {
    console.error('captureMarketingLead failed (non-fatal):', err);
  }
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

// Senha vive em auth.users (gerenciada pelo Supabase Auth), não em
// public.users — por isso é uma chamada separada de updateProfile().
export async function updatePassword(newPassword) {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function getCurrentSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

// "Esqueci minha senha": manda um e-mail com um link que loga o usuário numa
// sessão de recuperação (evento PASSWORD_RECOVERY, ver onAuthStateChange
// abaixo) — é essa sessão que permite trocar a senha em updatePassword(),
// sem precisar saber a senha antiga.
export async function resetPasswordForEmail(email) {
  const redirectTo = `${window.location.origin}/`;
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) throw error;
}

// Checagem por e-mail (sem sessão/senha) se o acesso já está expirado —
// usada por "Esqueci minha senha" pra mostrar ACCESS_EXPIRED_MESSAGE em vez
// de mandar um link de redefinição que não resolveria nada (ver
// isAccessExpired() em GameContext.jsx, mesma regra aplicada no login).
// RPC SECURITY DEFINER porque roda sem sessão; se o e-mail não existir,
// devolve false (não revela se a conta existe) e o fluxo normal segue.
export async function checkAccessExpiredByEmail(email) {
  const { data, error } = await supabase.rpc('check_access_expired_by_email', { p_email: email });
  if (error) throw error;
  return Boolean(data);
}

// Repassa o tipo do evento (não só a sessão) — GameContext precisa
// distinguir PASSWORD_RECOVERY de um logout/expiração de token comuns.
export function onAuthStateChange(callback) {
  const { data } = supabase.auth.onAuthStateChange((event, session) => callback(session, event));
  return () => data.subscription.unsubscribe();
}

// ---------------------------------------------------------------------------
// Perfil
// ---------------------------------------------------------------------------
export async function fetchProfile(userId) {
  // `companies(expires_at)` é um select aninhado via FK (users.company_id
  // -> companies.id) — traz o vencimento do plano Corporativo (se houver)
  // na mesma consulta, sem precisar de uma segunda ida ao banco.
  const { data, error } = await supabase
    .from('users')
    .select('*, companies(expires_at)')
    .eq('id', userId)
    .single();
  if (error) throw error;
  return mapUserRow(data);
}

export async function updateProfile(userId, patch) {
  const { data, error } = await supabase
    .from('users')
    .update(toUserPatch(patch))
    .eq('id', userId)
    .select('*')
    .single();
  if (error) throw error;
  return mapUserRow(data);
}

// Atualiza só as estatísticas de jogo (xp, vidas, streak, tempo...) — mesma
// tabela do perfil, mas separado por clareza semântica em quem chama.
export const updateGameStats = updateProfile;

// ---------------------------------------------------------------------------
// Conteúdo (cursos / lições / questões) — ver src/lib/contentCache.js pra
// como fetchCourseContentBundle é cacheado em IndexedDB no cliente.
// ---------------------------------------------------------------------------

// Metadado leve de curso (sem lições/questões) — chamado no login, monta os
// cards da Home (título/ícone/progresso) sem baixar nenhum conteúdo pesado.
// RLS já filtra pra só os cursos ativos+liberados pra empresa do usuário.
export async function fetchCourses() {
  const { data, error } = await supabase.from('courses').select('*').order('order_index');
  if (error) throw error;
  return data.map(mapCourseRow);
}

// Painel "Metadados do Curso" (master): cria/edita o registro do curso em
// si — título, descrição, ícone, cor, banner, ativo. Escrita direta via
// supabase-js, protegida pela policy courses_write_master (RLS) — sem Edge
// Function, mesmo padrão de updateProfile. Não mexe em lições/questões
// (ver adminImportCourseContent para isso).
export async function adminUpsertCourse(course) {
  const payload = {
    id: course.id,
    title: course.title,
    description: course.description || null,
    icon: course.icon || null,
    color: course.color || null,
    banner_url: course.bannerUrl || null,
    is_active: Boolean(course.isActive),
    order_index: course.orderIndex ?? 0,
  };
  const { data, error } = await supabase.from('courses').upsert(payload, { onConflict: 'id' }).select().single();
  if (error) throw error;
  return mapCourseRow(data);
}

// Lições de um curso, SEM as questões (linhas pequenas) — permite montar
// "Continuar de onde parei"/applyProgressToModules sem abrir o curso.
export async function fetchLessonsForCourse(courseId) {
  const { data, error } = await supabase
    .from('lessons')
    .select('*')
    .eq('course_id', courseId)
    .order('order_index');
  if (error) throw error;
  return data.map(mapLessonRow);
}

// Carregada sob demanda (não no login) — cada lição busca suas próprias
// ~3-20 questões quando é aberta. Mantida por compatibilidade/uso pontual;
// o caminho normal de jogo usa fetchCourseContentBundle (busca o curso
// inteiro de uma vez, cacheado — ver contentCache.ensureCourseContent).
export async function fetchQuestionsForLesson(lessonId) {
  const { data, error } = await supabase
    .from('questions')
    .select('*')
    .eq('lesson_id', lessonId)
    .order('order_index');
  if (error) throw error;
  return data.map(mapQuestionRow);
}

// Bundle pesado: todas as questões de um curso inteiro (~1,2MB pra Reforma
// Tributária, 1275 linhas sozinha), agrupadas por lesson_id no formato que
// startLessonState já espera (questionBank[courseId][lessonId]). Chamado só
// quando o usuário abre um curso de verdade, nunca no login.
//
// Paginado em blocos de 1000 via .range() — um .select('*') sem range()
// fica sujeito ao limite padrão de linhas por requisição do PostgREST
// (db-max-rows do projeto, comumente 1000), que corta o resultado em
// silêncio, sem erro nenhum: a query simplesmente devolve menos linhas do
// que existem. Com um curso já passando de 1000 questões (Reforma
// Tributária sozinha), isso fazia lições inteiras "sumirem" do bundle
// (ver bug relatado: "Nenhuma questão disponível" numa lição que o banco
// comprovadamente tinha questão cadastrada). O laço continua pedindo o
// próximo bloco a partir de quantas linhas já foram acumuladas — não do
// tamanho fixo pedido — e só para quando um bloco volta vazio, então
// funciona corretamente mesmo que o limite real do projeto seja menor que
// os 1000 por página que pedimos aqui.
export async function fetchCourseContentBundle(courseId) {
  const PAGE_SIZE = 1000;
  let rows = [];
  for (;;) {
    const from = rows.length;
    const { data, error } = await supabase
      .from('questions')
      .select('*')
      .eq('course_id', courseId)
      .order('lesson_id')
      .order('order_index')
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    rows = rows.concat(data);
  }
  const questionBank = {};
  for (const row of rows) {
    (questionBank[row.lesson_id] ??= []).push(mapQuestionRow(row));
  }
  return questionBank;
}

// Carimbo de versão — 1 query de 1 linha, usada pra decidir se o cache local
// (IndexedDB) de um curso ainda vale ou se precisa rebaixar o bundle pesado.
export async function fetchCourseContentVersion(courseId) {
  const { data, error } = await supabase.from('courses').select('content_version').eq('id', courseId).single();
  if (error) throw error;
  return data.content_version;
}

// Pra uma futura "Lição de Manutenção/Revisão" multi-curso em modo Supabase
// (hoje a Revisão Diária, ver getDailyReviewQuestions em GameContext.jsx,
// continua só no banco local mockData.js/CAREER_LEVELS nos dois modos — fora
// do escopo desta leva de mudanças) — `courseIds` já filtra de quais cursos
// sortear, mas ainda não tem chamador. Com ~1000 linhas por curso o custo de
// trazer tudo e embaralhar no cliente é irrelevante; se o banco de questões
// crescer muito, troque por uma function `ORDER BY random() LIMIT n` no Postgres.
export async function fetchRandomQuestions(count, courseIds) {
  let query = supabase.from('questions').select('*');
  if (courseIds?.length) query = query.in('course_id', courseIds);
  const { data, error } = await query;
  if (error) throw error;
  const shuffled = [...data].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count).map(mapQuestionRow);
}

// ---------------------------------------------------------------------------
// Vidas por curso (public.user_course_hearts) — substituiu as colunas soltas
// lives/max_lives/last_heart_lost_at em public.users: um placar único por
// conta deixava um usuário sem conseguir treinar um segundo curso só porque
// tinha zerado as vidas no primeiro. Agora cada curso tem seu próprio pool.
// ---------------------------------------------------------------------------
export async function fetchUserCourseHearts(userId) {
  const { data, error } = await supabase
    .from('user_course_hearts')
    .select('course_id, lives, max_lives, last_heart_lost_at')
    .eq('user_id', userId);
  if (error) throw error;
  const map = {};
  for (const row of data) {
    map[row.course_id] = { lives: row.lives, maxLives: row.max_lives, lastHeartLostAt: row.last_heart_lost_at };
  }
  return map;
}

export async function upsertUserCourseHearts(userId, courseId, { lives, lastHeartLostAt }) {
  const { error } = await supabase
    .from('user_course_hearts')
    .upsert(
      { user_id: userId, course_id: courseId, lives, last_heart_lost_at: lastHeartLostAt },
      { onConflict: 'user_id,course_id' }
    );
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Progresso do usuário
// ---------------------------------------------------------------------------
export async function fetchUserProgress(userId) {
  const { data, error } = await supabase
    .from('user_progress')
    .select('*')
    .eq('user_id', userId)
    .order('created_at');
  if (error) throw error;
  return data.map((row) => ({
    id: row.id,
    lessonId: row.lesson_id,
    completedAt: row.completed_at,
    score: row.score,
    passed: row.passed,
  }));
}

export async function recordLessonProgress({ userId, lessonId, score = null, passed = null }) {
  const { data, error } = await supabase
    .from('user_progress')
    .insert({
      user_id: userId,
      lesson_id: lessonId,
      completed_at: new Date().toISOString(),
      score,
      passed,
    })
    .select('*')
    .single();
  if (error) throw error;
  return { id: data.id, lessonId: data.lesson_id, completedAt: data.completed_at, score: data.score, passed: data.passed };
}

// Uma linha por PERGUNTA respondida (granularidade fina o bastante pro
// gráfico de Desempenho por Tema do Painel do Gestor — ver GameContext.jsx).
export async function recordQuestionAttempt({ userId, questionId, lessonId, topic, isCorrect }) {
  const { error } = await supabase.from('question_attempts').insert({
    user_id: userId,
    question_id: questionId,
    lesson_id: lessonId,
    topic,
    is_correct: isCorrect,
  });
  if (error) throw error;
}

// "Reportar erro" — motivo é opcional (ver ReportQuestionModal em
// QuizEngine.jsx): quem reporta pode descrever o problema ou só enviar em branco.
export async function reportQuestion({ userId, questionId, questionText, companyId, reason }) {
  const { error } = await supabase.from('question_reports').insert({
    user_id: userId,
    question_id: questionId,
    question_text: questionText,
    company_id: companyId ?? null,
    reason: reason || null,
  });
  if (error) throw error;
}

// Painel de Contingência (master) — aba "Questões Reportadas". Lê todo mundo
// que ainda está 'pending' (RLS já restringe a leitura a master), trazendo
// nome/e-mail de quem reportou via join FK (question_reports.user_id ->
// users.id — RLS de `users` já deixa master ler qualquer linha), e agrupa
// por questão no cliente (contagem + lista de reports, mais recente primeiro).
export async function fetchQuestionReports() {
  const { data, error } = await supabase
    .from('question_reports')
    .select('id, question_id, question_text, reason, created_at, users(full_name, email)')
    .eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (error) throw error;

  const byQuestion = new Map();
  for (const row of data) {
    const entry = byQuestion.get(row.question_id) ?? {
      questionId: row.question_id,
      questionText: row.question_text,
      count: 0,
      lastReportedAt: row.created_at,
      reports: [],
    };
    entry.count += 1;
    entry.reports.push({
      id: row.id,
      reason: row.reason,
      createdAt: row.created_at,
      reporterName: row.users?.full_name ?? 'Usuário removido',
      reporterEmail: row.users?.email ?? null,
    });
    byQuestion.set(row.question_id, entry);
  }
  const reportGroups = Array.from(byQuestion.values());

  // Localização (nível/lição, ex. "Estagiário · Lição 2/38") de cada questão
  // reportada — question_reports.question_id não tem FK pra `questions` (de
  // propósito, ver comentário na criação da tabela em schema.sql: reports
  // antigos continuam legíveis mesmo se a questão for removida depois), então
  // é uma segunda consulta em vez de um embed direto. `lessons.title` já vem
  // pronto no formato "Nível · Lição N/Total" (ver buildLevelLessons em
  // mockData.js / seed) — não precisa recompor a partir de module+order_index.
  // Informativo: uma falha aqui não deve impedir a lista de reports de aparecer.
  try {
    const questionIds = reportGroups.map((g) => g.questionId);
    if (questionIds.length > 0) {
      const { data: questionRows, error: locationError } = await supabase
        .from('questions')
        .select('id, lessons(title)')
        .in('id', questionIds);
      if (locationError) throw locationError;
      const lessonTitleByQuestionId = new Map(
        (questionRows ?? []).map((row) => [row.id, row.lessons?.title ?? null])
      );
      for (const group of reportGroups) {
        group.lessonTitle = lessonTitleByQuestionId.get(group.questionId) ?? null;
      }
    }
  } catch {
    // Segue sem a localização — não é motivo pra esconder os reports.
  }

  return reportGroups;
}

// Modal "Revisar Questão" do Painel de Contingência — busca a questão
// completa (enunciado, alternativas, gabarito, lição) direto da tabela
// `questions` pelo id denormalizado guardado em question_reports.
// `lessons(title)` é um embed via FK de verdade (questions.lesson_id ->
// lessons.id), diferente do lookup manual em fetchQuestionReports acima.
export async function fetchQuestionById(questionId) {
  const { data, error } = await supabase
    .from('questions')
    .select('*, lessons(title)')
    .eq('id', questionId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { ...mapQuestionRow(data), lessonTitle: data.lessons?.title ?? null };
}

// "Editar Gabarito" no modal de revisão — grava o novo correct_answer
// (string | boolean | array, conforme o tipo da questão) direto na tabela
// `questions`. Exige a policy questions_update_master (ver schema.sql).
export async function updateQuestionCorrectAnswer(questionId, correctAnswer) {
  const { error } = await supabase
    .from('questions')
    .update({ correct_answer: correctAnswer })
    .eq('id', questionId);
  if (error) throw error;
}

const REPORT_RESOLVED_GEMS_REWARD = 10;

// Agradecimento por ter reportado uma questão que foi corrigida — credita a
// recompensa direto no saldo (RLS de `users` já deixa master atualizar
// qualquer linha) e registra o aviso que o app mostra no próximo login/Home
// (ver GameContext.jsx e NotificationModal.jsx). Um por USUÁRIO, não por
// report: quem reportou a mesma questão mais de uma vez recebe só uma vez.
async function notifyReportResolved(userId, questionText) {
  const { data: userRow, error: userError } = await supabase
    .from('users')
    .select('gems')
    .eq('id', userId)
    .maybeSingle();
  if (userError) throw userError;

  const { error: gemsError } = await supabase
    .from('users')
    .update({ gems: (userRow?.gems ?? 0) + REPORT_RESOLVED_GEMS_REWARD })
    .eq('id', userId);
  if (gemsError) throw gemsError;

  const { error: notifError } = await supabase.from('user_notifications').insert({
    user_id: userId,
    title: 'Sua sugestão foi aplicada! 🎯',
    message: `Obrigado por ajudar a melhorar o TaxLingo! A questão "${questionText}" reportada por você foi revisada e corrigida pela nossa equipe.`,
    reward_gems: REPORT_RESOLVED_GEMS_REWARD,
  });
  if (notifError) throw notifError;
}

// "Marcar como Corrigida" — arquiva TODOS os reports pendentes dessa questão
// de uma vez (não um por um) e agradece cada colaborador distinto que
// reportou (ver notifyReportResolved).
export async function resolveQuestionReports(questionId, questionText) {
  const { data: pendingRows, error: fetchError } = await supabase
    .from('question_reports')
    .select('user_id')
    .eq('question_id', questionId)
    .eq('status', 'pending');
  if (fetchError) throw fetchError;

  const { error } = await supabase
    .from('question_reports')
    .update({ status: 'resolved' })
    .eq('question_id', questionId)
    .eq('status', 'pending');
  if (error) throw error;

  const reporterIds = Array.from(new Set((pendingRows ?? []).map((row) => row.user_id)));
  await Promise.all(reporterIds.map((userId) => notifyReportResolved(userId, questionText)));
}

// Notificações não lidas (ver GameContext.jsx — checadas ao logar/abrir a Home).
export async function fetchUnreadNotifications(userId) {
  const { data, error } = await supabase
    .from('user_notifications')
    .select('id, title, message, reward_gems, created_at')
    .eq('user_id', userId)
    .eq('read', false)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data.map((row) => ({
    id: row.id,
    title: row.title,
    message: row.message,
    rewardGems: row.reward_gems,
    createdAt: row.created_at,
  }));
}

export async function markNotificationRead(notificationId) {
  const { error } = await supabase.from('user_notifications').update({ read: true }).eq('id', notificationId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Rankings
// ---------------------------------------------------------------------------
// Usa a RPC get_company_leaderboard em vez de um SELECT direto em `users`:
// a policy de RLS dessa tabela só deixa admin/master ler os colegas
// inteiros — um colaborador comum bateria nessa mesma query e só veria a
// própria linha (RLS filtra em silêncio, sem erro), quebrando o Ranking da
// Empresa pra todo mundo que não é gestor.
export async function fetchCompanyLeaderboard(companyId) {
  const { data, error } = await supabase.rpc('get_company_leaderboard', { p_company_id: companyId });
  if (error) throw error;
  return data.map((row) => ({
    id: row.id,
    name: row.full_name,
    avatarUrl: row.avatar_url,
    jobTitle: row.job_title,
    companyId: row.company_id,
    xp: row.xp,
    weeklyXp: row.weekly_xp,
  }));
}

export async function fetchGlobalLeaderboard() {
  const { data, error } = await supabase.rpc('get_global_leaderboard');
  if (error) throw error;
  return data.map((row) => ({
    id: row.id,
    name: row.full_name,
    avatarUrl: row.avatar_url,
    jobTitle: row.job_title,
    companyId: row.company_id,
    xp: row.xp,
    weeklyXp: row.weekly_xp,
  }));
}

// Ranking do Escritório — agrupamento voluntário por CNPJ (users.office_cnpj),
// sem relação com company_id/subscriptions. Mesma RPC-em-vez-de-SELECT-direto
// de fetchCompanyLeaderboard, pelo mesmo motivo de RLS.
export async function fetchOfficeLeaderboard(officeCnpj) {
  const { data, error } = await supabase.rpc('get_office_leaderboard', { p_office_cnpj: officeCnpj });
  if (error) throw error;
  return data.map((row) => ({
    id: row.id,
    name: row.full_name,
    avatarUrl: row.avatar_url,
    jobTitle: row.job_title,
    xp: row.xp,
    weeklyXp: row.weekly_xp,
  }));
}

export async function fetchCompanyUsers(companyId) {
  const { data, error } = await supabase.from('users').select('*').eq('company_id', companyId);
  if (error) throw error;
  return data.map(mapUserRow);
}

// ---------------------------------------------------------------------------
// Assinatura (checkout Asaas)
// ---------------------------------------------------------------------------
export async function fetchSubscription(companyId) {
  const { data, error } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    id: data.id,
    plan: data.plan,
    status: data.status,
    seatsLimit: data.seats_limit,
    currentPeriodEnd: data.current_period_end,
  };
}

// Chama a Edge Function que cria (Starter/Pro) ou renova a assinatura no
// Asaas pra empresa atual e devolve o link da fatura e, quando disponível,
// o QR Code/copia-e-cola do PIX — exibidos direto no SubscriptionModal.jsx
// em vez de redirecionar pra fora do app.
export async function createCheckoutSession({ companyId, plan, cpfCnpj }) {
  const { data, error } = await supabase.functions.invoke('create-asaas-checkout', {
    body: { companyId, plan, cpfCnpj },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível iniciar o checkout.'));
  }
  return data; // { checkoutUrl, pixQrCode?, pixCopyPaste? }
}

// Mesma ideia, via Nitrus (ver supabase/functions/create-nitrus-checkout —
// integração não verificada contra a API real, ver aviso no topo daquele
// arquivo). Aceita tanto uma empresa já cadastrada (`companyId`) quanto uma
// empresa nova (`companyName`/`adminName`), caso em que a empresa só passa
// a existir de fato quando o nitrus-webhook confirmar o pagamento.
export async function createNitrusCheckoutSession({ companyId, companyName, adminName, adminEmail, plan, cpfCnpj }) {
  const { data, error } = await supabase.functions.invoke('create-nitrus-checkout', {
    body: { companyId, companyName, adminName, adminEmail, plan, cpfCnpj },
  });
  if (error) {
    const message = data?.error || error.message || 'Não foi possível iniciar o checkout.';
    throw new Error(message);
  }
  return data; // { checkoutUrl }
}

export async function fetchCompanies() {
  const { data, error } = await supabase.from('companies').select('id, name, company_code, cnpj, max_users');
  if (error) throw error;
  return data.map((c) => ({ id: c.id, name: c.name, code: c.company_code, cnpj: c.cnpj, maxUsers: c.max_users }));
}

// ---------------------------------------------------------------------------
// Painel do Gestor — dados reais da equipe (ver AdminDashboard.jsx)
// ---------------------------------------------------------------------------

// A policy users_select_self_or_company já libera admin/master pra ler a
// própria empresa inteira — não precisa de Edge Function/RPC aqui, é um
// SELECT direto protegido por RLS.
export async function fetchCompanyTeam(companyId) {
  const { data, error } = await supabase.from('users').select('*').eq('company_id', companyId);
  if (error) throw error;
  return data.map(mapUserRow);
}

// Progresso (score por lição, regular ou exame) de uma lista de usuários —
// alimenta "Lições Concluídas" e "Taxa Média de Acertos". Mesma RLS de
// fetchUserProgress, só que a policy user_progress_select_self_or_company
// libera o admin/master ler o progresso de QUALQUER um desses ids, contanto
// que sejam da própria empresa.
export async function fetchCompanyProgress(userIds) {
  if (!userIds?.length) return [];
  const { data, error } = await supabase
    .from('user_progress')
    .select('user_id, lesson_id, score, passed, completed_at')
    .in('user_id', userIds);
  if (error) throw error;
  return data.map((row) => ({
    userId: row.user_id,
    lessonId: row.lesson_id,
    score: row.score,
    passed: row.passed,
    completedAt: row.completed_at,
  }));
}

// Alimenta o gráfico de Desempenho por Tema — usa a RPC get_company_topic_stats
// (agregação em SQL, ver schema.sql) em vez de baixar uma linha por tentativa
// de pergunta: question_attempts só cresce (nunca é limpa) e cresce mais ainda
// conforme novos cursos somam mais tópicos/perguntas, então agregar no banco
// evita que esse gráfico fique cada vez mais pesado de carregar com o tempo.
export async function fetchCompanyTopicStats(companyId) {
  const { data, error } = await supabase.rpc('get_company_topic_stats', { p_company_id: companyId });
  if (error) throw error;
  return data.map((row) => ({ topic: row.topic, total: row.total, correct: row.correct }));
}

// ---------------------------------------------------------------------------
// Plano Corporativo — lead público + contingência do master
// ---------------------------------------------------------------------------

// Em erro (status não-2xx), supabase-js devolve `data: null` — o corpo
// JSON que a Edge Function mandou (com a mensagem amigável, ex.: "Código de
// empresa inválido") só existe dentro de `error.context`, um Response bruto
// que precisa ser lido à parte. Sem isso, toda falha aparecia só como
// "Edge Function returned a non-2xx status code" pro usuário.
async function functionErrorMessage(error, fallback) {
  try {
    const body = await error?.context?.json();
    if (body?.error) return body.error;
  } catch {
    // corpo não era JSON (ou já foi consumido) — cai no fallback abaixo.
  }
  return error?.message || fallback;
}

// Formulário público "Plano Corporativo" (AuthModal.jsx) — a Edge Function
// já gera o cliente + Link de Pagamento no Asaas e manda a proposta por
// e-mail (não é mais só uma captura de lead pro time comercial ligar
// depois). Vai para a Edge Function em vez de INSERT direto porque
// `pending_signups` não tem policy nenhuma de RLS liberada pro cliente
// (ver schema.sql) — só service_role toca nessa tabela.
export async function submitCorporateLead({ companyName, cnpj, contactEmail, phone, seatsRequested }) {
  const { data, error } = await supabase.functions.invoke('create-corporate-lead', {
    body: { companyName, cnpj, contactEmail, phone, seatsRequested },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível enviar sua solicitação.'));
  }
  return data;
}

// Painel de Contingência (master): lista os leads de Plano Corporativo
// ainda não ativados, e libera Plano Individual/Corporativo manualmente —
// pro caso do link de pagamento do Asaas falhar. A Edge Function confere
// de novo, no servidor, que quem está chamando é role='master' (nunca
// confia só no fato de o botão estar visível no front).
export async function fetchPendingCorporateLeads() {
  const { data, error } = await supabase.functions.invoke('admin-provision', {
    body: { action: 'list_leads' },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível carregar os leads.'));
  }
  return data.leads;
}

export async function adminProvisionIndividual({ email, name }) {
  const { data, error } = await supabase.functions.invoke('admin-provision', {
    body: { action: 'create_individual', email, name },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível criar o acesso individual.'));
  }
  return data;
}

export async function adminProvisionCorporate({ companyName, cnpj, maxUsers, expiresInDays, pendingSignupId }) {
  const { data, error } = await supabase.functions.invoke('admin-provision', {
    body: { action: 'create_corporate', companyName, cnpj, maxUsers, expiresInDays, pendingSignupId },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível criar/ativar a empresa.'));
  }
  return data;
}

// Promove/rebaixa quem já se cadastrou com o código da empresa entre
// colaborador e gestor (cadastro normal sempre cria role='employee' — não
// existe hoje nenhum jeito de virar admin sozinho).
export async function adminSetUserRole({ email, role }) {
  const { data, error } = await supabase.functions.invoke('admin-provision', {
    body: { action: 'set_role', email, role },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível definir o papel dessa conta.'));
  }
  return data;
}

// Aba "Gerenciar Usuários" do Painel de Contingência (master): lista todo
// mundo, de todas as empresas — diferente da tabela "Equipe" do Painel do
// Gestor comum, que só mostra a própria empresa.
export async function adminListUsers() {
  const { data, error } = await supabase.functions.invoke('admin-provision', {
    body: { action: 'list_users' },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível carregar os usuários.'));
  }
  return data.users;
}

export async function adminCreateUser({ fullName, email, password, jobTitle, companyId }) {
  const { data, error } = await supabase.functions.invoke('admin-provision', {
    body: { action: 'create_user', fullName, email, password, jobTitle, companyId },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível criar o usuário.'));
  }
  return data;
}

export async function adminUpdateUserCompany({ userId, companyId }) {
  const { data, error } = await supabase.functions.invoke('admin-provision', {
    body: { action: 'update_user_company', userId, companyId },
  });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível trocar a empresa desse usuário.'));
  }
  return data;
}

// Painel "Importar Curso" (master): substitui TODO o conteúdo (lições +
// questões) de um curso de uma vez, a partir de um JSON preparado — ver
// admin-course-import/index.ts para o formato aceito e a validação. O
// payload inteiro (já parseado de JSON para objeto) é repassado como body.
export async function adminImportCourseContent(payload) {
  const { data, error } = await supabase.functions.invoke('admin-course-import', { body: payload });
  if (error) {
    throw new Error(await functionErrorMessage(error, 'Não foi possível importar o conteúdo do curso.'));
  }
  return data;
}
