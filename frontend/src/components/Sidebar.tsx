'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';

// Nav items with icon paths
const navItems = [
    { href: '/', label: 'Dashboard', icon: '/icons/sidebar/dashboard.png' },
    { href: '/campaigns', label: 'Campanhas', icon: '/icons/sidebar/campaigns.png' },
    { href: '/flows', label: 'Fluxos', icon: '/icons/sidebar/flows.png' },
    { href: '/chips', label: 'Chips (Painel)', icon: '/icons/sidebar/chips.png' },
    { href: '/farm', label: 'Farm (Estoque)', icon: '/icons/sidebar/chips.png' },
    { href: '/templates', label: 'Templates', icon: '/icons/sidebar/templates.png' },
    { href: '/templates-meta', label: 'Templates Meta', icon: '/icons/sidebar/templates_meta.png' },
    { href: '/contatos', label: 'Contatos', icon: '/icons/sidebar/contacts.png' },
    { href: '/inbox', label: 'Inbox (Conversas)', icon: '/icons/sidebar/contacts.png' },
    { href: '/proxies', label: 'Proxies', icon: '/icons/sidebar/proxies.png' },
    { href: '/ai-spinner', label: 'AI Spinner', icon: '/icons/sidebar/ai_spinner.png', ai: true },
    { href: '/antiban', label: 'Anti-Ban', icon: '/icons/sidebar/dashboard.png' },
    { href: '/warmup', label: 'Warm-up', icon: '/icons/sidebar/warmup.png' },
    { href: '/agentes', label: 'Agentes', icon: '/icons/sidebar/warmup.png', ai: true },
    { href: '/analytics', label: 'Analytics', icon: '/icons/sidebar/analytics.png' },
    { href: '/configuracoes', label: 'Configurações', icon: '/icons/sidebar/settings.png' },
];


export function Sidebar() {
    const pathname = usePathname();
    const { user } = useAuth();
    const isSuperAdmin = user?.role === 'super_admin';

    // Se o usuário não estiver carregado ainda, não mostrar nada ou mostrar links padrão
    // O navItems já está definido fora.

    return (
        <aside className="sidebar flex flex-col h-full">
            <div className="sidebar-brand h-[80px] flex items-center px-5 border-b border-[var(--border-color)] shrink-0 bg-transparent overflow-hidden">
                <Link href="/" className="flex items-center gap-3 group" aria-label="WhatSaas — Multiverso">
                    {/* Marca do redesign: quadrado verde em gradiente com o glifo do WhatsApp.
                        Substitui o /logo.png antigo — o que também resolve o tour P2-14
                        (logo com scale forcado cortado na area da marca): nao ha mais
                        imagem dimensionada na marra, a marca e vetorial e cabe na area. */}
                    <div className="logo-mark">
                        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.9 9.9 0 0 0 4.79 1.22h.01c5.46 0 9.9-4.45 9.9-9.91A9.87 9.87 0 0 0 12.04 2m0 18.13h-.01a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.2 8.2 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24a8.2 8.2 0 0 1 8.24 8.25c0 4.54-3.7 8.23-8.24 8.23m4.52-6.16c-.25-.13-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.16.24-.64.8-.78.97-.14.16-.29.18-.54.06-.25-.13-1.05-.38-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.01-.38.11-.51.11-.11.25-.29.37-.43.12-.15.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.13-.56-1.35-.77-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.13.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.6.19 1.13.16 1.56.1.48-.07 1.47-.6 1.81-1.18.35-.58.35-1.07.25-1.18-.1-.1-.23-.16-.48-.29" />
                        </svg>
                    </div>
                    <div className="brand-text flex flex-col leading-tight">
                        <span className="text-[1.02rem] font-extrabold text-[var(--text-primary)]">WhatSaas</span>
                        <span className="text-[0.7rem] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">Multiverso</span>
                    </div>
                </Link>
            </div>

            <nav className="sidebar-nav flex-1 overflow-y-auto py-4 space-y-1 px-3">
                {navItems.map((item) => {
                    // Item ativo (tour P2-15): corresponde tambem as sub-rotas
                    // (ex.: /flows/123 destaca Fluxos); a raiz '/' e exata.
                    const isActive =
                        item.href === '/'
                            ? pathname === '/'
                            : pathname === item.href ||
                              pathname.startsWith(item.href + '/');

                    return (
                        <Link
                            key={item.href}
                            href={item.href}
                            className={`nav-item ${isActive ? 'active' : ''} flex items-center gap-3 transition-colors`}
                        >
                            <img
                                src={item.icon}
                                alt={item.label}
                                className="w-6 h-6 object-contain"
                            />
                            <span className="text-sm font-medium">{item.label}</span>
                            {'ai' in item && item.ai && <span className="nav-ai-pill">IA</span>}
                        </Link>
                    );
                })}

                {/* Área de Super Admin */}
                {isSuperAdmin && (
                    <div className="mt-6 pt-4 border-t border-[var(--border-color)]">
                        <p className="px-4 text-xs font-bold text-[var(--ai)] uppercase tracking-widest mb-3">
                            Super Admin
                        </p>
                        <Link
                            href="/admin/dashboard"
                            className={`nav-item ${pathname === '/admin/dashboard' ? 'active' : ''} flex items-center gap-3 transition-colors group`}
                        >
                            <span className="text-[var(--text-muted)] group-hover:text-[var(--primary)] transition-colors">📊</span>
                            {/* Tour P1-9: nao e "Dashboard" — esse nome e da tela
                                inicial do tenant. Esta e a visao global da plataforma. */}
                            <span className="font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] transition-colors">Visão Global</span>
                        </Link>
                        
                        <Link
                            href="/planos"
                            className={`nav-item ${pathname === '/planos' ? 'active' : ''} flex items-center gap-3 transition-all duration-300 group mt-2 bg-[var(--brand-soft)] hover:opacity-90 rounded-xl px-4 py-2`}
                            style={{ border: '1px solid color-mix(in srgb, var(--brand) 35%, transparent)' }}
                        >
                            <span className="group-hover:scale-110 transition-transform">💎</span>
                            <span className="font-bold text-[var(--brand-deep)]">Meu Plano</span>
                        </Link>
                        <Link
                            href="/admin/tenants"
                            className={`nav-item ${pathname === '/admin/tenants' ? 'active' : ''} flex items-center gap-3 transition-colors group`}
                        >
                            <div className="w-6 h-6 flex items-center justify-center bg-[var(--brand-soft)] rounded-md text-[var(--brand-deep)]">
                                🏢
                            </div>
                            <span className="text-sm font-medium">Clientes</span>
                        </Link>
                        <Link
                            href="/admin/logs"
                            className={`nav-item ${pathname === '/admin/logs' ? 'active' : ''} flex items-center gap-3 transition-colors group`}
                        >
                            <div className="w-6 h-6 flex items-center justify-center bg-[var(--amber-soft)] rounded-md text-[var(--amber-text)]">
                                📜
                            </div>
                            <span className="text-sm font-medium">Logs do Servidor</span>
                        </Link>
                        <Link
                            href="/admin/apis"
                            className={`nav-item ${pathname === '/admin/apis' ? 'active' : ''} flex items-center gap-3 transition-colors group`}
                        >
                            <div className="w-6 h-6 flex items-center justify-center bg-[var(--ai-soft)] rounded-md text-[var(--ai)]">
                                🔌
                            </div>
                            <span className="text-sm font-medium">APIs e Integrações</span>
                        </Link>
                        <a
                            href={process.env.NEXT_PUBLIC_API_URL ? `${process.env.NEXT_PUBLIC_API_URL}/queues` : 'http://localhost:3333/api/v1/queues'}
                            target="_blank"
                            rel="noreferrer"
                            className="nav-item flex items-center gap-3 transition-colors group"
                        >
                            <div className="w-6 h-6 flex items-center justify-center bg-[var(--danger-soft)] rounded-md text-[var(--danger-text)]">
                                📊
                            </div>
                            <span className="text-sm font-medium flex items-center gap-1">
                                Filas BullMQ
                                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
                            </span>
                        </a>
                        <Link
                            href="/admin/ai-agent"
                            className={`nav-item ${pathname === '/admin/ai-agent' ? 'active' : ''} flex items-center gap-3 transition-colors group`}
                        >
                            <div className="w-6 h-6 flex items-center justify-center bg-[var(--ai-soft)] rounded-md text-[var(--ai)]">
                                🧠
                            </div>
                            <span className="text-sm font-medium">Config. Globais SA</span>
                        </Link>
                    </div>
                )}
            </nav>

            <div className="px-4 py-4 border-t border-[var(--border-color)]">
                <div className="glass-card p-4">
                    <UserSection />
                </div>
            </div>
        </aside>
    );
}


function UserSection() {
    const { user, logout } = useAuth();

    return (
        <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
                <div
                    className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold"
                    style={{ background: 'linear-gradient(135deg, var(--ai), #4f8ef7)' }}
                >
                    {user?.name?.charAt(0).toUpperCase() || 'U'}
                </div>
                <div>
                    <p className="text-sm font-medium text-[var(--text-primary)]">{user?.name || 'Usuário'}</p>
                    <p className="text-xs text-[var(--text-muted)]">{user?.email || 'email@exemplo.com'}</p>
                </div>
            </div>
            <button
                onClick={logout}
                className="p-2 rounded-lg hover:bg-[var(--surface-3)] transition-colors"
                title="Sair"
            >
                <svg className="w-5 h-5 text-[var(--text-muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16,17 21,12 16,7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
            </button>
        </div>
    );
}
