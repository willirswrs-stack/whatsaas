'use client';

import { usePathname } from 'next/navigation';
import { AuthProvider } from '@/contexts/AuthContext';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { MotionProvider } from '@/contexts/MotionContext';
import { LlmProvider } from '@/contexts/LlmContext';
import { Sidebar } from './Sidebar';
import { ProtectedRoute } from './ProtectedRoute';
import { ImpersonateBanner } from './ImpersonateBanner';
import { Toaster } from 'react-hot-toast';

import { OnboardingAssistant } from './onboarding/OnboardingAssistant';
import { SupportWidget } from './SupportWidget';
// AutoHealingAgent removido (tour P0-6): era o popup do agente de
// auto-cura do backend (socket /auto-healing) que abria sozinho sobre
// qualquer tela o cartão "Preciso da sua permissão / Aprovar Patch",
// cobrindo conteúdo e menu. O gateway continua existindo no backend,
// mas o frontend não escuta mais nem exibe o aviso automaticamente.

// Rotas públicas que não precisam de autenticação
const publicRoutes = ['/login', '/landing'];

// Rotas de admin onde o SupportWidget não deve aparecer
const adminRoutes = ['/admin'];

export function ClientLayout({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    // Remover trailing slash para comparação segura e verificar se começa com a rota
    const normalizedPath = pathname?.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const isPublicRoute = publicRoutes.some(route => normalizedPath === route || normalizedPath?.startsWith(route + '/'));
    const isAdminRoute = adminRoutes.some(route => normalizedPath === route || normalizedPath?.startsWith(route + '/'));

    return (
        <ThemeProvider>
            <MotionProvider>
            <Toaster position="top-right" toastOptions={{
                style: { background: 'var(--surface)', color: 'var(--text-primary)', borderRadius: '12px', border: '1px solid var(--line)', boxShadow: 'var(--shadow-lg)' }
            }} />
            <AuthProvider>
                <LlmProvider>
                    {isPublicRoute ? (
                        // Rotas públicas (login) - sem sidebar
                        <>{children}</>
                    ) : (
                        // Rotas protegidas - com sidebar
                        <ProtectedRoute>
                            <ImpersonateBanner />
                            <Sidebar />
                            <main className="main-content">{children}</main>
                            <OnboardingAssistant />
                            {!isAdminRoute && <SupportWidget />}
                        </ProtectedRoute>
                    )}
                </LlmProvider>
            </AuthProvider>
            </MotionProvider>
        </ThemeProvider>
    );
}
