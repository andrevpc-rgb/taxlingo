// src/components/AuthModal.jsx
import React, { useState } from 'react';
import { LogIn, AlertCircle, Gift, Mail, Check, CreditCard, Info, KeyRound } from 'lucide-react';
import { useGame } from '../context/GameContext.jsx';

// Link de pagamento fixo do Asaas para o Plano Individual — configurado
// direto no painel do Asaas (não é um checkout gerado dinamicamente pela
// nossa Edge Function). O próprio checkout hospedado pelo Asaas já coleta
// nome/e-mail/CPF do comprador, então não precisa de formulário nenhum
// aqui — só levar a pessoa pra lá. A confirmação do pagamento
// (asaas-webhook, evento PAYMENT_RECEIVED) cria a conta sozinha e manda
// e-mail/senha de acesso por e-mail.
const ASAAS_INDIVIDUAL_PAYMENT_LINK = 'https://www.asaas.com/c/4vramk3few3gyne9';

// Lead capture: "Testar Grátis por 24 Horas" — pede só o e-mail, cria uma
// conta temporária no backend (Edge Function) e manda as credenciais por
// e-mail. Some sozinho depois de enviado; não trava a tela de login.
function FreeTrialSection() {
  const { startFreeTrial, authLoading } = useGame();
  const [expanded, setExpanded] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError(null);
    const result = await startFreeTrial({ email, fullName, phone, companyName });
    if (result.ok) {
      setSent(true);
    } else {
      setError(result.error);
    }
  };

  if (sent) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-700">
        <Check className="h-4 w-4 shrink-0" />
        Enviamos suas credenciais de teste para {email}. Confira sua caixa de entrada (e o spam).
      </div>
    );
  }

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-amber-300 bg-amber-50 px-4 py-3 text-xs font-extrabold uppercase tracking-wide text-amber-600 transition-colors hover:border-amber-400"
      >
        <Gift className="h-4 w-4" />
        Testar Grátis por 24 Horas
      </button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2 rounded-2xl border-2 border-amber-200 bg-amber-50 p-3">
      <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-amber-600">
        <Gift className="h-4 w-4" />
        Teste Grátis por 24 Horas
      </p>
      <p className="text-[11px] text-amber-600">
        Sem cadastro de empresa. Mandamos uma senha temporária pro seu e-mail, válida por 24h.
      </p>
      <input
        type="text"
        required
        value={fullName}
        onChange={(e) => setFullName(e.target.value)}
        placeholder="Nome completo"
        className="w-full rounded-xl border-2 border-amber-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-amber-400"
      />
      <div className="relative">
        <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-amber-400" />
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="voce@empresa.com"
          className="w-full rounded-xl border-2 border-amber-200 bg-white py-2 pl-9 pr-3 text-xs font-bold text-slate-700 outline-none focus:border-amber-400"
        />
      </div>
      <input
        type="tel"
        required
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder="WhatsApp com DDD"
        className="w-full rounded-xl border-2 border-amber-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-amber-400"
      />
      <input
        type="text"
        value={companyName}
        onChange={(e) => setCompanyName(e.target.value)}
        placeholder="Escritório/empresa (opcional)"
        className="w-full rounded-xl border-2 border-amber-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-amber-400"
      />
      {error && (
        <p className="flex items-center gap-1.5 text-[11px] font-bold text-rose-600">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={authLoading}
        className="w-full rounded-xl bg-amber-500 px-3 py-2 text-xs font-extrabold uppercase tracking-wide text-white disabled:opacity-60"
      >
        {authLoading ? 'Enviando...' : 'Enviar acesso de teste'}
      </button>
    </form>
  );
}

// "Esqueci minha senha": pede só o e-mail e chama
// supabase.auth.resetPasswordForEmail() (via GameContext.resetPasswordForEmail).
// O link do e-mail loga numa sessão de recuperação que cai direto na tela
// de definir senha nova (ver ResetPasswordForm.jsx / App.jsx).
function ForgotPasswordSection({ onClose }) {
  const { resetPasswordForEmail } = useGame();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    const result = await resetPasswordForEmail(email);
    setLoading(false);
    if (result.ok) {
      setSent(true);
    } else {
      setError(result.error);
    }
  };

  if (sent) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-700">
        <Check className="h-4 w-4 shrink-0" />
        Mandamos um link de redefinição para {email}. Confira sua caixa de entrada (e o spam).
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2 rounded-2xl border-2 border-slate-200 bg-slate-50 p-3">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-slate-600">
          <KeyRound className="h-4 w-4" />
          Redefinir senha
        </p>
        <button type="button" onClick={onClose} className="text-[11px] font-bold text-slate-400 hover:text-slate-600">
          Cancelar
        </button>
      </div>
      <div className="relative">
        <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="voce@empresa.com"
          className="w-full rounded-xl border-2 border-slate-200 bg-white py-2 pl-9 pr-3 text-xs font-bold text-slate-700 outline-none focus:border-emerald-400"
        />
      </div>
      {error && (
        <p className="flex items-center gap-1.5 text-[11px] font-bold text-rose-600">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={loading}
        className="w-full rounded-xl bg-slate-700 px-3 py-2 text-xs font-extrabold uppercase tracking-wide text-white disabled:opacity-60"
      >
        {loading ? 'Enviando...' : 'Enviar link de redefinição'}
      </button>
    </form>
  );
}

// Plano Individual: pra quem não tem (nem precisa de) uma empresa. Vai
// direto pro link de pagamento do Asaas — sem formulário nosso, sem
// cadastro prévio. A conta só passa a existir quando o pagamento é
// confirmado (ver asaas-webhook).
function IndividualPlanSection() {
  return (
    <div className="rounded-2xl border-2 border-dashed border-sky-300 bg-sky-50 p-3">
      <a
        href={ASAAS_INDIVIDUAL_PAYMENT_LINK}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-3 py-2.5 text-xs font-extrabold uppercase tracking-wide text-white transition-transform active:translate-y-0.5"
      >
        <CreditCard className="h-4 w-4" />
        Assinar Plano Individual
      </a>
    </div>
  );
}

function LoginForm() {
  const { login, authError } = useGame();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showForgotPassword, setShowForgotPassword] = useState(false);

  const handleSubmit = (event) => {
    event.preventDefault();
    login(email, password);
  };

  return (
    <div className="space-y-5">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="login-email" className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-400">
            E-mail
          </label>
          <input
            id="login-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="voce@empresa.com"
            className="w-full rounded-2xl border-2 border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-700 outline-none focus:border-emerald-400"
          />
        </div>
        <div>
          <label htmlFor="login-password" className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-400">
            Senha
          </label>
          <input
            id="login-password"
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            autoComplete="current-password"
            className="w-full rounded-2xl border-2 border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-700 outline-none focus:border-emerald-400"
          />
        </div>

        {!showForgotPassword && (
          <button
            type="button"
            onClick={() => setShowForgotPassword(true)}
            className="text-xs font-bold text-slate-400 hover:text-slate-600"
          >
            Esqueci minha senha
          </button>
        )}

        {authError && (
          <p className="flex items-center gap-1.5 text-xs font-bold text-rose-600">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {authError}
          </p>
        )}

        <button
          type="submit"
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-4 py-3 text-sm font-extrabold uppercase tracking-wide text-white shadow-[0_4px_0_0_#047857] active:translate-y-0.5 active:shadow-none"
        >
          <LogIn className="h-4 w-4" />
          Entrar
        </button>
      </form>

      {showForgotPassword && <ForgotPasswordSection onClose={() => setShowForgotPassword(false)} />}

      <p className="flex items-start gap-1.5 text-[11px] text-slate-400">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Comprou o Plano Individual? Sua conta já foi criada — só entrar com o e-mail e a senha que mandamos por
        e-mail depois do pagamento. Não precisa de código de empresa.
      </p>

      <FreeTrialSection />
      <IndividualPlanSection />
    </div>
  );
}

export default function AuthModal() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-sm rounded-3xl border-2 border-slate-200 bg-white p-6 shadow-xl">
        <div className="mb-5 flex flex-col items-center text-center">
          <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500 text-lg font-black text-white">
            T
          </div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-extrabold text-slate-800">TaxLingo</h1>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-600">
              by OneAct
            </span>
          </div>
          <p className="text-xs font-medium text-slate-400">Treinamento gamificado de Reforma Tributária</p>
        </div>

        <LoginForm />

        <p className="mt-6 text-center text-xs text-slate-400">
          TaxLingo é um produto{' '}
          <a
            href="https://1act.com.br"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-slate-400 underline decoration-slate-300 underline-offset-2 hover:text-slate-600"
          >
            OneAct Contabilidade Digital
          </a>{' '}
          • 1act.com.br
        </p>
      </div>
    </div>
  );
}
