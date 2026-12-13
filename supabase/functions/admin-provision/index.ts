// supabase/functions/admin-provision/index.ts
//
// Backend do "Painel de Contingência" — só acessível a quem está logado
// com role='master' (o fundador). Existe pra cobrir o caso do link de
// pagamento do Asaas falhar: em vez de depender só do webhook, o master
// consegue liberar Plano Individual ou Plano Corporativo na mão, direto
// pela interface.
//
// IMPORTANTE: a checagem de "é master mesmo?" acontece AQUI, no servidor,
// usando o JWT de quem chamou (supabase-js manda automaticamente no header
// Authorization) — nunca confia só no fato do botão estar visível no
// front-end. Ver verifyMaster() abaixo.
//
// Ações (`action` no corpo da requisição):
//   - "list_leads": lista os leads de Plano Corporativo (pending_signups
//     com status='pending' e plan != 'individual') ainda não ativados.
//   - "create_individual": cria uma conta do Plano Individual na hora —
//     mesmo formato do fluxo automático (nitrus-webhook/asaas-webhook):
//     empresa invisível de 1 vaga + conta de usuário + 180 dias (6 meses) de acesso.
//   - "create_corporate": cria (ou ativa, se pendingSignupId for passado)
//     uma empresa Corporativa com código, limite de vagas e vencimento.
//   - "list_users" / "create_user" / "update_user_company": aba "Gerenciar
//     Usuários" — lista todo mundo (todas as empresas), cria um colaborador
//     manualmente já confirmado, ou reatribui um usuário existente pra
//     outra empresa.
//
// Deploy:
//   supabase functions deploy admin-provision
//   (usa as mesmas RESEND_API_KEY/RESEND_FROM_EMAIL/APP_URL já configuradas
//   pelas outras functions de e-mail — não precisa de secret novo.)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const INDIVIDUAL_ACCESS_DAYS = 180;
const COMBINING_MARKS_RE = /[̀-ͯ]/g;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function generateTempPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 10; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

async function generateCompanyCode(supabase, label) {
  const slug =
    label
      .normalize('NFD')
      .replace(COMBINING_MARKS_RE, '')
      .replace(/[^a-zA-Z]/g, '')
      .toUpperCase()
      .slice(0, 6) || 'EMPRESA';

  for (let attempt = 0; attempt < 5; attempt++) {
    const suffix = Math.floor(1000 + Math.random() * 9000);
    const candidate = `${slug}${suffix}`;
    const { data: existing } = await supabase.from('companies').select('id').eq('company_code', candidate).maybeSingle();
    if (!existing) return candidate;
  }
  return `${slug}${Date.now().toString().slice(-6)}`;
}

async function sendEmail({ to, subject, html }) {
  const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');
  const RESEND_FROM_EMAIL = Deno.env.get('RESEND_FROM_EMAIL') || 'TaxLingo <contato@taxlingo.com.br>';
  if (!RESEND_API_KEY || !to) return;
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: RESEND_FROM_EMAIL, to: [to], subject, html }),
  }).catch((err) => console.error('sendEmail failed (non-fatal):', err));
}

// Confere quem está chamando: pega o JWT do header Authorization (mandado
// automaticamente pelo supabase-js quando o usuário está logado), identifica
// o usuário, e olha o role dele em public.users. Devolve null se não for master.
async function verifyMaster(req, supabaseAnon) {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return null;

  const token = authHeader.replace('Bearer ', '');
  const { data: userData, error: userError } = await supabaseAnon.auth.getUser(token);
  if (userError || !userData?.user) return null;

  // A policy de RLS em public.users libera "id = auth.uid()" pra qualquer
  // um ler o próprio perfil — mas isso só vale se a chamada carregar o JWT
  // de quem está pedindo. supabaseAnon sozinho (só a anon key, sem esse
  // header) é tratado como anônimo pelo Postgrest: auth.uid() vem null, a
  // policy nunca bate, e a consulta sempre volta vazia (isso derrubava
  // TODAS as ações do painel com 403, mesmo pra conta master de verdade).
  // Repassa o Authorization do chamador num client à parte pra essa leitura
  // rodar com a identidade certa.
  const supabaseAsCaller = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_ANON_KEY'), {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authHeader } },
  });

  const { data: profile, error: profileError } = await supabaseAsCaller
    .from('users')
    .select('id, role')
    .eq('id', userData.user.id)
    .maybeSingle();
  if (profileError || !profile || profile.role !== 'master') return null;

  return profile;
}

async function listLeads(supabaseService) {
  const { data, error } = await supabaseService
    .from('pending_signups')
    .select('id, company_name, admin_email, cpf_cnpj, seats_requested, created_at')
    .eq('status', 'pending')
    .neq('plan', 'individual')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

async function createIndividual(supabaseService, { email, name }) {
  const normalizedEmail = String(email ?? '').trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    throw new Error('Informe um e-mail válido.');
  }

  const companyLabel = `Conta Individual — ${name || normalizedEmail}`;
  const companyCode = await generateCompanyCode(supabaseService, companyLabel);
  const { data: company, error: companyError } = await supabaseService
    .from('companies')
    .insert({ name: companyLabel, company_code: companyCode })
    .select('id')
    .single();
  if (companyError) throw companyError;

  const expiresAt = new Date(Date.now() + INDIVIDUAL_ACCESS_DAYS * 24 * 60 * 60 * 1000).toISOString();

  await supabaseService.from('subscriptions').insert({
    company_id: company.id,
    plan: 'individual',
    status: 'active',
    seats_limit: 1,
    current_period_end: expiresAt,
  });

  const tempPassword = generateTempPassword();
  const { error: createUserError } = await supabaseService.auth.admin.createUser({
    email: normalizedEmail,
    password: tempPassword,
    email_confirm: true,
    user_metadata: {
      full_name: name || normalizedEmail.split('@')[0],
      company_id: company.id,
      avatar_url: '🙂',
      trial_expires_at: expiresAt,
    },
  });
  if (createUserError && !createUserError.message?.includes('already been registered')) {
    throw createUserError;
  }

  // E-mail já tinha conta (ex.: veio do "Testar Grátis") — migra pra essa
  // empresa dedicada que acabamos de criar e gera uma senha nova, em vez de
  // só devolver "já existia" sem liberar nada de fato (era exatamente esse
  // silêncio que deixava clientes pagantes sem e-mail de acesso).
  if (createUserError) {
    const { data: existingUser } = await supabaseService.from('users').select('id').eq('email', normalizedEmail).maybeSingle();
    if (!existingUser) {
      throw new Error('E-mail já cadastrado no Auth, mas sem perfil correspondente em public.users — não deu pra liberar automaticamente.');
    }
    await supabaseService
      .from('users')
      .update({ company_id: company.id, trial_expires_at: expiresAt })
      .eq('id', existingUser.id);
    await supabaseService.auth.admin.updateUserById(existingUser.id, { password: tempPassword });
  }

  await sendEmail({
    to: normalizedEmail,
    subject: 'Sua conta TaxLingo está pronta! 🎉',
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin:0 auto;">
        <h2 style="color:#059669;">Bem-vindo(a) ao TaxLingo!</h2>
        <p>Sua conta individual foi liberada manualmente pelo nosso time. Seus dados de acesso:</p>
        <table style="width:100%; border-collapse: collapse; margin: 16px 0;">
          <tr><td style="padding:8px; background:#f0fdf4;"><strong>E-mail:</strong></td><td style="padding:8px; background:#f0fdf4;">${normalizedEmail}</td></tr>
          <tr><td style="padding:8px; background:#f0fdf4;"><strong>Senha temporária:</strong></td><td style="padding:8px; background:#f0fdf4;"><code>${tempPassword}</code></td></tr>
        </table>
        <p><a href="https://taxlingo.com.br" style="background:#10b981; color:white; padding:10px 20px; border-radius:12px; text-decoration:none; font-weight:bold;">Entrar no TaxLingo</a></p>
      </div>
    `,
  });

  return { companyCode, tempPassword, alreadyExisted: false };
}

async function createCorporate(supabaseService, { companyName, cnpj, maxUsers, expiresInDays, pendingSignupId }) {
  const name = String(companyName ?? '').trim();
  if (!name) throw new Error('Informe o nome da empresa.');

  const companyCode = await generateCompanyCode(supabaseService, name);
  const expiresAt = expiresInDays ? new Date(Date.now() + Number(expiresInDays) * 24 * 60 * 60 * 1000).toISOString() : null;
  const seatsLimit = maxUsers != null && maxUsers !== '' ? Math.trunc(Number(maxUsers)) : null;

  const { data: company, error: companyError } = await supabaseService
    .from('companies')
    .insert({ name, company_code: companyCode, max_users: seatsLimit, expires_at: expiresAt })
    .select('id, name, company_code')
    .single();
  if (companyError) throw companyError;

  await supabaseService.from('subscriptions').insert({
    company_id: company.id,
    plan: seatsLimit && seatsLimit > 10 ? 'pro' : 'starter',
    status: 'active',
    seats_limit: seatsLimit ?? 999,
    current_period_end: expiresAt,
  });

  let leadEmail = null;
  if (pendingSignupId) {
    const { data: lead } = await supabaseService
      .from('pending_signups')
      .select('admin_email')
      .eq('id', pendingSignupId)
      .maybeSingle();
    leadEmail = lead?.admin_email ?? null;
    await supabaseService
      .from('pending_signups')
      .update({ status: 'completed', company_id: company.id })
      .eq('id', pendingSignupId);
  }

  if (leadEmail) {
    await sendEmail({
      to: leadEmail,
      subject: `Plano Corporativo ativado — ${company.name}`,
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin:0 auto;">
          <h2 style="color:#059669;">Plano Corporativo ativado! 🎉</h2>
          <p>O plano de <strong>${company.name}</strong> está ativo. Compartilhe este código com os colaboradores pra eles se cadastrarem no TaxLingo:</p>
          <p style="font-size:24px; font-weight:bold; background:#f0fdf4; padding:12px 20px; border-radius:12px; text-align:center;">${company.company_code}</p>
        </div>
      `,
    });
  }

  return { companyId: company.id, companyCode: company.company_code, notified: Boolean(leadEmail) };
}

// Cadastro normal (REGISTER/signUp) sempre cria role='employee' — não existe
// hoje nenhum jeito de virar admin de empresa sozinho. Isso promove/rebaixa
// quem já se cadastrou com o código da empresa (precisa ter se cadastrado
// antes; não cria conta nova).
async function setUserRole(supabaseService, { email, role }) {
  if (!['employee', 'admin'].includes(role)) {
    throw new Error('Papel inválido — use "employee" ou "admin".');
  }
  const normalizedEmail = String(email ?? '').trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    throw new Error('Informe um e-mail válido.');
  }

  const { data: user, error: userError } = await supabaseService
    .from('users')
    .select('id, role, company_id, companies(name)')
    .eq('email', normalizedEmail)
    .maybeSingle();
  if (userError) throw userError;
  if (!user) {
    throw new Error('Não achei nenhuma conta com esse e-mail. A pessoa precisa se cadastrar primeiro com o código da empresa.');
  }
  if (!user.company_id) {
    throw new Error('Essa conta não está vinculada a nenhuma empresa.');
  }
  if (user.role === 'master') {
    throw new Error('Essa conta é master — não mexe no papel dela por aqui.');
  }

  const { error: updateError } = await supabaseService.from('users').update({ role }).eq('id', user.id);
  if (updateError) throw updateError;

  return { email: normalizedEmail, role, companyName: user.companies?.name ?? null };
}

// Aba "Gerenciar Usuários" do Painel de Contingência: lista todo mundo, de
// todas as empresas (o master enxerga o TaxLingo inteiro, diferente do
// Painel do Gestor comum, que só vê a própria empresa). Limite de 500 é só
// uma trava de bom senso — não existe paginação nessa tela ainda.
async function listUsers(supabaseService) {
  const { data, error } = await supabaseService
    .from('users')
    .select('id, full_name, email, job_title, role, company_id, companies(name, company_code)')
    .order('full_name', { ascending: true })
    .limit(500);
  if (error) throw error;
  return data;
}

// Cria um colaborador manualmente (sem o convidado precisar se cadastrar
// sozinho com o código da empresa) — mesmo mecanismo de account criada já
// confirmada (email_confirm: true) do resto do painel. Sempre nasce
// role='employee'; o master promove depois pelo SetRoleForm se precisar.
async function createUser(supabaseService, { fullName, email, password, jobTitle, companyId }) {
  const normalizedFullName = String(fullName ?? '').trim();
  const normalizedEmail = String(email ?? '').trim().toLowerCase();
  const normalizedPassword = String(password ?? '');
  const normalizedJobTitle = String(jobTitle ?? '').trim() || null;

  if (!normalizedFullName) throw new Error('Informe o nome completo.');
  if (!normalizedEmail || !normalizedEmail.includes('@')) throw new Error('Informe um e-mail válido.');
  if (!normalizedPassword || normalizedPassword.length < 4) {
    throw new Error('A senha inicial precisa ter pelo menos 4 caracteres.');
  }
  if (!companyId) throw new Error('Selecione a empresa.');

  const { data: company, error: companyError } = await supabaseService
    .from('companies')
    .select('id, name')
    .eq('id', companyId)
    .maybeSingle();
  if (companyError) throw companyError;
  if (!company) throw new Error('Empresa não encontrada.');

  const { data: created, error: createError } = await supabaseService.auth.admin.createUser({
    email: normalizedEmail,
    password: normalizedPassword,
    email_confirm: true,
    user_metadata: {
      full_name: normalizedFullName,
      job_title: normalizedJobTitle,
      company_id: company.id,
      avatar_url: '🙂',
    },
  });
  if (createError) {
    if (createError.message?.includes('already been registered')) {
      throw new Error('Já existe uma conta com esse e-mail.');
    }
    // Erro do trigger handle_new_auth_user() (empresa vencida/lotada) chega
    // aqui embrulhado, já com a mensagem amigável definida lá no banco.
    throw createError;
  }

  return { userId: created.user?.id, email: normalizedEmail, companyName: company.name };
}

// Reatribui um usuário já existente pra outra empresa — não passa pelo
// trigger handle_new_auth_user() (esse só roda em INSERT em auth.users),
// então repete aqui a mesma checagem de vencimento/capacidade que o
// cadastro normal teria, pra não criar uma situação que o resto do app
// não esperaria (colaborador void numa empresa vencida ou acima do limite).
async function updateUserCompany(supabaseService, { userId, companyId }) {
  if (!userId) throw new Error('Usuário não informado.');
  if (!companyId) throw new Error('Selecione a empresa de destino.');

  const { data: user, error: userError } = await supabaseService
    .from('users')
    .select('id, role')
    .eq('id', userId)
    .maybeSingle();
  if (userError) throw userError;
  if (!user) throw new Error('Usuário não encontrado.');
  if (user.role === 'master') throw new Error('Essa conta é master — não muda de empresa.');

  const { data: company, error: companyError } = await supabaseService
    .from('companies')
    .select('id, name, max_users, expires_at')
    .eq('id', companyId)
    .maybeSingle();
  if (companyError) throw companyError;
  if (!company) throw new Error('Empresa não encontrada.');
  if (company.expires_at && new Date(company.expires_at) < new Date()) {
    throw new Error('O plano dessa empresa está vencido. Renove antes de mover colaboradores pra lá.');
  }
  if (company.max_users != null) {
    const { count, error: countError } = await supabaseService
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', company.id);
    if (countError) throw countError;
    if ((count ?? 0) >= company.max_users) {
      throw new Error('Limite de vagas dessa empresa já atingido.');
    }
  }

  const { error: updateError } = await supabaseService.from('users').update({ company_id: company.id }).eq('id', user.id);
  if (updateError) throw updateError;

  return { userId: user.id, companyId: company.id, companyName: company.name };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Método não permitido.' }, 405);

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const supabaseAnon = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY'), {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const caller = await verifyMaster(req, supabaseAnon);
  if (!caller) {
    return jsonResponse({ error: 'Acesso restrito à conta master.' }, 403);
  }

  let payload;
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Corpo da requisição inválido.' }, 400);
  }

  const supabaseService = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    switch (payload?.action) {
      case 'list_leads':
        return jsonResponse({ leads: await listLeads(supabaseService) });
      case 'create_individual':
        return jsonResponse(await createIndividual(supabaseService, payload));
      case 'create_corporate':
        return jsonResponse(await createCorporate(supabaseService, payload));
      case 'set_role':
        return jsonResponse(await setUserRole(supabaseService, payload));
      case 'list_users':
        return jsonResponse({ users: await listUsers(supabaseService) });
      case 'create_user':
        return jsonResponse(await createUser(supabaseService, payload));
      case 'update_user_company':
        return jsonResponse(await updateUserCompany(supabaseService, payload));
      default:
        return jsonResponse({ error: 'Ação inválida.' }, 400);
    }
  } catch (err) {
    console.error('admin-provision failed:', err);
    return jsonResponse({ error: err.message || 'Falha na operação.' }, 500);
  }
});
