import Link from 'next/link';

interface EmptyStateProps {
    /** Emoji ou glifo simples exibido acima do titulo. */
    icon?: string;
    title: string;
    description?: string;
    /** Rotulo do botao de proximo passo. */
    actionLabel?: string;
    /** Destino do botao (Link) — use este OU onAction. */
    actionHref?: string;
    /** Acao do botao (ex.: abrir modal de criacao). */
    onAction?: () => void;
}

/**
 * Estado vazio GUIADO (tour P1-7): toda tela principal, quando nao tem
 * dados, explica o que falta e oferece o proximo passo — nada de lista
 * em branco ou texto solto sem saida.
 */
export function EmptyState({
    icon = '📭',
    title,
    description,
    actionLabel,
    actionHref,
    onAction,
}: EmptyStateProps) {
    return (
        <div className="flex flex-col items-center justify-center text-center py-14 px-6">
            <div className="text-5xl mb-4" aria-hidden="true">
                {icon}
            </div>
            <h3 className="text-lg font-semibold text-[var(--text-primary)] mb-1">
                {title}
            </h3>
            {description && (
                <p className="text-sm text-[var(--text-muted)] max-w-md mb-5">
                    {description}
                </p>
            )}
            {actionLabel && actionHref && (
                <Link
                    href={actionHref}
                    className="px-4 py-2 rounded-lg bg-[var(--primary)] text-white text-sm font-medium hover:opacity-90 transition-opacity"
                >
                    {actionLabel}
                </Link>
            )}
            {actionLabel && onAction && !actionHref && (
                <button
                    onClick={onAction}
                    className="px-4 py-2 rounded-lg bg-[var(--primary)] text-white text-sm font-medium hover:opacity-90 transition-opacity"
                >
                    {actionLabel}
                </button>
            )}
        </div>
    );
}
