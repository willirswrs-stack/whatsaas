import api from './api';

// Tipos da camada de agente por número (backend: /chip-agent)

export interface ChipAgentPersona {
    nome: string;
    idade: number;
    cidade: string;
    uf: string;
    profissao: string;
    interesses: string[];
    tomEscrita: {
        formalidade: 'formal' | 'informal';
        girias: boolean;
        emoji: 'nunca' | 'as_vezes' | 'frequente';
    };
}

export interface ChipAgentActivityWindow {
    inicio: string; // HH:mm
    fim: string;    // HH:mm
}

export interface ChipAgentProfile {
    id: string;
    instanceId: string;
    persona: ChipAgentPersona;
    elevenlabsVoiceId: string | null;
    janelasAtividade: ChipAgentActivityWindow[];
    timezone: string;
    active: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface ChipAgentLastAction {
    action: string;
    reason: string | null;
    at: string;
}

export interface ChipAgentStatus {
    instanceId: string;
    instanceName: string;
    phone: string;
    status: string;
    hasAgent: boolean;
    active: boolean;
    profile: ChipAgentProfile | null;
    warmupDay: number;
    dailySent: number;
    dailyLimit: number;
    lastAction: ChipAgentLastAction | null;
}

export interface ChipAgentGridRow {
    instanceId: string;
    instanceName: string;
    phone: string;
    status: string;
    active: boolean;
    persona: ChipAgentPersona;
    warmupDay: number;
    dailySent: number;
    dailyLimit: number;
    health: { score: number; status: string } | null;
    lastAction: ChipAgentLastAction | null;
}

export interface ChipAgentLogEntry {
    id: string;
    agentProfileId: string;
    action: string;
    reason: string | null;
    metadata: Record<string, any>;
    createdAt: string;
}

export interface UpdateChipAgentBody {
    persona?: Partial<ChipAgentPersona>;
    elevenlabsVoiceId?: string | null;
    janelasAtividade?: ChipAgentActivityWindow[];
    timezone?: string;
}

export const chipAgentService = {
    /** Grade de todos os números do tenant que têm agente */
    async listAgents(): Promise<ChipAgentGridRow[]> {
        const response = await api.get('/chip-agent');
        return response.data;
    },

    /** Perfil + status de um número */
    async getAgent(instanceId: string): Promise<ChipAgentStatus> {
        const response = await api.get(`/chip-agent/${instanceId}`);
        return response.data;
    },

    async generatePersona(instanceId: string): Promise<ChipAgentProfile> {
        const response = await api.post(`/chip-agent/${instanceId}/generate-persona`);
        return response.data;
    },

    async updateAgent(instanceId: string, body: UpdateChipAgentBody): Promise<ChipAgentProfile> {
        const response = await api.patch(`/chip-agent/${instanceId}`, body);
        return response.data;
    },

    async activate(instanceId: string): Promise<ChipAgentProfile> {
        const response = await api.post(`/chip-agent/${instanceId}/activate`);
        return response.data;
    },

    async deactivate(instanceId: string): Promise<ChipAgentProfile> {
        const response = await api.post(`/chip-agent/${instanceId}/deactivate`);
        return response.data;
    },

    /** Kill switch global dos agentes do tenant (extraSettings) */
    async getKillSwitch(): Promise<boolean> {
        const response = await api.get('/settings');
        return response.data?.extraSettings?.agentGlobalEnabled !== false;
    },

    async setKillSwitch(enabled: boolean): Promise<void> {
        await api.put('/settings', {
            extraSettings: { agentGlobalEnabled: enabled },
        });
    },

    /** Últimos 50 registros de decisão do agente */
    async getLog(instanceId: string): Promise<ChipAgentLogEntry[]> {
        const response = await api.get(`/chip-agent/${instanceId}/log`);
        return response.data;
    },
};
