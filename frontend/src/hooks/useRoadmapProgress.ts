import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { getMyCompanies, pickCurrentCompany } from '../services/companyScopeService';
import type { PapelGuia } from '../lib/guide/tipos';

export interface RoadmapRealState {
    /** IDs dos roteiros comprovadamente concluídos no banco de dados real. */
    completedIds: readonly string[];
    /** Etiqueta curta de progresso real por roteiro (ex.: "4 freelas", "4 turnos"). */
    badges: Readonly<Record<string, string>>;
    loaded: boolean;
}

const EMPTY_STATE: RoadmapRealState = { completedIds: [], badges: {}, loaded: false };

/**
 * Lê do banco real quais objetivos dos Primeiros Passos a conta já cumpriu
 * (ex.: já tem freelas no Elenco, já criou turnos, já disparou chamados, já tem check-in/pagamento).
 * Seguro em testes sem sessão/rede: qualquer erro devolve estado vazio sem quebrar a tela.
 */
export function useRoadmapProgress(papel: PapelGuia | null): RoadmapRealState {
    const { user } = useAuth();
    const userId = user?.id ?? null;
    const [state, setState] = useState<RoadmapRealState>(EMPTY_STATE);

    useEffect(() => {
        if (!userId || !papel) {
            setState(EMPTY_STATE);
            return;
        }
        let active = true;

        const load = async () => {
            try {
                const completed: string[] = [];
                const badges: Record<string, string> = {};

                if (papel === 'gestor' || papel === 'encarregado') {
                    const companies = await getMyCompanies().catch(() => []);
                    const company = pickCurrentCompany(companies);
                    const companyId = company?.company_id ?? null;
                    if (!companyId) {
                        if (active) setState({ completedIds: [], badges: {}, loaded: true });
                        return;
                    }

                    const [tcRes, jobsRes, callsRes, paymentsRes, completedJobsRes, msgRes] = await Promise.all([
                        supabase
                            .from('team_connections')
                            .select('id', { count: 'exact', head: true })
                            .eq('company_id', companyId)
                            .in('status', ['accepted', 'active']),
                        supabase
                            .from('jobs')
                            .select('id', { count: 'exact', head: true })
                            .eq('company_id', companyId),
                        supabase
                            .from('shift_calls')
                            .select('id', { count: 'exact', head: true })
                            .eq('company_id', companyId),
                        supabase
                            .from('shift_payments')
                            .select('id', { count: 'exact', head: true })
                            .eq('company_id', companyId)
                            .eq('status', 'recorded'),
                        supabase
                            .from('jobs')
                            .select('id', { count: 'exact', head: true })
                            .eq('company_id', companyId)
                            .eq('status', 'completed'),
                        papel === 'encarregado'
                            ? supabase
                                .from('Message')
                                .select('id', { count: 'exact', head: true })
                                .eq('senderid', userId)
                            : Promise.resolve({ count: 0 }),
                    ]);

                    const tcCount = tcRes.count ?? 0;
                    const jobsCount = jobsRes.count ?? 0;
                    const callsCount = callsRes.count ?? 0;
                    const paymentsCount = paymentsRes.count ?? 0;
                    const completedJobsCount = completedJobsRes.count ?? 0;
                    const msgCount = msgRes.count ?? 0;

                    // Checa presença real (check-in de freela em qualquer turno da empresa)
                    let presenceCount = 0;
                    if (jobsCount > 0) {
                        const { data: jobIdsData } = await supabase
                            .from('jobs')
                            .select('id')
                            .eq('company_id', companyId)
                            .limit(100);
                        const jobIds = (jobIdsData ?? []).map((j: { id: string }) => j.id);
                        if (jobIds.length > 0) {
                            const { count } = await supabase
                                .from('applications')
                                .select('id', { count: 'exact', head: true })
                                .in('job_id', jobIds)
                                .not('worker_checkin_at', 'is', null);
                            presenceCount = count ?? 0;
                        }
                    }

                    if (tcCount > 0) {
                        completed.push('empresa-elenco-adicionar');
                        badges['empresa-elenco-adicionar'] = `${tcCount} ${tcCount === 1 ? 'freela' : 'freelas'}`;
                    }
                    if (jobsCount > 0) {
                        completed.push('empresa-criar-turno', 'encarregado-meus-turnos');
                        const lbl = `${jobsCount} ${jobsCount === 1 ? 'turno' : 'turnos'}`;
                        badges['empresa-criar-turno'] = lbl;
                        badges['encarregado-meus-turnos'] = lbl;
                    }
                    if (callsCount > 0) {
                        completed.push('empresa-chamar-freelas');
                        badges['empresa-chamar-freelas'] = `${callsCount} ${callsCount === 1 ? 'chamado' : 'chamados'}`;
                    }
                    if (presenceCount > 0) {
                        completed.push('empresa-presenca');
                        badges['empresa-presenca'] = `${presenceCount} ${presenceCount === 1 ? 'check-in' : 'check-ins'}`;
                    }
                    if (paymentsCount > 0) {
                        completed.push('empresa-pagamento');
                        badges['empresa-pagamento'] = `${paymentsCount} ${paymentsCount === 1 ? 'recibo' : 'recibos'}`;
                    }
                    if (papel === 'encarregado') {
                        if (msgCount > 0) {
                            completed.push('empresa-mensagens');
                            badges['empresa-mensagens'] = `${msgCount} ${msgCount === 1 ? 'msg' : 'msgs'}`;
                        }
                        if (completedJobsCount > 0 || paymentsCount > 0) {
                            completed.push('encarregado-menus');
                            badges['encarregado-menus'] = 'Operando';
                        }
                    }
                } else if (papel === 'freela') {
                    const [workerRes, tcRes, hiredRes, checkinRes, paidRes] = await Promise.all([
                        supabase
                            .from('workers')
                            .select('pix_key')
                            .eq('id', userId)
                            .maybeSingle(),
                        supabase
                            .from('team_connections')
                            .select('id', { count: 'exact', head: true })
                            .eq('worker_id', userId)
                            .in('status', ['accepted', 'active']),
                        supabase
                            .from('applications')
                            .select('id', { count: 'exact', head: true })
                            .eq('worker_id', userId)
                            .in('status', ['hired', 'completed']),
                        supabase
                            .from('applications')
                            .select('id', { count: 'exact', head: true })
                            .eq('worker_id', userId)
                            .not('worker_checkin_at', 'is', null),
                        supabase
                            .from('shift_payments')
                            .select('id', { count: 'exact', head: true })
                            .eq('worker_id', userId)
                            .not('worker_confirmed_at', 'is', null),
                    ]);

                    if (workerRes.data?.pix_key && String(workerRes.data.pix_key).trim().length > 0) {
                        completed.push('freela-pix');
                        badges['freela-pix'] = 'PIX ativo';
                    }
                    const tcCount = tcRes.count ?? 0;
                    if (tcCount > 0) {
                        completed.push('freela-meu-link');
                        badges['freela-meu-link'] = `${tcCount} ${tcCount === 1 ? 'empresa' : 'empresas'}`;
                    }
                    const hiredCount = hiredRes.count ?? 0;
                    if (hiredCount > 0) {
                        completed.push('freela-convite');
                        badges['freela-convite'] = `${hiredCount} ${hiredCount === 1 ? 'turno' : 'turnos'}`;
                    }
                    const checkinCount = checkinRes.count ?? 0;
                    if (checkinCount > 0) {
                        completed.push('freela-chegada');
                        badges['freela-chegada'] = `${checkinCount} ${checkinCount === 1 ? 'check-in' : 'check-ins'}`;
                    }
                    const paidCount = paidRes.count ?? 0;
                    if (paidCount > 0) {
                        completed.push('freela-confirmar-recebimento');
                        badges['freela-confirmar-recebimento'] = `${paidCount} ${paidCount === 1 ? 'recibo' : 'recibos'}`;
                    }
                }

                if (active) {
                    setState({ completedIds: completed, badges, loaded: true });
                }
            } catch {
                if (active) setState({ completedIds: [], badges: {}, loaded: true });
            }
        };

        void load();
        const onWake = () => {
            if (document.visibilityState === 'visible') void load();
        };
        window.addEventListener('focus', onWake);
        document.addEventListener('visibilitychange', onWake);
        return () => {
            active = false;
            window.removeEventListener('focus', onWake);
            document.removeEventListener('visibilitychange', onWake);
        };
    }, [userId, papel]);

    return state;
}
