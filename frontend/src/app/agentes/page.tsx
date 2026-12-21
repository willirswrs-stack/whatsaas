'use client';
// NOTA: token key = 'accessToken' (ver api.ts)

import { useEffect, useState } from 'react';
import { Header } from '@/components/Header';
import {
    chipAgentService,
    ChipAgentGridRow,
    ChipAgentLogEntry,
    ChipAgentStatus,
} from '@/lib/chip-agent';
import { instancesService, Instance } from '@/lib/instances';
import { getErrorMessage } from '@/lib/auth';

function healthBadge(health: { score: number; status: string } | null) {
    if (!health) return <span className="text-xs text-gray-400">saúde: —</span>;
    const color =
        health.score >= 70
            ? 'text-emerald-400'
            : health.score >= 50
              ? 'text-yellow-400'
              : 'text-red-400';
    return (
        <span className={`text-xs font-medium ${color}`}>
            saúde: {health.score} ({health.status})
        </span>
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
                        <p className="text-sm text-gray-400">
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
                <div className="mb-6 p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm">
                    {error}
                </div>
            )}
            {successMessage && (
                <div className="mb-6 p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-emerald-400 text-sm">
                    {successMessage}
                </div>
            )}

            {isLoading ? (
                <p className="text-gray-400">Carregando...</p>
            ) : (
                <>
                    {/* Grade de números com agente */}
                    {rows.length === 0 ? (
                        <p className="text-gray-400 mb-8">
                            Nenhum número tem agente ainda. Gere a persona de um chip abaixo para começar.
                        </p>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 mb-10">
                            {rows.map((row) => (
                                <div key={row.instanceId} className="glass-card p-4 flex flex-col gap-2">
                                    <div className="flex items-start justify-between">
                                        <div>
                                            <h3 className="font-semibold">{row.persona.nome}</h3>
                                            <p className="text-xs text-gray-400">
                                                {row.instanceName} · {row.phone}
                                            </p>
                                        </div>
                                        <span
                                            className={`text-xs px-2 py-1 rounded-full ${
                                                row.active
                                                    ? 'bg-emerald-500/15 text-emerald-400'
                                                    : 'bg-gray-500/15 text-gray-400'
                                            }`}
                                        >
                                            {row.active ? 'Ativo' : 'Pausado'}
                                        </span>
                                    </div>
                                    <p className="text-sm text-gray-300">
                                        {row.persona.profissao} · {row.persona.cidade}/{row.persona.uf}
                                    </p>
                                    <div className="flex items-center gap-3 text-xs text-gray-400">
                                        <span>Dia {row.warmupDay} de aquecimento</span>
                                        <span>
                                            Hoje: {row.dailySent}/{row.dailyLimit}
                                        </span>
                                        {healthBadge(row.health)}
                                    </div>
                                    {row.lastAction && (
                                        <p className="text-xs text-gray-500 truncate">
                                            Última ação: {row.lastAction.action} — {row.lastAction.reason}
                                        </p>
                                    )}
                                    <div className="flex gap-2 mt-2">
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
                                            <p className="text-xs text-gray-400">{inst.phone}</p>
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
                                <p className="text-gray-400">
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
                                                    <span className="text-xs text-gray-400">{label}</span>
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
                                            <p className="text-xs text-gray-500">
                                                Status: {selected.active ? 'Ativo' : 'Pausado'} · Dia{' '}
                                                {selected.warmupDay} · Hoje {selected.dailySent}/
                                                {selected.dailyLimit}
                                                {selected.profile?.elevenlabsVoiceId
                                                    ? ` · Voz: ${selected.profile.elevenlabsVoiceId}`
                                                    : ' · Sem voz fixa (usa a padrão)'}
                                            </p>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="font-medium mb-3">Decisões do agente</h3>
                                        {log.length === 0 ? (
                                            <p className="text-sm text-gray-400">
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
                                                        <span className="text-gray-400">
                                                            {new Date(entry.createdAt).toLocaleString('pt-BR')}
                                                        </span>
                                                        {entry.reason && (
                                                            <p className="text-gray-400">{entry.reason}</p>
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
