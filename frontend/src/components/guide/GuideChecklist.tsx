import { Fragment, type CSSProperties } from 'react';
import { ArrowRight, BadgeCheck, CalendarPlus, Check, ChevronRight, Send, Trophy, Users, type LucideIcon } from 'lucide-react';
import { Button, Card } from '../ui';
import { useGuide } from '../../hooks/useGuide';
import { useRoadmapProgress } from '../../hooks/useRoadmapProgress';
import { PRIMEIROS_PASSOS, roteirosDoPapel } from '../../lib/guide/roteiros';
import './roadmap.css';

export interface GuideChecklistProps {
    /** Mostra o botão de esconder (uso no Início). Na ajuda a trilha fica sempre disponível. */
    ocultavel?: boolean;
    className?: string;
}

/** Ícones dos passos, em ordem; o último nó é sempre o troféu (a meta). */
const ICONES: readonly LucideIcon[] = [Users, CalendarPlus, Send, BadgeCheck];

/** Cores do Workyn, chapadas: freela = verde da marca; empresa e encarregado = azul. */
const CORES = {
    freela: { a: '#00A651', b: '#00A651' },
    empresa: { a: '#2563EB', b: '#2563EB' },
} as const;

/**
 * Primeiros passos como roadmap vivo: combina o progresso REAL da conta no banco
 * (freelas no Elenco, turnos criados, chamados enviados, check-in e pagamentos) com os guias vistos,
 * exibindo gráfico de progresso em barra + percentual + badges reais por objetivo.
 */
export function GuideChecklist({ ocultavel = false, className }: GuideChecklistProps) {
    const contexto = useGuide();
    const papel = contexto?.papel ?? null;
    const real = useRoadmapProgress(papel);

    if (!contexto || !papel) return null;
    const { progresso, iniciar, ocultarChecklist } = contexto;
    if (ocultavel && progresso.checklistOculto) return null;

    const todos = roteirosDoPapel(papel);
    const itens = PRIMEIROS_PASSOS[papel].flatMap((id) => todos.filter((r) => r.id === id));

    const concluido = (id: string) =>
        real.completedIds.includes(id) || progresso.concluidos.includes(id);

    const concluidos = itens.filter((r) => concluido(r.id)).length;
    if (ocultavel && concluidos === itens.length) return null;

    const atualIndice = itens.findIndex((r) => !concluido(r.id));
    const atual = atualIndice >= 0 ? itens[atualIndice] : null;
    const paleta = papel === 'freela' ? CORES.freela : CORES.empresa;
    const total = itens.length;
    const pct = total > 0 ? Math.round((concluidos / total) * 100) : 0;

    return (
        <Card
            as="section"
            padding="sm"
            aria-label="Primeiros passos"
            className={`wk-road ${className ?? ''}`}
            style={{ '--rm-a': paleta.a, '--rm-b': paleta.b } as CSSProperties}
        >
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-black tracking-tight text-slate-950">
                            Seus primeiros passos
                        </h3>
                        <span
                            className="inline-flex items-center rounded-full border border-black px-2 py-0.5 text-[11px] font-black text-white tabular-nums"
                            style={{ backgroundColor: paleta.a }}
                        >
                            {pct}%
                        </span>
                    </div>
                    <p className="mt-0.5 text-xs font-medium text-slate-600">
                        {concluidos} de {total} objetivos concluídos na sua operação
                    </p>
                </div>
                {ocultavel && (
                    <Button className="min-h-11 md:min-h-0" variant="ghost" size="sm" onClick={ocultarChecklist}>
                        Esconder
                    </Button>
                )}
            </div>

            {/* Gráfico de barra de progresso real */}
            <div
                role="progressbar"
                aria-label="Progresso dos primeiros passos"
                aria-valuemin={0}
                aria-valuemax={total}
                aria-valuenow={concluidos}
                className="mt-3 h-3 w-full overflow-hidden rounded-full border-2 border-black bg-slate-100"
            >
                <div
                    className="h-full transition-[width] duration-500 ease-out"
                    style={{ width: `${pct}%`, backgroundColor: paleta.a }}
                />
            </div>

            {/* Trilha visual dos nós */}
            <ol className="mt-4 flex items-start" aria-label="Trilha dos objetivos">
                {itens.map((roteiro, i) => {
                    const feito = concluido(roteiro.id);
                    const agora = i === atualIndice;
                    const estado = feito ? 'done' : agora ? 'now' : 'todo';
                    const Icone = i === total - 1 ? Trophy : ICONES[i % ICONES.length];
                    const badge = real.badges[roteiro.id];
                    return (
                        <Fragment key={roteiro.id}>
                            <li className="wk-road__step flex w-12 shrink-0 flex-col items-center sm:w-24" data-state={estado}>
                                <button
                                    type="button"
                                    className="wk-road__node"
                                    data-state={estado}
                                    style={{ '--i': i } as CSSProperties}
                                    aria-label={`Passo ${i + 1} de ${total}: ${roteiro.titulo}. ${feito ? 'Concluído.' : 'Toque para ver como fazer.'}`}
                                    onClick={() => iniciar(roteiro.id, 'checklist')}
                                >
                                    {feito ? <Check size={20} strokeWidth={3} aria-hidden="true" /> : <Icone size={20} aria-hidden="true" />}
                                </button>
                                <span className="wk-road__label hidden sm:line-clamp-2" aria-hidden="true">
                                    {roteiro.titulo}
                                </span>
                                {badge && (
                                    <span
                                        className="mt-1 hidden sm:inline-block rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-bold text-white whitespace-nowrap"
                                        aria-hidden="true"
                                    >
                                        {badge}
                                    </span>
                                )}
                            </li>
                            {i < total - 1 && (
                                <li className="wk-road__link" data-done={feito ? 'true' : 'false'} aria-hidden="true" style={{ '--i': i } as CSSProperties}>
                                    <svg viewBox="0 0 100 24" preserveAspectRatio="none">
                                        <path className="base" d="M0 12 C 25 2, 75 22, 100 12" />
                                        {feito && <path className="fill" pathLength={100} d="M0 12 C 25 2, 75 22, 100 12" />}
                                    </svg>
                                    <span className="wk-road__arrow"><ChevronRight size={14} strokeWidth={3} /></span>
                                </li>
                            )}
                        </Fragment>
                    );
                })}
            </ol>

            {atual ? (
                <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-black/15 bg-[var(--rm-tint)] px-3.5 py-2.5">
                    <p className="min-w-0 text-sm">
                        <span className="block text-[11px] font-black uppercase tracking-wide text-slate-600">
                            Próximo objetivo ({concluidos + 1}/{total})
                        </span>
                        <span className="block break-words font-bold text-slate-950">{atual.titulo}</span>
                    </p>
                    <Button
                        className="min-h-11 shrink-0 whitespace-nowrap md:min-h-0"
                        variant={papel === 'freela' ? 'primary' : 'dark'}
                        size="sm"
                        iconRight={<ArrowRight size={16} aria-hidden="true" />}
                        onClick={() => iniciar(atual.id, 'checklist')}
                    >
                        Me mostre
                    </Button>
                </div>
            ) : (
                <div className="mt-4 flex items-center gap-2 rounded-xl border-2 border-black bg-emerald-50 px-3.5 py-2.5 text-sm font-bold text-emerald-950">
                    <Trophy size={18} className="shrink-0 text-emerald-600" aria-hidden="true" />
                    <span>Parabéns! Todos os objetivos iniciais da sua operação foram concluídos.</span>
                </div>
            )}
        </Card>
    );
}

export default GuideChecklist;
