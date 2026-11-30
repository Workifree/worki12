import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { getCorsHeaders } from '../_shared/asaas.ts';
import { handleBonusAction, isBonusAction, isBonusInputError, isBonusForbiddenError } from './bonus.ts';

// Normaliza (trim + minúsculas) e descarta itens vazios: "a@x.com,," não pode gerar '' como admin.
const ADMIN_EMAILS = (Deno.env.get('ADMIN_EMAILS') ?? '')
    .split(',')
    .map(e => e.trim().toLowerCase())
    .filter(e => e.length > 0);

interface OpenRouterRealUsage {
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
}

async function fetchOpenRouterRealUsage(): Promise<OpenRouterRealUsage> {
    const apiKey = (Deno.env.get('COPILOT_LLM_API_KEY') || Deno.env.get('secret-openrouter') || '').trim();
    if (!apiKey) {
        return {
            connected: false,
            label: null,
            usageTotalUsd: 0,
            usageDailyUsd: 0,
            usageWeeklyUsd: 0,
            usageMonthlyUsd: 0,
            limitUsd: null,
            limitRemainingUsd: null,
            creditsTotalUsd: null,
            creditsRemainingUsd: null,
            error: 'Chave OpenRouter não configurada',
        };
    }

    const headers = { Authorization: `Bearer ${apiKey}` };
    try {
        const [keyRes, creditsRes] = await Promise.all([
            fetch('https://openrouter.ai/api/v1/auth/key', { headers, signal: AbortSignal.timeout(6000) }),
            fetch('https://openrouter.ai/api/v1/credits', { headers, signal: AbortSignal.timeout(6000) }).catch(() => null),
        ]);

        if (!keyRes.ok) {
            return {
                connected: false,
                label: null,
                usageTotalUsd: 0,
                usageDailyUsd: 0,
                usageWeeklyUsd: 0,
                usageMonthlyUsd: 0,
                limitUsd: null,
                limitRemainingUsd: null,
                creditsTotalUsd: null,
                creditsRemainingUsd: null,
                error: `OpenRouter HTTP ${keyRes.status}`,
            };
        }

        const keyJson = await keyRes.json();
        const k = keyJson?.data ?? {};

        let creditsTotalUsd: number | null = null;
        let creditsRemainingUsd: number | null = null;
        if (creditsRes && creditsRes.ok) {
            const cJson = await creditsRes.json().catch(() => null);
            const c = cJson?.data;
            if (c && typeof c.total_credits === 'number') {
                creditsTotalUsd = Number(c.total_credits);
                const totalUsage = typeof c.total_usage === 'number' ? Number(c.total_usage) : Number(k.usage ?? 0);
                creditsRemainingUsd = Math.max(0, Number((creditsTotalUsd - totalUsage).toFixed(4)));
            }
        }

        return {
            connected: true,
            label: typeof k.label === 'string' ? k.label : null,
            usageTotalUsd: Number(k.usage ?? 0),
            usageDailyUsd: Number(k.usage_daily ?? 0),
            usageWeeklyUsd: Number(k.usage_weekly ?? 0),
            usageMonthlyUsd: Number(k.usage_monthly ?? 0),
            limitUsd: typeof k.limit === 'number' ? Number(k.limit) : null,
            limitRemainingUsd: typeof k.limit_remaining === 'number' ? Number(k.limit_remaining) : null,
            creditsTotalUsd,
            creditsRemainingUsd,
            error: null,
        };
    } catch (err) {
        return {
            connected: false,
            label: null,
            usageTotalUsd: 0,
            usageDailyUsd: 0,
            usageWeeklyUsd: 0,
            usageMonthlyUsd: 0,
            limitUsd: null,
            limitRemainingUsd: null,
            creditsTotalUsd: null,
            creditsRemainingUsd: null,
            error: err instanceof Error ? err.message : 'Erro ao consultar OpenRouter',
        };
    }
}

const DEMO_DOMAINS = ['@demo.worki.test', '@worki.test', '@mailinator.com'];

function isDemoOrTestEmail(email: string | null | undefined): boolean {
    const e = String(email ?? '').trim().toLowerCase();
    return DEMO_DOMAINS.some(d => e.endsWith(d));
}

// Comparação em tempo constante (via digest SHA-256 de tamanho fixo) do token com a chave service_role.
async function isServiceRoleToken(token: string): Promise<boolean> {
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!key || !token) return false;
    const enc = new TextEncoder();
    const [a, b] = await Promise.all([
        crypto.subtle.digest('SHA-256', enc.encode(token)),
        crypto.subtle.digest('SHA-256', enc.encode(key)),
    ]);
    const va = new Uint8Array(a);
    const vb = new Uint8Array(b);
    let diff = 0;
    for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
    return diff === 0;
}

function toDayKeySP(iso: string | null | undefined): string | null {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    // YYYY-MM-DD no fuso America/Sao_Paulo (UTC-3)
    const shifted = new Date(d.getTime() - 3 * 60 * 60 * 1000);
    return shifted.toISOString().slice(0, 10);
}

function lastNDaysKeys(n: number): string[] {
    const keys: string[] = [];
    const nowShifted = new Date(Date.now() - 3 * 60 * 60 * 1000);
    for (let i = n - 1; i >= 0; i--) {
        const d = new Date(nowShifted.getTime() - i * 86_400_000);
        keys.push(d.toISOString().slice(0, 10));
    }
    return keys;
}

// deno-lint-ignore no-explicit-any
async function listAllAuthUsers(supabaseAdmin: any) {
    // deno-lint-ignore no-explicit-any
    const all: any[] = [];
    let page = 1;
    while (page <= 10) {
        const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 200 });
        if (error) throw error;
        const batch = data?.users ?? [];
        all.push(...batch);
        if (batch.length < 200) break;
        page++;
    }
    return all;
}

serve(async (req) => {
    const corsHeaders = getCorsHeaders(req);
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }

    try {
        const authHeader = req.headers.get('Authorization');
        if (!authHeader) {
            return new Response(JSON.stringify({ error: 'Unauthorized' }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 401
            });
        }

        const token = authHeader.replace('Bearer ', '');
        const isServiceRole = await isServiceRoleToken(token);
        let adminUserId: string | null = null;

        if (!isServiceRole) {
            const supabaseAnon = createClient(
                Deno.env.get('SUPABASE_URL') ?? '',
                Deno.env.get('SUPABASE_ANON_KEY') ?? '',
                { global: { headers: { Authorization: authHeader } } }
            );
            const { data: { user }, error: authError } = await supabaseAnon.auth.getUser();
            const userEmail = (user?.email ?? '').trim().toLowerCase();
            if (authError || !user || !user.email_confirmed_at || !userEmail || !ADMIN_EMAILS.includes(userEmail)) {
                return new Response(JSON.stringify({ error: 'Forbidden' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 403
                });
            }
            adminUserId = user.id;
        }

        const supabaseAdmin = createClient(
            Deno.env.get('SUPABASE_URL') ?? '',
            Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
        );

        // deno-lint-ignore no-explicit-any
        let body: Record<string, any>;
        try {
            const parsed: unknown = await req.json();
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not-object');
            body = parsed as typeof body;
        } catch {
            return new Response(JSON.stringify({ error: 'Corpo da requisição inválido' }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400
            });
        }
        const { action } = body;

        // Trilha de bônus (admin)
        if (isBonusAction(action)) {
            try {
                const result = await handleBonusAction(supabaseAdmin, adminUserId, body);
                return new Response(JSON.stringify(result), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
                });
            } catch (e: unknown) {
                if (isBonusForbiddenError(e)) {
                    return new Response(JSON.stringify({ error: 'Forbidden' }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 403
                    });
                }
                if (isBonusInputError(e)) {
                    return new Response(JSON.stringify({ error: e.message }), {
                        headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400
                    });
                }
                console.error('Admin bonus error:', e instanceof Error ? e.message : 'unknown');
                return new Response(JSON.stringify({ error: 'Não foi possível concluir a ação de bônus' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500
                });
            }
        }

        // =========================================================================
        // ACTION: overview (SOTA — visão completa do Workyn atual)
        // =========================================================================
        if (action === 'overview' || action === 'stats') {
            const includeDemo = body.includeDemo === true;
            const nowMs = Date.now();
            const dayMs = 86_400_000;
            const todayKey = toDayKeySP(new Date(nowMs).toISOString())!;
            const days14 = lastNDaysKeys(14);
            const days30AgoIso = new Date(nowMs - 30 * dayMs).toISOString();

            const [
                authUsers,
                companiesRes,
                membersRes,
                workersRes,
                jobsRes,
                appsRes,
                callsRes,
                paymentsRes,
                presenceRes,
                exportsRes,
                copilotRes,
                deliveriesRes,
                pushSubsRes,
                channelSettingsRes,
                analyticsRes,
                openrouterUsage,
            ] = await Promise.all([
                listAllAuthUsers(supabaseAdmin),
                supabaseAdmin.from('companies').select('id, name, owner_id, city, onboarding_completed, created_at, anonymized_at'),
                supabaseAdmin.from('company_members').select('id, company_id, user_id, role, status, confirmed_at, display_name, accepted_email, invited_email, created_by'),
                supabaseAdmin.from('workers').select('id, full_name, city, primary_role, onboarding_completed, completed_jobs_count, created_at, anonymized_at'),
                supabaseAdmin.from('jobs').select('id, company_id, title, status, budget, slots, start_date, created_at, category, responsible_id').order('created_at', { ascending: false }).limit(2000),
                supabaseAdmin.from('applications').select('id, job_id, worker_id, status, worker_checkin_at, worker_checkout_at, created_at').limit(3000),
                supabaseAdmin.from('shift_calls').select('id, company_id, origin, status, targets_count, created_at, first_claim_at').limit(2000),
                supabaseAdmin.from('shift_payments').select('id, company_id, worker_id, amount, status, worker_confirmed_at, paid_at, created_at').limit(3000),
                supabaseAdmin.from('presence_checks').select('id, job_id, worker_id, kind, result, qr_ok, created_at').limit(3000),
                supabaseAdmin.from('payment_sheet_exports').select('id', { count: 'exact', head: true }),
                supabaseAdmin.from('copilot_usage_daily').select('user_id, day, requests, input_tokens, output_tokens').order('day', { ascending: false }).limit(2000),
                supabaseAdmin.from('notice_deliveries').select('channel, status, sent_at, opened_at').limit(5000),
                supabaseAdmin.from('push_subscriptions').select('id, user_id, last_success_at, failed_count'),
                supabaseAdmin.from('notice_channel_settings').select('channel, enabled, daily_cap'),
                supabaseAdmin.from('analytics_events').select('event_type, user_id, created_at').gte('created_at', days30AgoIso).limit(3000),
                fetchOpenRouterRealUsage(),
            ]);

            const demoUserIds = new Set<string>(
                // deno-lint-ignore no-explicit-any
                authUsers.filter((u: any) => isDemoOrTestEmail(u.email)).map((u: any) => u.id),
            );
            const filteredAuthUsers = includeDemo
                ? authUsers
                // deno-lint-ignore no-explicit-any
                : authUsers.filter((u: any) => !demoUserIds.has(u.id));

            const rawCompanies = (companiesRes.data ?? []).filter((c: { anonymized_at: string | null; name: string | null }) =>
                !c.anonymized_at && c.name !== '[Empresa Deletada]',
            );
            const demoCompanyIds = new Set<string>(
                // deno-lint-ignore no-explicit-any
                rawCompanies.filter((c: any) => demoUserIds.has(c.owner_id || c.id)).map((c: any) => c.id),
            );

            const companies = includeDemo
                ? rawCompanies
                // deno-lint-ignore no-explicit-any
                : rawCompanies.filter((c: any) => !demoCompanyIds.has(c.id));
            const members = includeDemo
                ? (membersRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (membersRes.data ?? []).filter((m: any) => !demoCompanyIds.has(m.company_id) && !demoUserIds.has(m.user_id));
            const workers = (workersRes.data ?? []).filter((w: { id: string; anonymized_at: string | null }) =>
                !w.anonymized_at && (includeDemo || !demoUserIds.has(w.id)),
            );
            const jobs = includeDemo
                ? (jobsRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (jobsRes.data ?? []).filter((j: any) => !demoCompanyIds.has(j.company_id));
            const validJobIds = new Set<string>(jobs.map((j: { id: string }) => j.id));
            const apps = includeDemo
                ? (appsRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (appsRes.data ?? []).filter((a: any) => validJobIds.has(a.job_id) && !demoUserIds.has(a.worker_id));
            const calls = includeDemo
                ? (callsRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (callsRes.data ?? []).filter((c: any) => !demoCompanyIds.has(c.company_id));
            const payments = includeDemo
                ? (paymentsRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (paymentsRes.data ?? []).filter((p: any) => !demoCompanyIds.has(p.company_id) && !demoUserIds.has(p.worker_id));
            const presence = includeDemo
                ? (presenceRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (presenceRes.data ?? []).filter((p: any) => validJobIds.has(p.job_id) && !demoUserIds.has(p.worker_id));
            const copilotRows = includeDemo
                ? (copilotRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (copilotRes.data ?? []).filter((r: any) => !demoUserIds.has(r.user_id));
            const deliveries = deliveriesRes.data ?? [];
            const pushSubs = includeDemo
                ? (pushSubsRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (pushSubsRes.data ?? []).filter((s: any) => !demoUserIds.has(s.user_id));
            const channelSettings = channelSettingsRes.data ?? [];
            const analytics = includeDemo
                ? (analyticsRes.data ?? [])
                // deno-lint-ignore no-explicit-any
                : (analyticsRes.data ?? []).filter((ev: any) => !demoUserIds.has(ev.user_id));

            const companyById = new Map<string, { id: string; name: string; owner_id: string | null; onboarding_completed: boolean }>(
                // deno-lint-ignore no-explicit-any
                companies.map((c: any) => [c.id, c]),
            );
            const ownerIds = new Set<string>(
                // deno-lint-ignore no-explicit-any
                companies.map((c: any) => c.owner_id || c.id).filter(Boolean),
            );
            const activeEncarregadoIds = new Set<string>(
                members
                    // deno-lint-ignore no-explicit-any
                    .filter((m: any) => m.role === 'encarregado' && m.status === 'active' && m.user_id)
                    // deno-lint-ignore no-explicit-any
                    .map((m: any) => m.user_id),
            );
            const waitingEncarregados = members.filter(
                // deno-lint-ignore no-explicit-any
                (m: any) => m.role === 'encarregado' && m.status === 'active' && !m.confirmed_at,
            ).length;
            const workerIds = new Set<string>(workers.map((w: { id: string }) => w.id));

            // Usuários & Sessões
            let newToday = 0;
            let new7d = 0;
            let new30d = 0;
            let active24h = 0;
            let active7d = 0;
            let active30d = 0;
            let confirmedEmails = 0;
            const signupsByDay = new Map<string, number>();
            const authById = new Map<string, { email: string; name: string }>();

            for (const u of filteredAuthUsers) {
                const email = String(u.email ?? '');
                const name = String(u.user_metadata?.full_name ?? email);
                authById.set(u.id, { email, name });
                if (u.email_confirmed_at) confirmedEmails++;

                const createdMs = Date.parse(u.created_at ?? '');
                if (!Number.isNaN(createdMs)) {
                    const age = nowMs - createdMs;
                    if (toDayKeySP(u.created_at) === todayKey) newToday++;
                    if (age <= 7 * dayMs) new7d++;
                    if (age <= 30 * dayMs) new30d++;
                    const dk = toDayKeySP(u.created_at);
                    if (dk) signupsByDay.set(dk, (signupsByDay.get(dk) ?? 0) + 1);
                }

                const lastSignMs = Date.parse(u.last_sign_in_at ?? '');
                if (!Number.isNaN(lastSignMs)) {
                    const since = nowMs - lastSignMs;
                    if (since <= dayMs) active24h++;
                    if (since <= 7 * dayMs) active7d++;
                    if (since <= 30 * dayMs) active30d++;
                }
            }

            // Contas por papel real
            let roleCompanies = 0;
            let roleEncarregados = 0;
            let roleWorkers = 0;
            let roleOther = 0;
            for (const u of filteredAuthUsers) {
                const uEmail = String(u.email ?? '').toLowerCase();
                if (ADMIN_EMAILS.includes(uEmail)) continue;
                if (ownerIds.has(u.id)) roleCompanies++;
                else if (activeEncarregadoIds.has(u.id)) roleEncarregados++;
                else if (workerIds.has(u.id) || u.user_metadata?.user_type === 'work') roleWorkers++;
                else roleOther++;
            }

            // Turnos & Volume Financeiro
            const jobsByStatus: Record<string, number> = { open: 0, in_progress: 0, completed: 0, cancelled: 0, other: 0 };
            const jobsByDay = new Map<string, number>();
            let openVolumeBRL = 0;
            let openSlotsTotal = 0;
            let totalSlotsAll = 0;
            let jobsToday = 0;
            let jobs7d = 0;

            const companyStatsMap = new Map<string, {
                id: string;
                name: string;
                encarregados: number;
                openJobs: number;
                completedJobs: number;
                openVolume: number;
                paidVolume: number;
            }>();
            for (const c of companies) {
                companyStatsMap.set(c.id, {
                    id: c.id,
                    name: c.name || 'Sem nome',
                    encarregados: 0,
                    openJobs: 0,
                    completedJobs: 0,
                    openVolume: 0,
                    paidVolume: 0,
                });
            }
            for (const m of members) {
                if (m.role === 'encarregado' && m.status === 'active') {
                    const entry = companyStatsMap.get(m.company_id);
                    if (entry) entry.encarregados++;
                }
            }

            for (const j of jobs) {
                const st = String(j.status ?? 'other');
                if (st in jobsByStatus) jobsByStatus[st]++;
                else jobsByStatus.other++;

                const slots = Math.max(1, Number(j.slots ?? 1));
                const budget = Number(j.budget ?? 0);
                totalSlotsAll += slots;

                if (st === 'open') {
                    openVolumeBRL += budget * slots;
                    openSlotsTotal += slots;
                }

                const dk = toDayKeySP(j.created_at);
                if (dk) {
                    jobsByDay.set(dk, (jobsByDay.get(dk) ?? 0) + 1);
                    if (dk === todayKey) jobsToday++;
                }
                const createdMs = Date.parse(j.created_at ?? '');
                if (!Number.isNaN(createdMs) && nowMs - createdMs <= 7 * dayMs) jobs7d++;

                const cs = companyStatsMap.get(j.company_id);
                if (cs) {
                    if (st === 'open') {
                        cs.openJobs++;
                        cs.openVolume += budget * slots;
                    } else if (st === 'completed') {
                        cs.completedJobs++;
                    }
                }
            }

            // Aplicações & Presença
            const hiredApps = apps.filter((a: { status: string }) => a.status === 'hired' || a.status === 'completed').length;
            const checkinsCount = apps.filter((a: { worker_checkin_at: string | null }) => !!a.worker_checkin_at).length;
            const qrChecksOk = presence.filter((p: { qr_ok: boolean | null }) => p.qr_ok === true).length;

            // Chamados 1->N vs SOS
            const sosCalls = calls.filter((c: { origin: string | null }) => c.origin === 'sos').length;
            const rosterCalls = calls.length - sosCalls;

            // Pagamentos registrados (shift_payments)
            let recordedTotalBRL = 0;
            let confirmedByWorkerBRL = 0;
            let pendingWorkerConfirmBRL = 0;
            let recordedCount = 0;
            let confirmedCount = 0;
            let voidedCount = 0;

            for (const p of payments) {
                const amt = Number(p.amount ?? 0);
                if (p.status === 'voided') {
                    voidedCount++;
                    continue;
                }
                if (p.status === 'recorded') {
                    recordedCount++;
                    recordedTotalBRL += amt;
                    if (p.worker_confirmed_at) {
                        confirmedCount++;
                        confirmedByWorkerBRL += amt;
                    } else {
                        pendingWorkerConfirmBRL += amt;
                    }
                    const cs = companyStatsMap.get(p.company_id);
                    if (cs) cs.paidVolume += amt;
                }
            }

            // Copiloto IA (copilot_usage_daily)
            let copilotReqTotal = 0;
            let copilotReqToday = 0;
            let copilotReq7d = 0;
            let copilotReq30d = 0;
            let copilotInputTokens = 0;
            let copilotOutputTokens = 0;
            const copilotUsers = new Set<string>();
            const copilotByDay = new Map<string, { requests: number; tokens: number }>();
            const copilotByUser = new Map<string, { requests: number; input: number; output: number }>();
            const cut7d = lastNDaysKeys(7)[0];
            const cut30d = lastNDaysKeys(30)[0];

            for (const r of copilotRows) {
                const reqs = Number(r.requests ?? 0);
                const inp = Number(r.input_tokens ?? 0);
                const out = Number(r.output_tokens ?? 0);
                const day = String(r.day ?? '');

                copilotReqTotal += reqs;
                copilotInputTokens += inp;
                copilotOutputTokens += out;
                if (r.user_id) copilotUsers.add(r.user_id);

                if (day === todayKey) copilotReqToday += reqs;
                if (day >= cut7d) copilotReq7d += reqs;
                if (day >= cut30d) copilotReq30d += reqs;

                if (day) {
                    const prev = copilotByDay.get(day) ?? { requests: 0, tokens: 0 };
                    copilotByDay.set(day, { requests: prev.requests + reqs, tokens: prev.tokens + inp + out });
                }
                if (r.user_id) {
                    const prevU = copilotByUser.get(r.user_id) ?? { requests: 0, input: 0, output: 0 };
                    copilotByUser.set(r.user_id, {
                        requests: prevU.requests + reqs,
                        input: prevU.input + inp,
                        output: prevU.output + out,
                    });
                }
            }

            const topCopilotUsers = [...copilotByUser.entries()]
                .sort((a, b) => b[1].requests - a[1].requests)
                .slice(0, 8)
                .map(([uid, u]) => {
                    const info = authById.get(uid);
                    return {
                        user_id: uid,
                        email: info?.email ?? uid.slice(0, 8),
                        name: info?.name ?? '-',
                        requests: u.requests,
                        input_tokens: u.input,
                        output_tokens: u.output,
                        tokens: u.input + u.output,
                    };
                });

            // Avisos (E-mail + Push)
            const deliveryStats = {
                email: { sent: 0, skipped_cap: 0, skipped_expired: 0, failed: 0, other: 0 },
                push: { sent: 0, skipped_no_contact: 0, skipped_cap: 0, skipped_expired: 0, failed: 0, other: 0 },
            };
            for (const d of deliveries) {
                const ch = d.channel === 'email' ? 'email' : d.channel === 'push' ? 'push' : null;
                if (!ch) continue;
                const st = String(d.status ?? '');
                if (st === 'sent' || st === 'delivered' || st === 'opened') deliveryStats[ch].sent++;
                else if (st === 'skipped_cap') deliveryStats[ch].skipped_cap++;
                else if (st === 'skipped_expired') deliveryStats[ch].skipped_expired++;
                else if (st === 'failed') deliveryStats[ch].failed++;
                else if (ch === 'push' && st === 'skipped_no_contact') deliveryStats.push.skipped_no_contact++;
                else deliveryStats[ch].other++;
            }

            // Analytics top events (30d)
            const eventCounts = new Map<string, number>();
            const analyticsUsers30d = new Set<string>();
            for (const ev of analytics) {
                const et = String(ev.event_type ?? 'unknown');
                eventCounts.set(et, (eventCounts.get(et) ?? 0) + 1);
                if (ev.user_id) analyticsUsers30d.add(ev.user_id);
            }
            const topAnalyticsEvents = [...eventCounts.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 10)
                .map(([event_type, count]) => ({ event_type, count }));

            // Série diária 14 dias
            const dailySeries = days14.map(day => ({
                day,
                label: `${day.slice(8, 10)}/${day.slice(5, 7)}`,
                signups: signupsByDay.get(day) ?? 0,
                jobs: jobsByDay.get(day) ?? 0,
                copilotRequests: copilotByDay.get(day)?.requests ?? 0,
                copilotTokens: copilotByDay.get(day)?.tokens ?? 0,
            }));

            // Top Empresas
            const topCompanies = [...companyStatsMap.values()]
                .sort((a, b) => (b.openJobs + b.completedJobs) - (a.openJobs + a.completedJobs) || b.openVolume - a.openVolume)
                .slice(0, 10);

            // Últimos 15 turnos
            const recentJobs = jobs.slice(0, 15).map((j: {
                id: string; company_id: string; title: string; status: string;
                budget: number; slots: number; start_date: string | null; created_at: string;
            }) => ({
                id: j.id,
                title: j.title,
                company_name: companyById.get(j.company_id)?.name ?? 'Empresa',
                status: j.status,
                budget: Number(j.budget ?? 0),
                slots: Math.max(1, Number(j.slots ?? 1)),
                start_date: j.start_date,
                created_at: j.created_at,
            }));

            return new Response(JSON.stringify({
                overview: {
                    generatedAt: new Date().toISOString(),
                    includeDemo,
                    hiddenDemoUsersCount: demoUserIds.size,
                    users: {
                        total: filteredAuthUsers.length,
                        confirmedEmails,
                        newToday,
                        new7d,
                        new30d,
                        active24h,
                        active7d,
                        active30d,
                        roles: {
                            companies: roleCompanies,
                            encarregados: roleEncarregados,
                            waitingEncarregados,
                            workers: roleWorkers,
                            other: roleOther,
                        },
                    },
                    operations: {
                        totalJobs: jobs.length,
                        jobsToday,
                        jobs7d,
                        jobsByStatus,
                        openSlotsTotal,
                        totalSlotsAll,
                        hiredApps,
                        fillRatePct: totalSlotsAll > 0 ? Math.min(100, Math.round((hiredApps / totalSlotsAll) * 100)) : 0,
                        rosterCalls,
                        sosCalls,
                        checkinsCount,
                        presenceChecksTotal: presence.length,
                        qrChecksOk,
                        sheetExportsCount: exportsRes.count ?? 0,
                    },
                    financial: {
                        openVolumeBRL: Number(openVolumeBRL.toFixed(2)),
                        recordedTotalBRL: Number(recordedTotalBRL.toFixed(2)),
                        confirmedByWorkerBRL: Number(confirmedByWorkerBRL.toFixed(2)),
                        pendingWorkerConfirmBRL: Number(pendingWorkerConfirmBRL.toFixed(2)),
                        recordedCount,
                        confirmedCount,
                        voidedCount,
                    },
                    copilot: {
                        requestsTotal: copilotReqTotal,
                        requestsToday: copilotReqToday,
                        requests7d: copilotReq7d,
                        requests30d: copilotReq30d,
                        uniqueUsers: copilotUsers.size,
                        inputTokens: copilotInputTokens,
                        outputTokens: copilotOutputTokens,
                        openrouter: openrouterUsage,
                        topUsers: topCopilotUsers,
                    },
                    notices: {
                        channels: channelSettings,
                        deliveries: deliveryStats,
                        pushDevicesTotal: pushSubs.length,
                        pushUniqueUsers: new Set(pushSubs.map((s: { user_id: string }) => s.user_id)).size,
                    },
                    analytics: {
                        events30d: analytics.length,
                        uniqueUsers30d: analyticsUsers30d.size,
                        topEvents: topAnalyticsEvents,
                    },
                    dailySeries,
                    topCompanies,
                    recentJobs,
                },
            }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
        }

        // =========================================================================
        // ACTION: users (lista enriquecida com papel real e vínculo empresa/encarregado)
        // =========================================================================
        if (action === 'users') {
            const includeDemo = body.includeDemo === true;
            const [authUsers, workersRes, companiesRes, membersRes] = await Promise.all([
                listAllAuthUsers(supabaseAdmin),
                supabaseAdmin.from('workers').select('id, full_name, primary_role, city, completed_jobs_count, onboarding_completed'),
                supabaseAdmin.from('companies').select('id, owner_id, name, city, onboarding_completed'),
                supabaseAdmin.from('company_members').select('company_id, user_id, role, status, confirmed_at, display_name'),
            ]);
            const visibleAuthUsers = includeDemo
                ? authUsers
                // deno-lint-ignore no-explicit-any
                : authUsers.filter((u: any) => !isDemoOrTestEmail(u.email));

            const workersMap = new Map((workersRes.data ?? []).map((w: { id: string }) => [w.id, w]));
            const companyById = new Map((companiesRes.data ?? []).map((c: { id: string; name: string }) => [c.id, c]));
            const companyByOwner = new Map(
                (companiesRes.data ?? []).map((c: { id: string; owner_id: string | null }) => [c.owner_id || c.id, c]),
            );
            const encarregadoMap = new Map<string, { company_name: string; confirmed: boolean; display_name: string | null }>();
            for (const m of (membersRes.data ?? [])) {
                if (m.user_id && m.role === 'encarregado' && m.status === 'active') {
                    const comp = companyById.get(m.company_id) as { name?: string } | undefined;
                    encarregadoMap.set(m.user_id, {
                        company_name: comp?.name ?? 'Empresa',
                        confirmed: !!m.confirmed_at,
                        display_name: m.display_name ?? null,
                    });
                }
            }

            const enrichedUsers = visibleAuthUsers
                .map(u => {
                    const email = String(u.email ?? '');
                    const isAdmin = ADMIN_EMAILS.includes(email.toLowerCase());
                    const ownCompany = companyByOwner.get(u.id) as { name?: string; city?: string; onboarding_completed?: boolean } | undefined;
                    const enc = encarregadoMap.get(u.id);
                    const worker = workersMap.get(u.id) as { full_name?: string; primary_role?: string; city?: string; completed_jobs_count?: number } | undefined;

                    let role: 'admin' | 'company' | 'encarregado' | 'worker' | 'other' = 'other';
                    let displayName = String(u.user_metadata?.full_name ?? '');
                    let detail = '';

                    if (isAdmin) {
                        role = 'admin';
                        displayName = displayName || 'SysAdmin';
                        detail = 'Administrador';
                    } else if (ownCompany) {
                        role = 'company';
                        displayName = ownCompany.name || displayName || 'Empresa sem nome';
                        detail = ownCompany.onboarding_completed ? (ownCompany.city || 'Empresa ativa') : 'Onboarding pendente';
                    } else if (enc) {
                        role = 'encarregado';
                        displayName = enc.display_name || displayName || 'Encarregado';
                        detail = `${enc.company_name}${enc.confirmed ? '' : ' (aguardando aprovação)'}`;
                    } else if (worker || u.user_metadata?.user_type === 'work') {
                        role = 'worker';
                        displayName = worker?.full_name || displayName || 'Freela';
                        detail = [worker?.primary_role, worker?.city].filter(Boolean).join(' · ') || 'Perfil em cadastro';
                    }

                    return {
                        id: u.id,
                        email,
                        role,
                        user_type: String(u.user_metadata?.user_type ?? 'unknown'),
                        full_name: displayName,
                        detail,
                        completed_jobs_count: worker?.completed_jobs_count ?? 0,
                        created_at: u.created_at,
                        email_confirmed_at: u.email_confirmed_at,
                        last_sign_in_at: u.last_sign_in_at,
                    };
                })
                .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

            return new Response(JSON.stringify({ users: enrichedUsers }), {
                headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
        }

        // =========================================================================
        // ACTION: impersonate_user (SysAdmin "Entrar como")
        // =========================================================================
        if (action === 'impersonate_user') {
            const targetEmail = String(body.target_email ?? '').trim().toLowerCase();
            const reason = String(body.reason ?? 'Suporte SysAdmin').trim().slice(0, 200);
            if (!targetEmail || !targetEmail.includes('@')) {
                return new Response(JSON.stringify({ error: 'E-mail de destino inválido' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400
                });
            }
            if (ADMIN_EMAILS.includes(targetEmail)) {
                return new Response(JSON.stringify({ error: 'Não é permitido acessar outra conta de administrador' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 403
                });
            }

            const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
                type: 'magiclink',
                email: targetEmail,
            });
            if (linkError || !linkData?.properties?.hashed_token) {
                console.error('Impersonate generateLink error:', linkError?.message);
                return new Response(JSON.stringify({ error: linkError?.message || 'Não foi possível gerar acesso' }), {
                    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400
                });
            }

            console.info(JSON.stringify({
                event: 'admin_impersonate',
                admin_user_id: adminUserId,
                target_email: targetEmail,
                target_user_id: linkData.user?.id ?? null,
                reason,
                at: new Date().toISOString(),
            }));

            return new Response(JSON.stringify({
                token_hash: linkData.properties.hashed_token,
                email: targetEmail,
                type: 'magiclink',
            }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        return new Response(JSON.stringify({ error: 'Invalid action' }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400
        });

    } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : 'Unknown error';
        console.error('Admin API Error:', msg);
        return new Response(JSON.stringify({ error: msg }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500
        });
    }
});
