interface PageLoadingProps {
    /** Quantidade de linhas do esqueleto (default: 4). */
    rows?: number;
    label?: string;
}

/**
 * Loading consistente (tour P1-12): esqueleto pulsante no lugar das
 * areas em branco temporarias que varias telas mostravam ao carregar.
 */
export function PageLoading({ rows = 4, label = 'Carregando...' }: PageLoadingProps) {
    return (
        <div className="animate-pulse space-y-3 py-4" role="status" aria-label={label}>
            <div className="h-5 w-48 rounded bg-[var(--bg-glass)]" />
            {Array.from({ length: rows }).map((_, i) => (
                <div
                    key={i}
                    className="h-14 rounded-xl bg-[var(--bg-glass)]"
                    style={{ opacity: 1 - i * 0.15 }}
                />
            ))}
            <span className="sr-only">{label}</span>
        </div>
    );
}
