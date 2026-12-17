'use client';

import { useState } from 'react';

// Rounds the top of the scale up to 1, 2 or 5 times a power of ten
function roundUp(value: number) {
    const power = 10 ** Math.floor(Math.log10(value));
    return ([1, 2, 5, 10].find((n) => n * power >= value) ?? 10) * power;
}

export function BarChart({
    title,
    points,
    format,
    tone = 'bg-brand-bar',
}: {
    title: string;
    points: { label: string; value: number }[];
    format: (value: number) => string;
    tone?: string;
}) {
    const [active, setActive] = useState<number | null>(null);
    const highest = Math.max(0, ...points.map((p) => p.value));
    const top = highest > 0 ? roundUp(highest) : 1;
    const shown = active === null ? null : points[active];

    return (
        <figure className="panel p-4">
            <figcaption className="flex items-baseline justify-between gap-3 text-sm">
                <span className="font-semibold">{title}</span>
                <span className="truncate text-xs text-muted">
                    {shown && (
                        <>
                            {shown.label}: <span className="font-semibold text-ink">{format(shown.value)}</span>
                        </>
                    )}
                </span>
            </figcaption>
            <div className="mt-4 border-t border-line">
                <span className="block h-4 text-[11px] leading-4 text-muted">{highest > 0 && format(top)}</span>
            </div>
            <div
                className="-mt-4 flex h-32 border-b border-line"
                onMouseLeave={() => setActive(null)}
                role="img"
                aria-label={`${title}, highest ${format(highest)}. The table below has every value.`}
            >
                {points.map((p, i) => (
                    <div
                        key={p.label}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => setActive(i)}
                        className={`flex min-w-0 flex-1 items-end justify-center px-px ${active === i ? 'bg-soft' : ''}`}
                    >
                        {p.value > 0 && (
                            <span
                                className={`block w-full max-w-6 rounded-t ${tone}`}
                                style={{ height: `${(p.value / top) * 100}%`, minHeight: 2 }}
                            />
                        )}
                    </div>
                ))}
            </div>
            <div className="mt-1.5 flex justify-between text-[11px] text-muted">
                <span>{points[0]?.label}</span>
                <span>{points[points.length - 1]?.label}</span>
            </div>
        </figure>
    );
}
