'use client';
// NOTA: token key = 'accessToken' (ver api.ts)

import { useEffect, useState } from 'react';
import { Header } from '@/components/Header';
import { HealthRing } from '@/components/HealthRing';
import {
    chipAgentService,
    ChipAgentGridRow,
    ChipAgentLogEntry,
    ChipAgentStatus,
} from '@/lib/chip-agent';
import { instancesService, Instance } from '@/lib/instances';
import { getErrorMessage } from '@/lib/auth';

// Matiz própria de cada agente (rosto do robô), estável por instância
function agentHue(instanceId: string): number {
    let sum = 0;
    for (let i = 0; i < instanceId.length; i++) sum += instanceId.charCodeAt(i);
    return sum % 360;
}

function BotFace({ instanceId }: { instanceId: string }) {
    return (
        <div
            className="bot-face"
            style={{ '--bot-hue': agentHue(instanceId) } as React.CSSProperties}
            aria-hidden="true"
        >
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="M12 6V4" />
                <circle cx="12" cy="2.8" r="1" fill="currentColor" stroke="none" />
                <rect x="4" y="7" width="16" height="12" rx="3.5" />
                <circle cx="9" cy="12.5" r="1.1" fill="currentColor" stroke="none" />
                <circle cx="15" cy="12.5" r="1.1" fill="currentColor" stroke="none" />
                <path d="M9.5 16h5" />
            </svg>
        </div>
    );
}

export default function AgentesPage() {
    const [rows, setRows] = useState<ChipAgentGridRow[]>([]);
    const [instancesWithoutAgent, setInstancesWithoutAgent] = useState<Instance[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState('');
    const [successMessage, setSuccessMessage] = useState('');
    const [busyId, setBusyId] = useState<string | null>(null);
    const [agentsEnabled, setAgentsEnabled] = useState<boolean | null>(null);

    // Detalhe (seção do agente de um número)
    const [selected, setSelected] = useState<ChipAgentStatus | null>(null);
    const [log, setLog] = useState<ChipAgentLogEntry[]>([]);
    const [editForm, setEditForm] = useState({
        nome: '',
        cidade: '',
        uf: '',
        profissao: '',
        interesses: '',
        janelas: '',
    });

    const load = async () => {
        try {
            setIsLoading(true);
            const [agents, instances] = await Promise.all([
                chipAgentService.listAgents(),
                instancesService.list(),
            ]);
            setRows(agents);
            chipAgentService
                .getKillSwitch()
                .then(setAgentsEnabled)
                .catch(() => setAgentsEnabled(null));
            const withAgent = new Set(agents.map((a) => a.instanceId));
            setInstancesWithoutAgent(
                (instances || []).filter((i: Instance) => !withAgent.has(i.id)),
            );
            setError('');
        } catch (err) {
            setError(getErrorMessage(err) || 'Erro ao carregar agentes');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        load();
    }, []);

    const runAction = async (
        instanceId: string,
        action: () => Promise<unknown>,
        success: string,
    ) => {
        try {
            setBusyId(instanceId);
            await action();
            setSuccessMessage(success);
            await load();
            if (selected?.instanceId === instanceId) {
                await openDetail(instanceId);
            }
        } catch (err: any) {
            setError(
                err?.response?.data?.message ||
                    getErrorMessage(err) ||
                    'Erro ao executar ação',
            );
        } finally {
            setBusyId(null);
        }
    };

    const openDetail = async (instanceId: string) => {
        try {
            const [status, entries] = await Promise.all([
                chipAgentService.getAgent(instanceId),
                chipAgentService.getLog(instanceId),
            ]);
            setSelected(status);
            setLog(entries);
            if (status.profile) {
                setEditForm({
                    nome: status.profile.persona.nome || '',
                    cidade: status.profile.persona.cidade || '',
                    uf: status.profile.persona.uf || '',
                    profissao: status.profile.persona.profissao || '',
                    interesses: (status.profile.persona.interesses || []).join(', '),
                    janelas: (status.profile.janelasAtividade || [])
                        .map((j) => `${j.inicio}-${j.fim}`)
                        .join(', '),
                });
            }
        } catch (err) {
            setError(getErrorMessage(err) || 'Erro ao carregar o agente');
        }
    };

    const saveEdits = async () => {
        if (!selected) return;
        const janelas = editForm.janelas
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((pair) => {
                const [inicio, fim] = pair.split('-').map((s) => s.trim());
                return { inicio, fim };
            })
            .filter((j) => j.inicio && j.fim);
        await runAction(
            selected.instanceId,
            () =>
                chipAgentService.updateAgent(selected.instanceId, {
                    persona: {
                        nome: editForm.nome,
                        cidade: editForm.cidade,
                        uf: editForm.uf,
                        profissao: editForm.profissao,
                        interesses: editForm.interesses
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                    },
                    janelasAtividade: janelas,
                }),
            'Agente atualizado',
        );
    };

    return (
        <div className="animate-fadeIn">
            <Header />

            <div className="page-header">
                <div className="flex items-center gap-3">
                    <div>
                        <h1 className="page-title">Agentes por Número</h1>
                        <p className="text-sm text-[var(--text-secondary)]">
                            Um agente com persona e memória para cada chip em aquecimento
                        </p>
                    </div>
                </div>
                <div className="flex gap-2">
                    {agentsEnabled !== null && (
                        <button
                            className={agentsEnabled ? 'btn btn-secondary' : 'btn btn-success'}
                            disabled={busyId === 'kill-switch'}
                            title="Kill switch: desliga todos os agentes do tenant de uma vez (o warmup padrão continua)"
                            onClick={async () => {
                                try {
                                    setBusyId('kill-switch');
                                    await chipAgentService.setKillSwitch(!agentsEnabled);
                                    setAgentsEnabled(!agentsEnabled);
                                    setSuccessMessage(
                                        !agentsEnabled
                                            ? 'Agentes religados'
                                            : 'Kill switch acionado: agentes desligados (warmup padrão continua)',
                                    );
                                } catch (err: any) {
                                    setError(
                                        err?.response?.data?.message ||
                                            getErrorMessage(err) ||
                                            'Erro ao alternar o kill switch',
                                    );
                                } finally {
                                    setBusyId(null);
                                }
                            }}
                        >
                            {agentsEnabled
                                ? '⏻ Desligar todos os agentes'
                                : '⏻ Religar agentes'}
                        </button>
                    )}
                    <button className="btn btn-secondary" onClick={load} disabled={isLoading}>
                        Atualizar
                    </button>
                </div>
            </div>

            {error && (
                <div className="mb-6 p-4 bg-[var(--danger-soft)] rounded-lg text-[var(--danger-text)] text-sm" style={{ border: '1px solid color-mix(in srgb, var(--danger) 30%, transparent)' }}>
                    {error}
                </div>
            )}
            {successMessage && (
                <div className="mb-6 p-4 bg-[var(--brand-soft)] rounded-lg text-[var(--brand-deep)] text-sm" style={{ border: '1px solid color-mix(in srgb, var(--brand) 30%, transparent)' }}>
                    {successMessage}
                </div>
            )}

            {isLoading ? (
                <p className="text-[var(--text-secondary)]">Carregando...</p>
            ) : (
                <>
                    {/* Grade de números com agente */}
                    {rows.length === 0 ? (
                        <p className="text-[var(--text-secondary)] mb-8">
                            Nenhum número tem agente ainda. Gere a persona de um chip abaixo para começar.
                        </p>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 mb-10">
                            {rows.map((row) => (
                                <div key={row.instanceId} className="glass-card p-4 flex flex-col gap-3">
                                    {/* Persona: rosto do robô + nome + status */}
                                    <div className="flex items-start gap-3">
                                        <BotFace instanceId={row.instanceId} />
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-start justify-between gap-2">
                                                <h3 className="font-extrabold text-[0.95rem] truncate">{row.persona.nome}</h3>
                                                <span className={`status-pill ${row.active ? 'st-live' : 'st-rest'}`}>
                                                    <span className="dot" />
                                                    {row.active ? 'Ativo' : 'Pausado'}
                                                </span>
                                            </div>
                                            <p className="text-xs text-[var(--text-secondary)] truncate">
                                                {row.persona.profissao} · {row.persona.cidade}/{row.persona.uf}
                                            </p>
                                            <p className="text-[0.74rem] text-[var(--text-muted)] mono truncate">
                                                {row.instanceName} · {row.phone}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Saúde (anel) + aquecimento (barra) */}
                                    <div className="flex items-center gap-4">
                                        <HealthRing score={row.health?.score ?? null} />
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center justify-between text-xs">
                                                <span className="font-semibold text-[var(--text-secondary)]">Aquecimento</span>
                                                <span className="text-[var(--text-primary)]">
                                                    dia <b>{row.warmupDay}</b> de 30
                                                </span>
                                            </div>
                                            <div className="progress-bar mt-1.5">
                                                <div
                                                    className="progress-fill"
                                                    style={{ width: `${Math.min(100, Math.round((row.warmupDay / 30) * 100))}%` }}
                                                />
                                            </div>
                                            <p className="text-[0.74rem] text-[var(--text-muted)] mt-1.5 mono">
                                                Hoje: {row.dailySent}/{row.dailyLimit} envios
                                                {row.health ? ` · ${row.health.status}` : ' · saúde sem dados'}
                                            </p>
                                        </div>
                                    </div>

                                    {row.lastAction && (
                                        <p className="text-xs text-[var(--text-muted)] truncate">
                                            Última ação: {row.lastAction.action} — {row.lastAction.reason}
                                        </p>
                                    )}
                                    <div className="flex gap-2 mt-auto">
                                        <button
                                            className="btn btn-secondary btn-sm"
                                            onClick={() => openDetail(row.instanceId)}
                                        >
                                            Detalhes
                                        </button>
                                        {row.active ? (
                                            <button
                                                className="btn btn-secondary btn-sm"
                                                disabled={busyId === row.instanceId}
                                                onClick={() =>
                                                    runAction(
                                                        row.instanceId,
                                                        () => chipAgentService.deactivate(row.instanceId),
                                                        'Agente pausado',
                                                    )
                                                }
                                            >
                                                Pausar
                                            </button>
                                        ) : (
                                            <button
                                                className="btn btn-success btn-sm"
                                                disabled={busyId === row.instanceId}
                                                onClick={() =>
                                                    runAction(
                                                        row.instanceId,
                                                        () => chipAgentService.activate(row.instanceId),
                                                        'Agente ativado',
                                                    )
                                                }
                                            >
                                                Ativar
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* Números sem agente */}
                    {instancesWithoutAgent.length > 0 && (
                        <div className="mb-10">
                            <h2 className="text-lg font-semibold mb-3">Números sem agente</h2>
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                                {instancesWithoutAgent.map((inst) => (
                                    <div key={inst.id} className="glass-card p-4 flex items-center justify-between">
                                        <div>
                                            <p className="font-medium">{inst.instanceName}</p>
                                            <p className="text-xs text-[var(--text-secondary)] mono">{inst.phone}</p>
                                        </div>
                                        <button
                                            className="btn btn-success btn-sm"
                                            disabled={busyId === inst.id}
                                            onClick={() =>
                                                runAction(
                                                    inst.id,
                                                    () => chipAgentService.generatePersona(inst.id),
                                                    'Persona gerada — confira e ative o agente',
                                                )
                                            }
                                        >
                                            Gerar persona
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Detalhe do agente selecionado */}
                    {selected && (
                        <div className="glass-card p-5">
                            <div className="flex items-start justify-between mb-4">
                                <h2 className="text-lg font-semibold">
                                    Agente do número — {selected.instanceName}
                                </h2>
                                <button
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => setSelected(null)}
                                >
                                    Fechar
                                </button>
                            </div>

                            {!selected.hasAgent ? (
                                <p className="text-[var(--text-secondary)]">
                                    Este número ainda não tem agente. Use “Gerar persona” na lista acima.
                                </p>
                            ) : (
                                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                                    <div>
                                        <h3 className="font-medium mb-3">Persona (editável)</h3>
                                        <div className="space-y-3">
                                            {(
                                                [
                                                    ['nome', 'Nome'],
                                                    ['cidade', 'Cidade'],
                                                    ['uf', 'UF'],
                                                    ['profissao', 'Profissão'],
                                                    ['interesses', 'Interesses (separados por vírgula)'],
                                                    ['janelas', 'Janelas de atividade (ex: 07:00-09:00, 19:00-22:30)'],
                                                ] as const
                                            ).map(([field, label]) => (
                                                <label key={field} className="block">
                                                    <span className="text-xs text-[var(--text-secondary)]">{label}</span>
                                                    <input
                                                        className="input w-full mt-1"
                                                        value={editForm[field]}
                                                        onChange={(e) =>
                                                            setEditForm({
                                                                ...editForm,
                                                                [field]: e.target.value,
                                                            })
                                                        }
                                                    />
                                                </label>
                                            ))}
                                            <div className="flex gap-2 pt-2">
                                                <button
                                                    className="btn btn-success btn-sm"
                                                    disabled={busyId === selected.instanceId}
                                                    onClick={saveEdits}
                                                >
                                                    Salvar alterações
                                                </button>
                                                {selected.active ? (
                                                    <button
                                                        className="btn btn-secondary btn-sm"
                                                        disabled={busyId === selected.instanceId}
                                                        onClick={() =>
                                                            runAction(
                                                                selected.instanceId,
                                                                () => chipAgentService.deactivate(selected.instanceId),
                                                                'Agente pausado',
                                                            )
                                                        }
                                                    >
                                                        Pausar agente
                                                    </button>
                                                ) : (
                                                    <button
                                                        className="btn btn-success btn-sm"
                                                        disabled={busyId === selected.instanceId}
                                                        onClick={() =>
                                                            runAction(
                                                                selected.instanceId,
                                                                () => chipAgentService.activate(selected.instanceId),
                                                                'Agente ativado',
                                                            )
                                                        }
                                                    >
                                                        Ativar agente
                                                    </button>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-2 pt-2">
                                                <p className="text-xs text-[var(--text-muted)]">
                                                    Status: {selected.active ? 'Ativo' : 'Pausado'} · Dia{' '}
                                                    {selected.warmupDay} · Hoje{' '}
                                                    <span className="mono">{selected.dailySent}/{selected.dailyLimit}</span>
                                                </p>
                                                {selected.profile?.elevenlabsVoiceId ? (
                                                    <span className="tag tag-voice">
                                                        <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                                            <path d="M12 2c1.1 0 2 .9 2 2v8c0 1.1-.9 2-2 2s-2-.9-2-2V4c0-1.1.9-2 2-2zm7 9c0 3.87-3.13 7-7 7s-7-3.13-7-7H3c0 4.53 3.32 8.36 7.57 8.93V22h2.86v-3.07c4.25-.57 7.57-4.4 7.57-8.93h-2z" />
                                                        </svg>
                                                        Voz: {selected.profile.elevenlabsVoiceId}
                                                    </span>
                                                ) : (
                                                    <span className="tag">Sem voz fixa (usa a padrão)</span>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="font-medium mb-3">Decisões do agente</h3>
                                        {log.length === 0 ? (
                                            <p className="text-sm text-[var(--text-secondary)]">
                                                Nenhuma decisão registrada ainda.
                                            </p>
                                        ) : (
                                            <ul className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                                                {log.map((entry) => (
                                                    <li
                                                        key={entry.id}
                                                        className="text-sm border-b border-[var(--border-color)] pb-2"
                                                    >
                                                        <span className="font-medium">{entry.action}</span>{' '}
                                                        <span className="mono text-xs text-[var(--text-muted)]">
                                                            {new Date(entry.createdAt).toLocaleString('pt-BR')}
                                                        </span>
                                                        {entry.reason && (
                                                            <p className="text-[var(--text-secondary)]">{entry.reason}</p>
                                                        )}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
