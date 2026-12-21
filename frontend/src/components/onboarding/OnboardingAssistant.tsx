'use client';

import { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';

const TUTORIAL_MESSAGES: Record<string, string> = {
    '/': 'Olá! 👋 Este é o seu Dashboard. Aqui você monitora o resumo da sua operação, chips ativos e performance geral.',
    '/campaigns': '🚀 Pronto para decolar? Aqui você cria e gerencia suas campanhas de disparo em massa. Não esqueça de configurar o Anti-Ban!',
    '/campaigns/new': 'Lembre-se de usar variações de mensagem e delays seguros para proteger seus chips!',
    '/flows': 'Crie fluxos de conversa inteligentes aqui. Use o editor visual para conectar blocos de mensagem e IA.',
    '/chips': 'Gerencie seus números de WhatsApp. Mantenha o Health Score alto para evitar banimentos.',
    '/antiban': '🛡️ Área Crítica! Monitore a saúde dos seus chips e veja alertas de bloqueio em tempo real.',
    '/configuracoes': 'Configure suas chaves de API (OpenAI, Evolution) e preferências da conta aqui.',
    '/templates-meta': 'Gerencie seus templates oficiais do WhatsApp Business API (WABA) aqui.',
    '/warmup': 'Acompanhe o processo de aquecimento dos seus chips novos para garantir longevidade.',
    '/inbox': '💬 Aqui ficam as conversas dos seus números conectados. Responda clientes sem sair do painel.',
};

const GUIDE_MUTED_KEY = 'whatsaas:ia-guide-muted';

export function OnboardingAssistant() {
    const pathname = usePathname();
    const [isOpen, setIsOpen] = useState(false);
    const [message, setMessage] = useState('');
    // Tour P2-13: o guia ABRIA SOZINHO a cada troca de tela, cobrindo o
    // conteudo. Agora: quem fecha uma vez silencia a abertura automatica
    // (localStorage) — o botao continua disponivel pra abrir quando quiser.
    const [muted, setMuted] = useState<boolean>(() => {
        if (typeof window === 'undefined') return false;
        try {
            return window.localStorage.getItem(GUIDE_MUTED_KEY) === '1';
        } catch {
            return false;
        }
    });

    useEffect(() => {
        const msg = TUTORIAL_MESSAGES[pathname];
        if (msg) {
            setMessage(msg);
            if (!muted) {
                // Auto open on route change after a small delay
                const timer = setTimeout(() => setIsOpen(true), 1500);
                return () => clearTimeout(timer);
            }
        } else {
            setIsOpen(false);
            setMessage('');
        }
    }, [pathname, muted]);

    const closeAndMute = () => {
        setIsOpen(false);
        setMuted(true);
        try {
            window.localStorage.setItem(GUIDE_MUTED_KEY, '1');
        } catch {
            /* localStorage indisponivel — so fecha desta vez */
        }
    };

    if (!message && !isOpen) return null;

    return (
        <div className="fixed bottom-6 right-6 z-[100] flex flex-col items-end gap-3 pointer-events-none">
            {/* Bubble */}
            <div
                className={`
                    transition-all duration-300 ease-in-out transform origin-bottom-right pointer-events-auto
                    bg-white/95 dark:bg-gray-900/95 backdrop-blur-md 
                    border border-purple-500/30 p-4 rounded-2xl shadow-2xl max-w-sm
                    ${isOpen ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-90 translate-y-4 pointer-events-none'}
                `}
            >
                <div className="flex justify-between items-start mb-2">
                    <span className="text-xs font-bold text-purple-500 uppercase tracking-wider">IA Guide</span>
                    <button
                        onClick={closeAndMute}
                        className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                        aria-label="Fechar guia e não abrir automaticamente"
                        title="Fechar e não abrir automaticamente"
                    >
                        ✕
                    </button>
                </div>
                <p className="text-sm text-gray-800 dark:text-gray-200 leading-relaxed font-medium">
                    {message}
                </p>
                <p className="text-[11px] text-gray-400 mt-2">
                    Ao fechar, o guia para de abrir sozinho — o botão roxo continua aqui embaixo.
                </p>

                {/* Seta da bolha */}
                <div className="absolute -bottom-2 right-6 w-4 h-4 bg-white/95 dark:bg-gray-900/95 rotate-45 border-b border-r border-purple-500/30"></div>
            </div>

            {/* Avatar Button */}
            <button
                onClick={() => setIsOpen(!isOpen)}
                className="w-14 h-14 rounded-full flex items-center justify-center bg-[var(--primary)] text-white shadow-xl shadow-purple-500/20 outline-none focus:outline-none pointer-events-auto relative group transition-all hover:scale-110 hover:shadow-purple-500/40 active:scale-95 z-[9999]"
                aria-label="Abrir guia de IA"
            >
                <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2a2 2 0 0 1 2 2c0 1.1-.9 2-2 2a2 2 0 0 1-2-2c0-1.1.9-2 2-2z"/>
                    <path d="M19 8h-2V6a2 2 0 0 0-2-2H9a2 2 0 0 0-2 2v2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2h2a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2z"/>
                    <path d="M9 13v-2"/>
                    <path d="M15 13v-2"/>
                </svg>
            </button>
        </div>
    );
}
