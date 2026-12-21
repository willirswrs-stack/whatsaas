'use client';

// Anel de saúde do redesign (gabarito: prévia aprovada 20/12/2026).
// SVG 52×52, raio 21, traço 5.5, trilho surface-3; cor do arco por limiar:
// >= 85 verde (brand) · >= 70 âmbar · < 70 vermelho (danger).
// Valor no centro e rótulo "Saúde" embaixo. Sem score, mostra "—".

const CIRCUMFERENCE = 2 * Math.PI * 21; // ≈ 131.9

export function healthColor(score: number): string {
    if (score >= 85) return 'var(--brand)';
    if (score >= 70) return 'var(--amber)';
    return 'var(--danger)';
}

export function healthLabel(score: number): string {
    if (score >= 85) return 'Excelente';
    if (score >= 70) return 'Boa';
    if (score >= 50) return 'Moderada';
    if (score >= 30) return 'Baixa';
    return 'Crítica';
}

interface HealthRingProps {
    score: number | null | undefined;
    size?: number;
    showLabel?: boolean;
}

export function HealthRing({ score, size = 52, showLabel = true }: HealthRingProps) {
    const hasScore = score !== null && score !== undefined;
    const clamped = hasScore ? Math.max(0, Math.min(100, score)) : 0;
    const offset = CIRCUMFERENCE * (1 - clamped / 100);

    return (
        <div className="flex flex-col items-center gap-0.5 shrink-0" title={hasScore ? `Saúde: ${score}% — ${healthLabel(score)}` : 'Saúde: sem dados'}>
            <div className="relative" style={{ width: size, height: size }}>
                <svg width={size} height={size} viewBox="0 0 52 52">
                    <circle
                        cx="26" cy="26" r="21" fill="none"
                        stroke="var(--surface-3)" strokeWidth="5.5"
                    />
                    {hasScore && (
                        <circle
                            cx="26" cy="26" r="21" fill="none"
                            stroke={healthColor(score)}
                            strokeWidth="5.5"
                            strokeLinecap="round"
                            strokeDasharray={CIRCUMFERENCE}
                            strokeDashoffset={offset}
                            transform="rotate(-90 26 26)"
                            style={{ transition: 'stroke-dashoffset 1.1s cubic-bezier(0.22, 1, 0.36, 1)' }}
                        />
                    )}
                </svg>
                <span
                    className="absolute inset-0 flex items-center justify-center font-extrabold text-[var(--text-primary)]"
                    style={{ fontSize: size <= 44 ? '0.62rem' : '0.72rem' }}
                >
                    {hasScore ? `${score}%` : '—'}
                </span>
            </div>
            {showLabel && (
                <span className="text-[0.68rem] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    Saúde
                </span>
            )}
        </div>
    );
}
