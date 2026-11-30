import { useState } from 'react';

export interface DonutSlice {
    label: string;
    value: number;
    color: string;
}

export function DonutChart({
    title,
    subtitle,
    slices,
    centerLabel,
}: {
    title: string;
    subtitle?: string;
    slices: DonutSlice[];
    centerLabel: string;
}) {
    const [hovered, setHovered] = useState<number | null>(null);
    const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0);
    const radius = 56;
    const stroke = 20;
    const circumference = 2 * Math.PI * radius;

    let cumulative = 0;
    const segments = slices.map((s, idx) => {
        const val = Math.max(0, s.value);
        const fraction = total > 0 ? val / total : 0;
        const dash = fraction * circumference;
        const offset = circumference - cumulative * circumference;
        cumulative += fraction;
        return { ...s, idx, val, fraction, dash, offset };
    });

    const activeSlice = hovered !== null ? segments[hovered] : null;

    return (
        <div className="rounded-2xl border-2 border-black bg-white p-5 shadow-brutal flex flex-col">
            <div className="mb-4">
                <h3 className="text-base font-black tracking-tight text-slate-950">{title}</h3>
                {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-5 flex-1">
                <div className="relative w-36 h-36 shrink-0 flex items-center justify-center">
                    <svg viewBox="0 0 150 150" className="w-full h-full -rotate-90" role="img" aria-label={title}>
                        <circle
                            cx="75"
                            cy="75"
                            r={radius}
                            fill="transparent"
                            stroke="#E2E8F0"
                            strokeWidth={stroke}
                        />
                        {total > 0 && segments.map(seg => (
                            seg.val > 0 ? (
                                <circle
                                    key={seg.label}
                                    cx="75"
                                    cy="75"
                                    r={radius}
                                    fill="transparent"
                                    stroke={seg.color}
                                    strokeWidth={hovered === seg.idx ? stroke + 4 : stroke}
                                    strokeDasharray={`${seg.dash} ${circumference - seg.dash}`}
                                    strokeDashoffset={seg.offset}
                                    className="transition-all duration-200 cursor-pointer"
                                    onMouseEnter={() => setHovered(seg.idx)}
                                    onMouseLeave={() => setHovered(null)}
                                />
                            ) : null
                        ))}
                    </svg>
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-4">
                        <span className="text-2xl font-black text-slate-950 leading-none">
                            {activeSlice ? activeSlice.val : total}
                        </span>
                        <span className="text-[11px] font-bold text-slate-500 mt-1 truncate max-w-[92px]">
                            {activeSlice ? activeSlice.label : centerLabel}
                        </span>
                    </div>
                </div>

                <ul className="w-full space-y-2 text-xs">
                    {segments.map(seg => {
                        const pct = total > 0 ? Math.round(seg.fraction * 100) : 0;
                        return (
                            <li
                                key={seg.label}
                                onMouseEnter={() => setHovered(seg.idx)}
                                onMouseLeave={() => setHovered(null)}
                                className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 transition-colors cursor-default ${
                                    hovered === seg.idx ? 'bg-slate-100' : ''
                                }`}
                            >
                                <span className="flex items-center gap-2 min-w-0">
                                    <span
                                        className="h-3 w-3 shrink-0 rounded-sm border border-black"
                                        style={{ backgroundColor: seg.color }}
                                    />
                                    <span className="font-bold text-slate-800 truncate">{seg.label}</span>
                                </span>
                                <span className="font-black text-slate-950 whitespace-nowrap">
                                    {seg.val} <span className="text-slate-500 font-semibold">({pct}%)</span>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            </div>
        </div>
    );
}

export interface BarSeriesPoint {
    label: string;
    primary: number;
    secondary?: number;
}

export function BarTimelineChart({
    title,
    subtitle,
    data,
    primaryLabel,
    primaryColor,
    secondaryLabel,
    secondaryColor,
}: {
    title: string;
    subtitle?: string;
    data: BarSeriesPoint[];
    primaryLabel: string;
    primaryColor: string;
    secondaryLabel?: string;
    secondaryColor?: string;
}) {
    const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
    const maxVal = Math.max(
        1,
        ...data.map(d => Math.max(d.primary, d.secondary ?? 0)),
    );

    return (
        <div className="rounded-2xl border-2 border-black bg-white p-5 shadow-brutal">
            <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
                <div>
                    <h3 className="text-base font-black tracking-tight text-slate-950">{title}</h3>
                    {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs font-bold">
                    <span className="flex items-center gap-1.5 text-slate-800">
                        <span className="h-3 w-3 rounded-sm border border-black" style={{ backgroundColor: primaryColor }} />
                        {primaryLabel}
                    </span>
                    {secondaryLabel && secondaryColor && (
                        <span className="flex items-center gap-1.5 text-slate-800">
                            <span className="h-3 w-3 rounded-sm border border-black" style={{ backgroundColor: secondaryColor }} />
                            {secondaryLabel}
                        </span>
                    )}
                </div>
            </div>

            <div className="grid gap-1.5 items-end h-44 pt-4" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
                {data.map((pt, idx) => {
                    const h1 = pt.primary > 0 ? Math.max(8, Math.round((pt.primary / maxVal) * 100)) : 2;
                    const h2 = pt.secondary !== undefined
                        ? (pt.secondary > 0 ? Math.max(8, Math.round((pt.secondary / maxVal) * 100)) : 2)
                        : null;
                    const isHover = hoveredIdx === idx;
                    return (
                        <div
                            key={pt.label}
                            onMouseEnter={() => setHoveredIdx(idx)}
                            onMouseLeave={() => setHoveredIdx(null)}
                            className="relative flex flex-col items-center h-full justify-end group"
                        >
                            {isHover && (
                                <div className="absolute -top-9 z-10 whitespace-nowrap rounded-lg border-2 border-black bg-slate-950 px-2 py-1 text-[11px] font-bold text-white shadow-brutal-xs">
                                    {pt.label}: {pt.primary} {primaryLabel.toLowerCase()}
                                    {pt.secondary !== undefined && secondaryLabel ? ` · ${pt.secondary} ${secondaryLabel.toLowerCase()}` : ''}
                                </div>
                            )}
                            <div className="w-full flex items-end justify-center gap-0.5 h-32 px-0.5">
                                <div
                                    className="flex-1 rounded-t-md border border-black/80 transition-all"
                                    style={{
                                        height: `${h1}%`,
                                        backgroundColor: primaryColor,
                                        opacity: pt.primary > 0 ? 1 : 0.18,
                                    }}
                                />
                                {h2 !== null && secondaryColor && (
                                    <div
                                        className="flex-1 rounded-t-md border border-black/80 transition-all"
                                        style={{
                                            height: `${h2}%`,
                                            backgroundColor: secondaryColor,
                                            opacity: (pt.secondary ?? 0) > 0 ? 1 : 0.18,
                                        }}
                                    />
                                )}
                            </div>
                            <span className="mt-2 text-[10px] font-bold text-slate-500 truncate max-w-full">
                                {pt.label}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

export function ProgressRow({
    label,
    value,
    max,
    hint,
    colorClass = 'bg-emerald-600',
}: {
    label: string;
    value: number;
    max: number;
    hint?: string;
    colorClass?: string;
}) {
    const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
    return (
        <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-bold text-slate-800 truncate">{label}</span>
                <span className="font-black text-slate-950 whitespace-nowrap">
                    {value} {hint ? <span className="font-semibold text-slate-500">({hint})</span> : null}
                </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-slate-100 border border-slate-300 overflow-hidden">
                <div className={`h-full rounded-full ${colorClass}`} style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}
