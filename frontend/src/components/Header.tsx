'use client';

import { useRouter, usePathname } from 'next/navigation';
import { SunIcon, MoonIcon, PauseIcon, PlayIcon } from '@heroicons/react/24/outline';
import { useTheme } from '@/contexts/ThemeContext';
import { useMotion } from '@/contexts/MotionContext';

export function Header() {
    const router = useRouter();
    const pathname = usePathname();
    const isHome = pathname === '/';
    const { resolvedTheme, setTheme } = useTheme();
    const { motionOn, toggleMotion } = useMotion();
    const isDark = resolvedTheme === 'dark';

    return (
        <header className="flex items-center justify-between mb-8">
            <div className="flex items-center gap-4">
                {/* Botão Voltar */}
                {!isHome && (
                    <button
                        onClick={() => router.back()}
                        className="p-2 rounded-lg hover:bg-[var(--surface-3)] transition-colors"
                        title="Voltar"
                    >
                        <svg className="w-5 h-5 text-[var(--text-secondary)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M19 12H5M12 19l-7-7 7-7" />
                        </svg>
                    </button>
                )}

                {/* Busca */}
                <div className="relative">
                    <input
                        type="text"
                        placeholder="Buscar..."
                        className="input w-80 !pl-10"
                    />
                    <svg
                        className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                    >
                        <circle cx="11" cy="11" r="8" />
                        <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                </div>
            </div>

            {/* Controles do redesign: pausar movimento + tema claro/escuro */}
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={toggleMotion}
                    aria-pressed={!motionOn}
                    title={motionOn ? 'Pausar as animações da interface' : 'Retomar as animações da interface'}
                    className="header-action-btn"
                >
                    {motionOn ? <PauseIcon /> : <PlayIcon />}
                    <span className="hidden md:inline">{motionOn ? 'Pausar movimento' : 'Retomar movimento'}</span>
                </button>
                <button
                    type="button"
                    onClick={() => setTheme(isDark ? 'light' : 'dark')}
                    aria-pressed={isDark}
                    title={isDark ? 'Mudar para o tema claro' : 'Mudar para o tema escuro'}
                    className="header-action-btn header-icon-btn"
                >
                    {isDark ? <SunIcon /> : <MoonIcon />}
                </button>
            </div>
        </header>
    );
}
