'use client';

import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';

export function Header() {
    const router = useRouter();
    const pathname = usePathname();
    const isHome = pathname === '/';

    return (
        <header className="flex items-center justify-between mb-8">
            <div className="flex items-center gap-4">
                {/* Botão Voltar */}
                {!isHome && (
                    <button
                        onClick={() => router.back()}
                        className="p-2 rounded-lg hover:bg-[var(--bg-glass)] transition-colors"
                        title="Voltar"
                    >
                        <svg className="w-5 h-5 text-[var(--text-secondary)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M19 12H5M12 19l-7-7 7-7" />
                        </svg>
                    </button>
                )}

                {/* Tour P1-9: a "busca global" deste cabecalho era um input
                    MORTO (sem estado, sem acao) que duplicava a busca real
                    das telas de lista (ex.: Clientes). Removida — a busca que
                    funciona e a de cada tela. */}
            </div>
        </header>
    );
}
