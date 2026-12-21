'use client';

import { useState, useEffect } from 'react';
import { Header } from '@/components/Header';
import { adminService, AdminLog } from '@/lib/admin';

const levelStyles: Record<string, string> = {
    error: 'bg-red-500/10 text-red-400 border-red-500/20',
    warn: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20',
    info: 'bg-blue-500/10 text-blue-400 border-blue-500/20',
    debug: 'bg-gray-500/10 text-gray-400 border-gray-500/20',
};

export default function AdminLogsPage() {
    const [logs, setLogs] = useState<AdminLog[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        fetchLogs();
    }, []);

    const fetchLogs = async () => {
        try {
            setLoading(true);
            setError(null);
            const data = await adminService.getLogs();
            setLogs(Array.isArray(data) ? data : []);
        } catch (err) {
            console.error('Erro ao carregar logs do servidor', err);
            setError('Não foi possível carregar os logs do servidor.');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="animate-fadeIn space-y-6 p-6 text-[var(--text-primary)]">
            <Header />

            <div className="flex items-center justify-between border-b border-[var(--border-color)] pb-6">
                <div>
                    <h1 className="text-2xl font-bold flex items-center gap-2">
                        <span>📜</span> Logs do Servidor
                    </h1>
                    <p className="text-sm text-[var(--text-muted)] mt-1">
                        Eventos recentes registrados pelo backend.
                    </p>
                </div>
                <button onClick={fetchLogs} className="btn btn-secondary text-sm" disabled={loading}>
                    {loading ? 'Atualizando...' : 'Atualizar'}
                </button>
            </div>

            {loading ? (
                <div className="py-16 text-center text-[var(--text-muted)] animate-pulse">
                    Carregando logs...
                </div>
            ) : error ? (
                <div className="glass-card p-8 text-center">
                    <p className="text-red-400 font-medium">{error}</p>
                    <p className="text-sm text-[var(--text-muted)] mt-2">
                        Verifique se o backend está no ar e tente novamente.
                    </p>
                </div>
            ) : logs.length === 0 ? (
                <div className="glass-card p-8 text-center">
                    <p className="font-medium">Nenhum log disponível no momento.</p>
                    <p className="text-sm text-[var(--text-muted)] mt-2">
                        O servidor ainda não expõe um stream de logs — quando houver registros,
                        eles aparecerão aqui.
                    </p>
                </div>
            ) : (
                <div className="glass-card overflow-hidden">
                    <table className="w-full">
                        <thead className="bg-black/20">
                            <tr>
                                <th className="px-6 py-3 text-left text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-wider">Horário</th>
                                <th className="px-6 py-3 text-left text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-wider">Nível</th>
                                <th className="px-6 py-3 text-left text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-wider">Contexto</th>
                                <th className="px-6 py-3 text-left text-[10px] font-bold text-[var(--text-muted)] uppercase tracking-wider">Mensagem</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                            {logs.map((log, i) => (
                                <tr key={i} className="hover:bg-white/[0.02] transition-colors">
                                    <td className="px-6 py-3 text-xs text-[var(--text-muted)] whitespace-nowrap">
                                        {new Date(log.timestamp).toLocaleString('pt-BR')}
                                    </td>
                                    <td className="px-6 py-3">
                                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-widest border ${levelStyles[log.level] || levelStyles.info}`}>
                                            {log.level}
                                        </span>
                                    </td>
                                    <td className="px-6 py-3 text-xs text-[var(--text-secondary)]">
                                        {log.context || '—'}
                                    </td>
                                    <td className="px-6 py-3 text-sm text-[var(--text-secondary)]">
                                        {log.message}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
