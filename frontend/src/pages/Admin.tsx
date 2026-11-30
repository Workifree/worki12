import { useEffect, useState, useCallback, useMemo } from 'react';
import type { FormEvent } from 'react';
import { supabase } from '../lib/supabase';
import { useNavigate } from 'react-router-dom';
import {
    Activity,
    ArrowLeft,
    Bell,
    Briefcase,
    Building2,
    CalendarCheck,
    CheckCircle2,
    Cpu,
    DollarSign,
    FileSpreadsheet,
    Gift,
    LayoutDashboard,
    Loader2,
    Lock,
    LogIn,
    Megaphone,
    QrCode,
    RefreshCw,
    Search,
    ShieldCheck,
    Sparkles,
    UserCheck,
    Users,
} from 'lucide-react';
import { invokeFunction } from '../services/api';
import { logError } from '../lib/logger';
import BonusAdminPanel from '../components/admin/bonus/BonusAdminPanel';
import { BarTimelineChart, DonutChart, ProgressRow } from '../components/admin/AdminCharts';
import { ErrorState } from '../components/ui';
import { formatBRL } from '../lib/currency';

const ADMIN_EMAILS = import.meta.env.VITE_ADMIN_EMAILS
    ? (import.meta.env.VITE_ADMIN_EMAILS as string).split(',').map((e: string) => e.trim())
    : [];

const CELL =
    'flex min-w-0 items-start justify-between gap-3 break-all text-right before:shrink-0 before:text-left before:text-xs before:font-bold before:text-slate-500 before:content-[attr(data-label)] md:table-cell md:break-normal md:before:content-none';

const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 60_000;

interface AdminOverview {
    generatedAt: string;
    includeDemo?: boolean;
    hiddenDemoUsersCount?: number;
    users: {
        total: number;
        confirmedEmails: number;
        newToday: number;
        new7d: number;
        new30d: number;
        active24h: number;
        active7d: number;
        active30d: number;
        roles: {
            companies: number;
            encarregados: number;
            waitingEncarregados: number;
            workers: number;
            other: number;
        };
    };
    operations: {
        totalJobs: number;
        jobsToday: number;
        jobs7d: number;
        jobsByStatus: Record<string, number>;
        openSlotsTotal: number;
        totalSlotsAll: number;
        hiredApps: number;
        fillRatePct: number;
        rosterCalls: number;
        sosCalls: number;
        checkinsCount: number;
        presenceChecksTotal: number;
        qrChecksOk: number;
        sheetExportsCount: number;
    };
    financial: {
        openVolumeBRL: number;
        recordedTotalBRL: number;
        confirmedByWorkerBRL: number;
        pendingWorkerConfirmBRL: number;
        recordedCount: number;
        confirmedCount: number;
        voidedCount: number;
    };
    copilot: {
        requestsTotal: number;
        requestsToday: number;
        requests7d: number;
        requests30d: number;
        uniqueUsers: number;
        inputTokens: number;
        outputTokens: number;
        openrouter: {
            connected: boolean;
            label: string | null;
            usageTotalUsd: number;
            usageDailyUsd: number;
            usageWeeklyUsd: number;
            usageMonthlyUsd: number;
            limitUsd: number | null;
            limitRemainingUsd: number | null;
            creditsTotalUsd: number | null;
            creditsRemainingUsd: number | null;
            error: string | null;
        };
        topUsers: {
            user_id: string;
            email: string;
            name: string;
            requests: number;
            input_tokens: number;
            output_tokens: number;
            tokens: number;
        }[];
    };
    notices: {
        channels: { channel: string; enabled: boolean; daily_cap: number }[];
        deliveries: {
            email: { sent: number; skipped_cap: number; skipped_expired: number; failed: number; other: number };
            push: { sent: number; skipped_no_contact: number; skipped_cap: number; skipped_expired: number; failed: number; other: number };
        };
        pushDevicesTotal: number;
        pushUniqueUsers: number;
    };
    analytics: {
        events30d: number;
        uniqueUsers30d: number;
        topEvents: { event_type: string; count: number }[];
    };
    dailySeries: {
        day: string;
        label: string;
        signups: number;
        jobs: number;
        copilotRequests: number;
        copilotTokens: number;
    }[];
    topCompanies: {
        id: string;
        name: string;
        encarregados: number;
        openJobs: number;
        completedJobs: number;
        openVolume: number;
        paidVolume: number;
    }[];
    recentJobs: {
        id: string;
        title: string;
        company_name: string;
        status: string;
        budget: number;
        slots: number;
        start_date: string | null;
        created_at: string;
    }[];
}

interface AdminUser {
    id: string;
    email: string;
    role: 'admin' | 'company' | 'encarregado' | 'worker' | 'other';
    user_type: string;
    full_name: string;
    detail: string;
    completed_jobs_count: number;
    created_at: string;
    email_confirmed_at: string | null;
    last_sign_in_at: string | null;
}

type Tab = 'overview' | 'ai_notices' | 'users' | 'bonus';

function formatDate(d: string | null) {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    });
}

function formatUSD(v: number) {
    return `US$ ${v.toFixed(v < 1 && v > 0 ? 4 : 2)}`;
}

function formatCompact(n: number) {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
}

const JOB_STATUS_BADGE: Record<string, { label: string; cls: string }> = {
    open: { label: 'Aberto', cls: 'bg-blue-100 text-blue-800' },
    in_progress: { label: 'Em andamento', cls: 'bg-indigo-100 text-indigo-800' },
    completed: { label: 'Concluído', cls: 'bg-emerald-100 text-emerald-800' },
    cancelled: { label: 'Cancelado', cls: 'bg-rose-100 text-rose-800' },
};

const ROLE_BADGE: Record<AdminUser['role'], { label: string; cls: string }> = {
    admin: { label: 'SysAdmin', cls: 'bg-rose-600 text-white' },
    company: { label: 'Empresa', cls: 'bg-blue-600 text-white' },
    encarregado: { label: 'Encarregado', cls: 'bg-indigo-100 text-indigo-800' },
    worker: { label: 'Freela', cls: 'bg-emerald-100 text-emerald-800' },
    other: { label: 'Outro', cls: 'bg-slate-100 text-slate-700' },
};

export default function Admin() {
    const navigate = useNavigate();
    const [loading, setLoading] = useState(true);
    const [authorized, setAuthorized] = useState(false);
    const [needsLogin, setNeedsLogin] = useState(false);
    const [loginError, setLoginError] = useState('');
    const [loginLoading, setLoginLoading] = useState(false);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [tab, setTab] = useState<Tab>('overview');
    const [includeDemo, setIncludeDemo] = useState(false);
    const [overview, setOverview] = useState<AdminOverview | null>(null);
    const [users, setUsers] = useState<AdminUser[]>([]);
    const [failed, setFailed] = useState<Partial<Record<Tab, boolean>>>({});
    const [loadingTab, setLoadingTab] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [loginAttempts, setLoginAttempts] = useState(0);
    const [lockoutUntil, setLockoutUntil] = useState(0);
    const [cooldownSeconds, setCooldownSeconds] = useState(0);

    const loadOverview = useCallback(async (withDemo = includeDemo) => {
        try {
            const data = await invokeFunction<{ overview: AdminOverview }>('admin-data', { action: 'overview', includeDemo: withDemo });
            setOverview(data.overview);
            setFailed(f => ({ ...f, overview: false, ai_notices: false }));
        } catch (err) {
            logError('Failed to load admin overview', err);
            setFailed(f => ({ ...f, overview: true, ai_notices: true }));
        }
    }, [includeDemo]);

    const loadUsers = useCallback(async (withDemo = includeDemo) => {
        setLoadingTab(true);
        try {
            const data = await invokeFunction<{ users: AdminUser[] }>('admin-data', { action: 'users', includeDemo: withDemo });
            setUsers(data.users);
            setFailed(f => ({ ...f, users: false }));
        } catch (err) {
            logError('Failed to load users', err);
            setFailed(f => ({ ...f, users: true }));
        }
        setLoadingTab(false);
    }, [includeDemo]);

    const toggleDemo = async () => {
        const next = !includeDemo;
        setIncludeDemo(next);
        setRefreshing(true);
        await Promise.all([
            loadOverview(next),
            users.length > 0 || tab === 'users' ? loadUsers(next) : Promise.resolve(),
        ]);
        setRefreshing(false);
    };

    const handleRefresh = async () => {
        setRefreshing(true);
        if (tab === 'overview' || tab === 'ai_notices') await loadOverview();
        if (tab === 'users') await loadUsers();
        setRefreshing(false);
    };

    const checkAuth = useCallback(async () => {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
            setNeedsLogin(true);
            setLoading(false);
            return;
        }
        if (!ADMIN_EMAILS.includes(user.email || '')) {
            setLoginError('Acesso negado. Este e-mail não tem permissão de administrador.');
            setNeedsLogin(true);
            setLoading(false);
            return;
        }
        setAuthorized(true);
        await loadOverview();
        setLoading(false);
    }, [loadOverview]);

    useEffect(() => {
        if (lockoutUntil <= Date.now()) {
            setCooldownSeconds(0);
            return;
        }
        const interval = setInterval(() => {
            const remaining = Math.ceil((lockoutUntil - Date.now()) / 1000);
            if (remaining <= 0) {
                setCooldownSeconds(0);
                clearInterval(interval);
            } else {
                setCooldownSeconds(remaining);
            }
        }, 1000);
        return () => clearInterval(interval);
    }, [lockoutUntil]);

    const isRateLimited = cooldownSeconds > 0;

    const handleLogin = async (e: FormEvent) => {
        e.preventDefault();
        setLoginError('');
        if (isRateLimited) {
            setLoginError('Muitas tentativas. Aguarde antes de tentar novamente.');
            return;
        }
        setLoginLoading(true);
        if (ADMIN_EMAILS.length === 0) {
            setLoginError('Nenhum e-mail de administrador configurado.');
            setLoginLoading(false);
            return;
        }
        if (!ADMIN_EMAILS.includes(email)) {
            setLoginError('Este e-mail não tem permissão de administrador.');
            setLoginLoading(false);
            const newAttempts = loginAttempts + 1;
            setLoginAttempts(newAttempts);
            const delayMs = newAttempts >= MAX_LOGIN_ATTEMPTS
                ? LOCKOUT_DURATION_MS
                : Math.min(Math.pow(2, newAttempts - 1) * 1000, LOCKOUT_DURATION_MS);
            setLockoutUntil(Date.now() + delayMs);
            setCooldownSeconds(Math.ceil(delayMs / 1000));
            return;
        }

        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) {
            const newAttempts = loginAttempts + 1;
            setLoginAttempts(newAttempts);
            setLoginError(error.message);
            setLoginLoading(false);
            const delayMs = newAttempts >= MAX_LOGIN_ATTEMPTS
                ? LOCKOUT_DURATION_MS
                : Math.min(Math.pow(2, newAttempts - 1) * 1000, LOCKOUT_DURATION_MS);
            setLockoutUntil(Date.now() + delayMs);
            setCooldownSeconds(Math.ceil(delayMs / 1000));
            return;
        }

        setLoginAttempts(0);
        setNeedsLogin(false);
        setAuthorized(true);
        await loadOverview();
        setLoginLoading(false);
    };

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        checkAuth();
    }, [checkAuth]);

    useEffect(() => {
        if (!authorized) return;
        if (tab === 'users' && users.length === 0) {
            // eslint-disable-next-line react-hooks/set-state-in-effect
            loadUsers();
        }
    }, [tab, authorized, users.length, loadUsers]);

    if (loading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-slate-50" role="status">
                <span className="sr-only">Carregando</span>
                <Loader2 aria-hidden="true" className="animate-spin text-slate-900" size={32} />
            </div>
        );
    }

    if (needsLogin && !authorized) {
        return (
            <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
                <div className="w-full max-w-sm">
                    <div className="bg-white border-2 border-black rounded-2xl p-8 shadow-brutal">
                        <div className="flex items-center gap-3 mb-6">
                            <span className="w-10 h-10 rounded-xl border-2 border-black bg-[#0F172A] text-white flex items-center justify-center">
                                <ShieldCheck size={22} />
                            </span>
                            <div>
                                <h1 className="text-2xl font-black leading-none">Workyn Admin</h1>
                                <p className="text-xs text-slate-500 mt-1">Acesso restrito ao SysAdmin</p>
                            </div>
                        </div>
                        <form onSubmit={handleLogin} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold uppercase mb-1">Email</label>
                                <input
                                    type="email"
                                    autoComplete="username"
                                    value={email}
                                    onChange={e => setEmail(e.target.value)}
                                    className="w-full px-3 py-2 min-h-11 border-2 border-slate-300 rounded-xl text-sm focus:border-black focus:outline-none"
                                    placeholder="admin@workyn.app"
                                    required
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold uppercase mb-1">Senha</label>
                                <input
                                    type="password"
                                    autoComplete="current-password"
                                    value={password}
                                    onChange={e => setPassword(e.target.value)}
                                    className="w-full px-3 py-2 min-h-11 border-2 border-slate-300 rounded-xl text-sm focus:border-black focus:outline-none"
                                    placeholder="••••••••"
                                    required
                                />
                            </div>
                            {loginError && <p className="text-rose-600 text-xs font-bold">{loginError}</p>}
                            <button
                                type="submit"
                                disabled={loginLoading || isRateLimited}
                                className="w-full py-3 bg-[#0F172A] text-white font-bold uppercase rounded-xl border-2 border-black hover:bg-slate-800 disabled:opacity-50 flex items-center justify-center gap-2"
                            >
                                {loginLoading ? <Loader2 className="animate-spin" size={16} /> : isRateLimited ? <Lock size={16} /> : <LogIn size={16} />}
                                {isRateLimited ? `Aguarde ${cooldownSeconds}s` : 'Entrar'}
                            </button>
                        </form>
                    </div>
                </div>
            </div>
        );
    }

    const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
        { id: 'overview', label: 'Visão Geral', icon: <LayoutDashboard size={16} /> },
        { id: 'ai_notices', label: 'Copiloto IA & Avisos', icon: <Sparkles size={16} /> },
        { id: 'users', label: `Usuários (${overview?.users.total ?? users.length})`, icon: <Users size={16} /> },
        { id: 'bonus', label: 'Trilha de Bônus', icon: <Gift size={16} /> },
    ];

    return (
        <div className="min-h-screen bg-slate-50 p-3 sm:p-5 md:p-8 text-slate-950">
            <div className="max-w-7xl mx-auto">
                {/* Top Header */}
                <header className="flex flex-wrap items-center justify-between gap-4 mb-6">
                    <div className="flex items-center gap-3">
                        <button
                            type="button"
                            aria-label="Voltar ao início"
                            onClick={() => navigate('/')}
                            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border-2 border-black bg-white hover:bg-slate-100"
                        >
                            <ArrowLeft size={18} />
                        </button>
                        <div className="w-11 h-11 rounded-xl border-2 border-black bg-[#0F172A] text-white flex items-center justify-center">
                            <ShieldCheck size={22} />
                        </div>
                        <div>
                            <h1 className="text-xl sm:text-2xl font-black tracking-tight leading-none">
                                Workyn · Centro de Comando
                            </h1>
                            <p className="text-xs text-slate-500 mt-1">
                                Operação em tempo real · Atualizado em {overview ? formatDate(overview.generatedAt) : '—'}
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => void toggleDemo()}
                            disabled={refreshing}
                            className={`inline-flex min-h-11 items-center gap-2 px-3.5 text-xs font-bold border-2 border-black rounded-xl transition-colors disabled:opacity-50 ${
                                includeDemo
                                    ? 'bg-indigo-600 text-white'
                                    : 'bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                            }`}
                        >
                            {includeDemo
                                ? 'Mostrando Demo + Reais'
                                : `Somente reais${overview?.hiddenDemoUsersCount ? ` (${overview.hiddenDemoUsersCount} demo ocultas)` : ''}`}
                        </button>
                        <button
                            type="button"
                            onClick={handleRefresh}
                            disabled={refreshing}
                            className="inline-flex min-h-11 items-center gap-2 px-4 text-sm font-bold border-2 border-black bg-white rounded-xl hover:bg-slate-100 disabled:opacity-50 shadow-brutal-xs"
                        >
                            <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} />
                            Atualizar dados
                        </button>
                    </div>
                </header>

                {/* Navigation Tabs */}
                <div className="flex flex-wrap gap-2 mb-6">
                    {tabs.map(t => (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => setTab(t.id)}
                            className={`inline-flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl border-2 border-black text-sm font-bold transition-colors ${
                                tab === t.id
                                    ? 'bg-[#0F172A] text-white shadow-brutal-xs'
                                    : 'bg-white text-slate-800 hover:bg-slate-100'
                            }`}
                        >
                            {t.icon}
                            {t.label}
                        </button>
                    ))}
                </div>

                {/* Tab Content */}
                {tab === 'overview' && (
                    failed.overview ? (
                        <ErrorState
                            title="Não foi possível carregar o centro de comando"
                            message="Confira sua conexão e tente novamente."
                            onRetry={() => void loadOverview()}
                        />
                    ) : overview ? (
                        <OverviewTab overview={overview} />
                    ) : null
                )}

                {tab === 'ai_notices' && (
                    failed.ai_notices ? (
                        <ErrorState
                            title="Não foi possível carregar métricas de IA e avisos"
                            onRetry={() => void loadOverview()}
                        />
                    ) : overview ? (
                        <AiNoticesTab overview={overview} />
                    ) : null
                )}

                {tab === 'users' && (
                    loadingTab ? (
                        <div className="flex justify-center py-16"><Loader2 className="animate-spin" size={28} /></div>
                    ) : failed.users ? (
                        <ErrorState title="Não foi possível carregar os usuários" onRetry={() => void loadUsers()} />
                    ) : (
                        <UsersTab users={users} />
                    )
                )}

                {tab === 'bonus' && <BonusAdminPanel />}
            </div>
        </div>
    );
}

/* ============================================================================
 * TAB 1: VISÃO GERAL
 * ========================================================================== */
function OverviewTab({ overview }: { overview: AdminOverview }) {
    const { users, operations, financial, copilot, notices, dailySeries, topCompanies, recentJobs } = overview;

    const totalEmailsSent = notices.deliveries.email.sent;
    const totalPushSent = notices.deliveries.push.sent;

    return (
        <div className="space-y-6">
            {/* 6 Executive KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <KpiCard
                    icon={<Users size={20} />}
                    accent="bg-emerald-600 text-white"
                    label="Contas totais"
                    value={String(users.total)}
                    sub={`+${users.newToday} hoje · +${users.new7d} em 7d · +${users.new30d} em 30d`}
                />
                <KpiCard
                    icon={<Activity size={20} />}
                    accent="bg-blue-600 text-white"
                    label="Sessões ativas (login)"
                    value={`${users.active7d} (7d)`}
                    sub={`${users.active24h} nas últimas 24h · ${users.active30d} em 30d`}
                />
                <KpiCard
                    icon={<Briefcase size={20} />}
                    accent="bg-[#0F172A] text-white"
                    label="Em turnos abertos agora"
                    value={formatBRL(financial.openVolumeBRL)}
                    sub={`${operations.jobsByStatus.open ?? 0} turnos · ${operations.openSlotsTotal} vagas abertas`}
                />
                <KpiCard
                    icon={<DollarSign size={20} />}
                    accent="bg-teal-600 text-white"
                    label="Diárias registradas (pagas)"
                    value={formatBRL(financial.recordedTotalBRL)}
                    sub={`${financial.confirmedCount}/${financial.recordedCount} confirmadas pelo freela (${formatBRL(financial.confirmedByWorkerBRL)})`}
                />
                <KpiCard
                    icon={<Sparkles size={20} />}
                    accent="bg-violet-600 text-white"
                    label="Copiloto IA (OpenRouter real)"
                    value={copilot.openrouter.connected ? formatUSD(copilot.openrouter.usageTotalUsd) : '—'}
                    sub={copilot.openrouter.connected
                        ? `Hoje: ${formatUSD(copilot.openrouter.usageDailyUsd)} · Mês: ${formatUSD(copilot.openrouter.usageMonthlyUsd)} · ${copilot.requestsTotal} reqs`
                        : (copilot.openrouter.error || 'OpenRouter indisponível')}
                />
                <KpiCard
                    icon={<Bell size={20} />}
                    accent="bg-indigo-600 text-white"
                    label="Avisos fora do app"
                    value={`${totalEmailsSent} e-mails`}
                    sub={`${totalPushSent} pushes · ${notices.pushDevicesTotal} celulares inscritos`}
                />
            </div>

            {/* 14-day Growth Chart */}
            <BarTimelineChart
                title="Crescimento diário (últimos 14 dias)"
                subtitle="Novas contas criadas × turnos abertos por dia (horário de Brasília)"
                data={dailySeries.map(d => ({ label: d.label, primary: d.signups, secondary: d.jobs }))}
                primaryLabel="Novos usuários"
                primaryColor="#00A651"
                secondaryLabel="Turnos criados"
                secondaryColor="#2563EB"
            />

            {/* 3 Donut / Pie Charts */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                <DonutChart
                    title="Contas por papel"
                    subtitle={users.roles.waitingEncarregados > 0 ? `${users.roles.waitingEncarregados} encarregado(s) aguardando aprovação` : 'Distribuição real da base'}
                    centerLabel="contas"
                    slices={[
                        { label: 'Freelas', value: users.roles.workers, color: '#00A651' },
                        { label: 'Empresas (Gestor)', value: users.roles.companies, color: '#2563EB' },
                        { label: 'Encarregados', value: users.roles.encarregados, color: '#4F46E5' },
                        ...(users.roles.other > 0 ? [{ label: 'Outros', value: users.roles.other, color: '#94A3B8' }] : []),
                    ]}
                />
                <DonutChart
                    title="Status dos turnos"
                    subtitle={`Taxa média de preenchimento: ${operations.fillRatePct}%`}
                    centerLabel="turnos"
                    slices={[
                        { label: 'Abertos', value: operations.jobsByStatus.open ?? 0, color: '#2563EB' },
                        { label: 'Em andamento', value: operations.jobsByStatus.in_progress ?? 0, color: '#7C3AED' },
                        { label: 'Concluídos', value: operations.jobsByStatus.completed ?? 0, color: '#00A651' },
                        { label: 'Cancelados', value: operations.jobsByStatus.cancelled ?? 0, color: '#E11D48' },
                    ]}
                />
                <DonutChart
                    title="Entregas de avisos"
                    subtitle="E-mail (Resend) + Push mobile"
                    centerLabel="tentativas"
                    slices={[
                        { label: 'E-mails enviados', value: notices.deliveries.email.sent, color: '#00A651' },
                        { label: 'Pushes enviados', value: notices.deliveries.push.sent, color: '#2563EB' },
                        { label: 'Segurados (teto)', value: notices.deliveries.email.skipped_cap + notices.deliveries.push.skipped_cap, color: '#6366F1' },
                        { label: 'Expirados', value: notices.deliveries.email.skipped_expired + notices.deliveries.push.skipped_expired, color: '#94A3B8' },
                        { label: 'Falhas', value: notices.deliveries.email.failed + notices.deliveries.push.failed, color: '#E11D48' },
                    ]}
                />
            </div>

            {/* Operational Pulse Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <MiniMetric icon={<Megaphone size={17} />} label="Chamados (Elenco / SOS)" value={`${operations.rosterCalls} / ${operations.sosCalls}`} />
                <MiniMetric icon={<QrCode size={17} />} label="Check-ins / QR OK" value={`${operations.checkinsCount} / ${operations.qrChecksOk}`} />
                <MiniMetric icon={<CalendarCheck size={17} />} label="Turnos (Hoje / 7d)" value={`${operations.jobsToday} / ${operations.jobs7d}`} />
                <MiniMetric icon={<FileSpreadsheet size={17} />} label="Planilhas financeiras" value={String(operations.sheetExportsCount)} />
            </div>

            {/* Top Companies + Recent Jobs */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-6 rounded-2xl border-2 border-black bg-white p-5 shadow-brutal">
                    <div className="flex items-center justify-between mb-4">
                        <h3 className="text-base font-black flex items-center gap-2">
                            <Building2 size={18} className="text-blue-600" />
                            Empresas ativas ({topCompanies.length})
                        </h3>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                            <thead>
                                <tr className="border-b-2 border-black text-left text-slate-600">
                                    <th className="py-2 font-bold">Empresa</th>
                                    <th className="py-2 font-bold text-center">Enc.</th>
                                    <th className="py-2 font-bold text-center">Abertos</th>
                                    <th className="py-2 font-bold text-right">Em aberto</th>
                                    <th className="py-2 font-bold text-right">Pago reg.</th>
                                </tr>
                            </thead>
                            <tbody>
                                {topCompanies.length === 0 && (
                                    <tr><td colSpan={5} className="py-6 text-center text-slate-500">Nenhuma empresa cadastrada</td></tr>
                                )}
                                {topCompanies.map(c => (
                                    <tr key={c.id} className="border-b border-slate-100 hover:bg-slate-50">
                                        <td className="py-2.5 font-bold text-slate-950 max-w-[160px] truncate">{c.name}</td>
                                        <td className="py-2.5 text-center font-semibold text-indigo-700">{c.encarregados}</td>
                                        <td className="py-2.5 text-center font-bold text-blue-700">{c.openJobs}</td>
                                        <td className="py-2.5 text-right font-bold whitespace-nowrap">{formatBRL(c.openVolume)}</td>
                                        <td className="py-2.5 text-right font-bold text-emerald-700 whitespace-nowrap">{formatBRL(c.paidVolume)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>

                <div className="lg:col-span-6 rounded-2xl border-2 border-black bg-white p-5 shadow-brutal">
                    <h3 className="text-base font-black mb-4 flex items-center gap-2">
                        <Briefcase size={18} className="text-emerald-600" />
                        Últimos turnos criados
                    </h3>
                    <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                            <thead>
                                <tr className="border-b-2 border-black text-left text-slate-600">
                                    <th className="py-2 font-bold">Turno</th>
                                    <th className="py-2 font-bold">Empresa</th>
                                    <th className="py-2 font-bold text-right">Total</th>
                                    <th className="py-2 font-bold text-right">Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {recentJobs.length === 0 && (
                                    <tr><td colSpan={4} className="py-6 text-center text-slate-500">Nenhum turno criado ainda</td></tr>
                                )}
                                {recentJobs.slice(0, 10).map(j => {
                                    const st = JOB_STATUS_BADGE[j.status] ?? { label: j.status, cls: 'bg-slate-100 text-slate-700' };
                                    return (
                                        <tr key={j.id} className="border-b border-slate-100 hover:bg-slate-50">
                                            <td className="py-2.5">
                                                <p className="font-bold text-slate-950 truncate max-w-[150px]">{j.title}</p>
                                                <p className="text-[11px] text-slate-500">{formatDate(j.created_at)} · {j.slots}v</p>
                                            </td>
                                            <td className="py-2.5 text-slate-700 truncate max-w-[120px]">{j.company_name}</td>
                                            <td className="py-2.5 text-right font-bold whitespace-nowrap">{formatBRL(j.budget * j.slots)}</td>
                                            <td className="py-2.5 text-right">
                                                <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${st.cls}`}>
                                                    {st.label}
                                                </span>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        </div>
    );
}

/* ============================================================================
 * TAB 2: COPILOTO IA & AVISOS
 * ========================================================================== */
function AiNoticesTab({ overview }: { overview: AdminOverview }) {
    const { copilot, notices, analytics, dailySeries } = overview;
    const totalTokens = copilot.inputTokens + copilot.outputTokens;
    const maxEventCount = Math.max(1, ...(analytics.topEvents.map(e => e.count)));

    return (
        <div className="space-y-6">
            {/* Copilot KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <KpiCard
                    icon={<Sparkles size={20} />}
                    accent="bg-violet-600 text-white"
                    label="Requisições IA"
                    value={String(copilot.requestsTotal)}
                    sub={`${copilot.requestsToday} hoje · ${copilot.requests7d} em 7d · ${copilot.requests30d} em 30d`}
                />
                <KpiCard
                    icon={<Cpu size={20} />}
                    accent="bg-indigo-600 text-white"
                    label="Tokens consumidos"
                    value={formatCompact(totalTokens)}
                    sub={`${formatCompact(copilot.inputTokens)} entrada · ${formatCompact(copilot.outputTokens)} saída`}
                />
                <KpiCard
                    icon={<DollarSign size={20} />}
                    accent="bg-[#0F172A] text-white"
                    label="Custo real OpenRouter"
                    value={copilot.openrouter.connected ? formatUSD(copilot.openrouter.usageTotalUsd) : '—'}
                    sub={copilot.openrouter.connected
                        ? `Hoje ${formatUSD(copilot.openrouter.usageDailyUsd)} · Semana ${formatUSD(copilot.openrouter.usageWeeklyUsd)} · Mês ${formatUSD(copilot.openrouter.usageMonthlyUsd)}${copilot.openrouter.creditsRemainingUsd !== null ? ` · Saldo ${formatUSD(copilot.openrouter.creditsRemainingUsd)}` : ''}`
                        : (copilot.openrouter.error || 'Falha ao consultar OpenRouter')}
                />
                <KpiCard
                    icon={<UserCheck size={20} />}
                    accent="bg-emerald-600 text-white"
                    label="Usuários do Copiloto"
                    value={String(copilot.uniqueUsers)}
                    sub={`${analytics.uniqueUsers30d} usuários com eventos nos últimos 30d`}
                />
            </div>

            {/* 14-day Copilot Usage Chart */}
            <BarTimelineChart
                title="Uso diário do Copiloto com IA (14 dias)"
                subtitle="Quantidade de chamadas ao assistente por dia"
                data={dailySeries.map(d => ({ label: d.label, primary: d.copilotRequests }))}
                primaryLabel="Requisições IA"
                primaryColor="#7C3AED"
            />

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Top Copilot Users */}
                <div className="lg:col-span-6 rounded-2xl border-2 border-black bg-white p-5 shadow-brutal">
                    <h3 className="text-base font-black mb-4 flex items-center gap-2">
                        <Sparkles size={18} className="text-violet-600" />
                        Quem mais usa o Copiloto IA
                    </h3>
                    {copilot.topUsers.length === 0 ? (
                        <p className="text-sm text-slate-500 py-6 text-center">Nenhum uso registrado no período.</p>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-xs">
                                <thead>
                                    <tr className="border-b-2 border-black text-left text-slate-600">
                                        <th className="py-2 font-bold">Usuário</th>
                                        <th className="py-2 font-bold text-right">Reqs</th>
                                        <th className="py-2 font-bold text-right">Entrada</th>
                                        <th className="py-2 font-bold text-right">Saída</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {copilot.topUsers.map(u => (
                                        <tr key={u.user_id} className="border-b border-slate-100">
                                            <td className="py-2.5">
                                                <p className="font-bold text-slate-950 truncate max-w-[180px]">{u.name}</p>
                                                <p className="text-[11px] font-mono text-slate-500 truncate max-w-[180px]">{u.email}</p>
                                            </td>
                                            <td className="py-2.5 text-right font-black text-violet-700">{u.requests}</td>
                                            <td className="py-2.5 text-right font-semibold text-slate-700">{formatCompact(u.input_tokens)}</td>
                                            <td className="py-2.5 text-right font-bold text-slate-900">{formatCompact(u.output_tokens)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>

                {/* Channels & Push Health */}
                <div className="lg:col-span-6 rounded-2xl border-2 border-black bg-white p-5 shadow-brutal space-y-5">
                    <div>
                        <h3 className="text-base font-black mb-3 flex items-center gap-2">
                            <Bell size={18} className="text-blue-600" />
                            Canais de aviso fora do app
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            {notices.channels.map(ch => (
                                <div key={ch.channel} className="rounded-xl border-2 border-black p-3 bg-slate-50">
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                        <span className="text-xs font-black uppercase">{ch.channel}</span>
                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                            ch.enabled ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600'
                                        }`}>
                                            {ch.enabled ? 'Ativo' : 'Off'}
                                        </span>
                                    </div>
                                    <p className="text-[11px] text-slate-600">Teto: <strong>{ch.daily_cap}/dia</strong></p>
                                </div>
                            ))}
                        </div>
                    </div>

                    <div className="pt-2 border-t border-slate-200 space-y-2.5">
                        <p className="text-xs font-black uppercase text-slate-500">Top eventos no app (últimos 30 dias · {analytics.events30d} total)</p>
                        {analytics.topEvents.length === 0 ? (
                            <p className="text-xs text-slate-500">Sem eventos registrados nos últimos 30 dias.</p>
                        ) : (
                            <div className="space-y-2.5">
                                {analytics.topEvents.slice(0, 6).map(ev => (
                                    <ProgressRow
                                        key={ev.event_type}
                                        label={ev.event_type}
                                        value={ev.count}
                                        max={maxEventCount}
                                        colorClass="bg-blue-600"
                                    />
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

/* ============================================================================
 * TAB 3: USUÁRIOS & IMPERSONAÇÃO ("ENTRAR COMO")
 * ========================================================================== */
function UsersTab({ users }: { users: AdminUser[] }) {
    const [roleFilter, setRoleFilter] = useState<string>('all');
    const [query, setQuery] = useState('');
    const [onlyActive7d, setOnlyActive7d] = useState(false);
    const [impersonatingId, setImpersonatingId] = useState<string | null>(null);
    const [impersonateError, setImpersonateError] = useState<string | null>(null);

    const handleImpersonate = async (u: AdminUser) => {
        if (impersonatingId || u.role === 'admin') return;
        setImpersonatingId(u.id);
        setImpersonateError(null);
        try {
            const data = await invokeFunction<{ token_hash: string; email: string; type: 'magiclink' }>('admin-data', {
                action: 'impersonate_user',
                target_email: u.email,
                reason: 'Suporte SysAdmin',
            });
            sessionStorage.setItem('worki_impersonating_email', u.email);
            sessionStorage.setItem('worki_impersonating_name', u.full_name || u.email);
            const { error } = await supabase.auth.verifyOtp({
                token_hash: data.token_hash,
                type: 'magiclink',
            });
            if (error) throw error;
            window.location.href = u.role === 'worker' ? '/dashboard' : '/company/dashboard';
        } catch (err) {
            sessionStorage.removeItem('worki_impersonating_email');
            sessionStorage.removeItem('worki_impersonating_name');
            setImpersonateError(err instanceof Error ? err.message : 'Erro ao acessar conta');
            setImpersonatingId(null);
        }
    };

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        const cut7d = Date.now() - 7 * 86_400_000;
        return users.filter(u => {
            if (roleFilter !== 'all' && u.role !== roleFilter) return false;
            if (onlyActive7d) {
                const ts = Date.parse(u.last_sign_in_at ?? '');
                if (Number.isNaN(ts) || ts < cut7d) return false;
            }
            if (q) {
                const hay = `${u.email} ${u.full_name} ${u.detail}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [users, roleFilter, query, onlyActive7d]);

    return (
        <div className="rounded-2xl border-2 border-black bg-white p-4 sm:p-6 shadow-brutal">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <h2 className="text-lg font-black">Contas ({filtered.length} de {users.length})</h2>
                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="search"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder="Buscar nome, e-mail ou empresa..."
                            className="min-h-11 pl-9 pr-3 border-2 border-slate-300 rounded-xl text-sm focus:border-black focus:outline-none w-60 max-w-full"
                        />
                    </div>
                    <select
                        value={roleFilter}
                        onChange={e => setRoleFilter(e.target.value)}
                        aria-label="Filtrar por papel"
                        className="min-h-11 text-sm font-bold border-2 border-slate-300 rounded-xl px-3 focus:border-black focus:outline-none"
                    >
                        <option value="all">Todos os papéis</option>
                        <option value="company">Empresas (Gestor)</option>
                        <option value="encarregado">Encarregados</option>
                        <option value="worker">Freelas</option>
                        <option value="admin">SysAdmin</option>
                    </select>
                    <button
                        type="button"
                        onClick={() => setOnlyActive7d(v => !v)}
                        className={`min-h-11 px-3 rounded-xl border-2 text-xs font-bold transition-colors ${
                            onlyActive7d
                                ? 'border-black bg-emerald-600 text-white'
                                : 'border-slate-300 bg-white text-slate-700 hover:border-black'
                        }`}
                    >
                        Ativos 7d
                    </button>
                </div>
            </div>

            {impersonateError && (
                <div className="mb-4 rounded-xl border-2 border-rose-300 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
                    {impersonateError}
                </div>
            )}

            <div className="overflow-x-auto">
                <table className="block w-full text-sm md:table">
                    <thead className="hidden md:table-header-group">
                        <tr className="border-b-2 border-black text-left text-xs text-slate-600">
                            <th className="py-2 font-bold">Conta</th>
                            <th className="py-2 font-bold">Papel</th>
                            <th className="py-2 font-bold">Vínculo / Detalhe</th>
                            <th className="py-2 font-bold">E-mail OK</th>
                            <th className="py-2 font-bold">Último login</th>
                            <th className="py-2 font-bold">Cadastro</th>
                            <th className="py-2 font-bold text-right">Acesso</th>
                        </tr>
                    </thead>
                    <tbody className="block md:table-row-group">
                        {filtered.length === 0 && (
                            <tr className="block md:table-row">
                                <td colSpan={7} className="block md:table-cell py-8 text-center text-slate-500">
                                    Nenhuma conta encontrada com esses filtros.
                                </td>
                            </tr>
                        )}
                        {filtered.map(u => {
                            const badge = ROLE_BADGE[u.role];
                            return (
                                <tr key={u.id} className="block border-b-2 border-slate-200 py-2.5 md:table-row md:border-b md:border-slate-100 md:hover:bg-slate-50">
                                    <td data-label="Conta" className={`${CELL} py-2.5`}>
                                        <div>
                                            <p className="font-bold text-slate-950 text-xs">{u.full_name || '—'}</p>
                                            <p className="font-mono text-[11px] text-slate-500">{u.email}</p>
                                        </div>
                                    </td>
                                    <td data-label="Papel" className={`${CELL} py-2.5`}>
                                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${badge.cls}`}>
                                            {badge.label}
                                        </span>
                                    </td>
                                    <td data-label="Vínculo" className={`${CELL} py-2.5 text-xs text-slate-700`}>
                                        {u.detail || '—'}
                                    </td>
                                    <td data-label="E-mail OK" className={`${CELL} py-2.5`}>
                                        {u.email_confirmed_at ? (
                                            <span className="inline-flex items-center gap-1 text-emerald-700 font-bold text-xs">
                                                <CheckCircle2 size={14} /> Sim
                                            </span>
                                        ) : (
                                            <span className="text-rose-600 font-bold text-xs">Não</span>
                                        )}
                                    </td>
                                    <td data-label="Último login" className={`${CELL} py-2.5 text-xs text-slate-600 whitespace-nowrap`}>
                                        {formatDate(u.last_sign_in_at)}
                                    </td>
                                    <td data-label="Cadastro" className={`${CELL} py-2.5 text-xs text-slate-600 whitespace-nowrap`}>
                                        {formatDate(u.created_at)}
                                    </td>
                                    <td data-label="Acesso" className={`${CELL} py-2.5 md:text-right whitespace-nowrap`}>
                                        {u.role !== 'admin' ? (
                                            <button
                                                type="button"
                                                onClick={() => void handleImpersonate(u)}
                                                disabled={impersonatingId !== null}
                                                className="min-h-9 rounded-lg border-2 border-black bg-[#0F172A] px-3 py-1 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
                                            >
                                                {impersonatingId === u.id ? 'Entrando...' : 'Entrar como'}
                                            </button>
                                        ) : (
                                            <span className="text-[11px] font-bold text-slate-400">Admin</span>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

/* ============================================================================
 * UI HELPERS
 * ========================================================================== */
function KpiCard({
    icon,
    accent,
    label,
    value,
    sub,
}: {
    icon: React.ReactNode;
    accent: string;
    label: string;
    value: string;
    sub: string;
}) {
    return (
        <div className="rounded-2xl border-2 border-black bg-white p-5 shadow-brutal flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">{label}</span>
                <span className={`w-9 h-9 rounded-xl border-2 border-black flex items-center justify-center ${accent}`}>
                    {icon}
                </span>
            </div>
            <div>
                <p className="text-2xl sm:text-3xl font-black tracking-tight text-slate-950 leading-none">{value}</p>
                <p className="text-xs text-slate-600 mt-2">{sub}</p>
            </div>
        </div>
    );
}

function MiniMetric({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
    return (
        <div className="rounded-xl border-2 border-black bg-white px-4 py-3 flex items-center gap-3">
            <span className="w-9 h-9 shrink-0 rounded-lg bg-slate-100 border border-slate-300 flex items-center justify-center text-slate-800">
                {icon}
            </span>
            <div className="min-w-0">
                <p className="text-[11px] font-bold text-slate-500 truncate">{label}</p>
                <p className="text-base font-black text-slate-950">{value}</p>
            </div>
        </div>
    );
}
