import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AgentConversationService } from './agent-conversation.service';
import { ChipAgentMemory } from './entities/chip-agent-memory.entity';
import { ChipAgentLog } from './entities/chip-agent-log.entity';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { Instance } from '../instances/entities/instance.entity';
import { AiService } from '../ai/ai.service';
import { ElevenLabsService } from '../ai/elevenlabs.service';
import { PersonaService } from './persona.service';
import { SettingsService } from '../settings/settings.service';
import { ChipHealthService } from '../anti-ban/chip-health.service';

// Isola a cadeia do WarmupService (socks-proxy-agent ESM quebra o Jest)
jest.mock('../anti-ban/warmup.service', () => ({
  WarmupService: class WarmupService {},
}));

// Repositório em memória: garante unicidade do par (agentProfileId, contactInstanceId)
function createMemoryRepo() {
  const store: any[] = [];
  return {
    store,
    findOne: jest.fn(async ({ where }: any) => {
      return (
        store.find(
          (m) =>
            m.agentProfileId === where.agentProfileId &&
            m.contactInstanceId === where.contactInstanceId,
        ) || null
      );
    }),
    create: jest.fn((data: any) => ({ id: `mem-${store.length + 1}`, ...data })),
    save: jest.fn(async (entity: any) => {
      const idx = store.findIndex((m) => m.id === entity.id);
      if (idx >= 0) store[idx] = entity;
      else store.push(entity);
      return entity;
    }),
  };
}

const mockAiService = {
  generateAgentText: jest.fn(),
  synthesizeSpeech: jest.fn(),
};

const mockElevenLabsService = {
  hasKey: jest.fn(),
  synthesizeSpeech: jest.fn(),
};

const mockPersonaService = {
  getProfile: jest.fn().mockResolvedValue(null),
  getProfileById: jest.fn().mockResolvedValue(null),
};

const mockInstanceRepo = { findOne: jest.fn() };
const mockSettingsService = { getSettings: jest.fn() };
const mockChipHealthService = { getHealthStatus: jest.fn() };

const FULL_DAY_WINDOWS = [
  { inicio: '00:00', fim: '12:00' },
  { inicio: '12:00', fim: '00:00' },
];

const mockLogRepo = {
  create: jest.fn((d: any) => d),
  save: jest.fn(async (d: any) => d),
};

const profile = {
  id: 'profile-1',
  instanceId: 'inst-agent',
  elevenlabsVoiceId: 'voice-123',
  persona: {
    nome: 'Lucas Silva',
    idade: 30,
    cidade: 'Goiânia',
    uf: 'GO',
    profissao: 'vendedor',
    interesses: ['futebol', 'churrasco'],
    tomEscrita: { formalidade: 'informal', girias: true, emoji: 'as_vezes' },
  },
  janelasAtividade: FULL_DAY_WINDOWS,
  timezone: 'America/Sao_Paulo',
  instance: { tenantId: 'tenant-1' },
} as unknown as ChipAgentProfile;

const contact = {
  id: 'inst-contact',
  tenantId: 'tenant-1',
  instanceName: 'Contato',
} as Instance;

describe('AgentConversationService', () => {
  let service: AgentConversationService;
  let memoryRepo: ReturnType<typeof createMemoryRepo>;

  beforeEach(async () => {
    memoryRepo = createMemoryRepo();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AgentConversationService,
        { provide: getRepositoryToken(ChipAgentMemory), useValue: memoryRepo },
        { provide: getRepositoryToken(ChipAgentLog), useValue: mockLogRepo },
        { provide: AiService, useValue: mockAiService },
        { provide: ElevenLabsService, useValue: mockElevenLabsService },
        { provide: PersonaService, useValue: mockPersonaService },
        { provide: getRepositoryToken(Instance), useValue: mockInstanceRepo },
        { provide: SettingsService, useValue: mockSettingsService },
        { provide: ChipHealthService, useValue: mockChipHealthService },
      ],
    }).compile();

    service = module.get<AgentConversationService>(AgentConversationService);
    jest.clearAllMocks();
    mockSettingsService.getSettings.mockResolvedValue({ extraSettings: {} });
    mockChipHealthService.getHealthStatus.mockResolvedValue({
      score: 92,
      status: 'excellent',
      canSendMessages: true,
      recommendation: 'ok',
    });
    mockInstanceRepo.findOne.mockImplementation(async ({ where }: any) => {
      const base = {
        tenantId: 'tenant-1',
        instanceName: where.id,
        phone: '5511999990000',
        warmupDay: 10,
        warmupEnabled: true,
        proxyId: 'proxy-1',
        dailySent: 0,
        dailyLimit: 50,
        status: 'connected',
      };
      return { ...base, id: where.id };
    });
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getOrCreateMemory', () => {
    it('cria a memória na primeira vez e NÃO duplica o par nas seguintes', async () => {
      const first = await service.getOrCreateMemory('profile-1', 'inst-contact');
      const second = await service.getOrCreateMemory('profile-1', 'inst-contact');

      expect(first.id).toBe(second.id);
      expect(memoryRepo.store).toHaveLength(1);
      expect(memoryRepo.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('buildTurn', () => {
    it('retorna turno de texto no formato do warmup', async () => {
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'text', content: 'e aí, blz?' }),
      );

      const turn = await service.buildTurn(profile, contact, []);

      expect(turn.type).toBe('text');
      expect(turn.content).toBe('e aí, blz?');
      expect(mockAiService.generateAgentText).toHaveBeenCalledWith(
        'tenant-1',
        expect.stringContaining('Lucas Silva'),
        expect.any(String),
        expect.any(Object),
      );
    });

    it('turno de áudio usa a voz fixa da persona (ElevenLabs) e devolve mediaUrl', async () => {
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'audio', content: 'fala aí, tudo certo?' }),
      );
      mockElevenLabsService.hasKey.mockResolvedValue(true);
      mockElevenLabsService.synthesizeSpeech.mockResolvedValue(
        Buffer.from('fake-audio'),
      );
      const persistSpy = jest
        .spyOn(service as any, 'persistAudioBuffer')
        .mockResolvedValue('/uploads/temp_warmup/agent_voice_test.mp3');

      const turn = await service.buildTurn(profile, contact, []);

      expect(turn.type).toBe('audio');
      expect(mockElevenLabsService.synthesizeSpeech).toHaveBeenCalledWith(
        'fala aí, tudo certo?',
        'voice-123',
        'tenant-1',
      );
      expect(turn.mediaUrl).toBe('/uploads/temp_warmup/agent_voice_test.mp3');
      persistSpy.mockRestore();
    });

    it('allowMedia=false força texto mesmo se a IA sugerir áudio', async () => {
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'audio', content: 'oi em áudio' }),
      );

      const turn = await service.buildTurn(profile, contact, [], {
        allowMedia: false,
      });

      expect(turn.type).toBe('text');
      expect(mockElevenLabsService.synthesizeSpeech).not.toHaveBeenCalled();
    });
  });

  describe('recordSession', () => {
    it('atualiza resumo, contador de sessões e lastInteractionAt sem duplicar o par', async () => {
      mockAiService.generateAgentText.mockResolvedValue(
        'Lucas e o contato falaram de futebol e churrasco no fim de semana.',
      );

      const turns = [
        { role: 'agent' as const, content: 'viu o jogo ontem?' },
        { role: 'contact' as const, content: 'vi! bora um churrasco sábado?' },
      ];

      const mem1 = await service.recordSession(profile, contact, turns);
      expect(mem1.sessionCount).toBe(1);
      expect(mem1.summary).toContain('futebol');
      expect(mem1.lastInteractionAt).toBeInstanceOf(Date);
      expect(mem1.intimacyLevel).toBe(1);

      await service.recordSession(profile, contact, turns);
      const mem3 = await service.recordSession(profile, contact, turns);

      expect(memoryRepo.store).toHaveLength(1); // mesmo registro do par
      expect(mem3.sessionCount).toBe(3);
      expect(mem3.intimacyLevel).toBe(2); // +1 a cada 3 sessões
    });

    it('trunca o resumo em 600 caracteres', async () => {
      mockAiService.generateAgentText.mockResolvedValue('x'.repeat(900));
      const mem = await service.recordSession(profile, contact, [
        { role: 'agent', content: 'oi' },
      ]);
      expect(mem.summary.length).toBe(600);
    });
  });

  describe('getAgentConversation (gancho do WarmupService)', () => {
    const instA = {
      id: 'inst-agent',
      tenantId: 'tenant-1',
      instanceName: 'Agente',
      warmupDay: 10,
      warmupEnabled: true,
      proxyId: 'proxy-1',
      dailySent: 0,
      dailyLimit: 50,
    } as Instance;
    const instB = {
      id: 'inst-contact',
      tenantId: 'tenant-1',
      instanceName: 'Parceiro',
      warmupDay: 10,
      warmupEnabled: true,
      proxyId: 'proxy-2',
      dailySent: 0,
      dailyLimit: 50,
    } as Instance;

    it('retorna null quando nenhuma instância tem agente ativo (fluxo padrão intacto)', async () => {
      mockPersonaService.getProfile.mockResolvedValue(null);

      const result = await service.getAgentConversation(
        'tenant-1',
        instA,
        instB,
      );

      expect(result).toBeNull();
      expect(mockAiService.generateAgentText).not.toHaveBeenCalled();
    });

    it('monta o roteiro com papéis A/B quando um lado tem agente ativo', async () => {
      mockPersonaService.getProfile.mockImplementation(async (id: string) =>
        id === 'inst-agent' ? { ...profile, active: true } : null,
      );
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'text', content: 'mensagem de teste' }),
      );

      const result = await service.getAgentConversation(
        'tenant-1',
        instA,
        instB,
      );

      expect(result).not.toBeNull();
      expect(result!.length).toBeGreaterThanOrEqual(4);
      expect(result!.length).toBeLessThanOrEqual(6);
      // Primeiro turno é do agente (instância A)
      expect(result![0].role).toBe('A');
      expect(result!.every((t) => typeof t.content === 'string')).toBe(true);
      // Memória NÃO conta na geração: só após o primeiro envio real
      expect(memoryRepo.store[0].sessionCount).toBe(0);
      const agentTurn = result!.find((t) => t.agentSession);
      expect(agentTurn).toBeDefined();
      expect(agentTurn!.agentGuardProfileIds).toEqual(['profile-1']);

      mockPersonaService.getProfileById.mockResolvedValue({
        ...profile,
        active: true,
      });
      await service.recordAgentSessionSent(agentTurn!.agentSession!);
      expect(memoryRepo.store[0].sessionCount).toBe(1);
      // Dedupe: registrar de novo não conta outra sessão
      await service.recordAgentSessionSent(agentTurn!.agentSession!);
      expect(memoryRepo.store[0].sessionCount).toBe(1);
    });
  });

  describe('travas fail-closed do gancho (regressão conferência cega)', () => {
    const instA: any = {
      id: 'inst-agent',
      tenantId: 'tenant-1',
      instanceName: 'Agente',
      warmupDay: 10,
      warmupEnabled: true,
      proxyId: 'proxy-1',
      dailySent: 0,
      dailyLimit: 50,
    };
    const instB: any = {
      id: 'inst-contact',
      tenantId: 'tenant-1',
      instanceName: 'Parceiro',
      warmupDay: 10,
      warmupEnabled: true,
      proxyId: 'proxy-2',
      dailySent: 0,
      dailyLimit: 50,
    };

    function freshInstances(overridesA: any = {}, overridesB: any = {}) {
      mockInstanceRepo.findOne.mockImplementation(async ({ where }: any) =>
        where.id === 'inst-agent'
          ? { ...instA, ...overridesA }
          : { ...instB, ...overridesB },
      );
      mockPersonaService.getProfile.mockImplementation(async (id: string) =>
        id === 'inst-agent' ? { ...profile, active: true } : null,
      );
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'text', content: 'oi' }),
      );
    }

    it('kill switch desligado → null, sem gerar nada', async () => {
      freshInstances();
      mockSettingsService.getSettings.mockResolvedValue({
        extraSettings: { agentGlobalEnabled: false },
      });
      const result = await service.getAgentConversation('tenant-1', instA, instB);
      expect(result).toBeNull();
      expect(mockAiService.generateAgentText).not.toHaveBeenCalled();
    });

    it('erro ao ler kill switch → null (fail-closed, não fail-open)', async () => {
      freshInstances();
      mockSettingsService.getSettings.mockRejectedValue(new Error('db down'));
      const result = await service.getAgentConversation('tenant-1', instA, instB);
      expect(result).toBeNull();
      expect(mockAiService.generateAgentText).not.toHaveBeenCalled();
    });

    it('saúde crítica ou erro de saúde → null', async () => {
      freshInstances();
      mockChipHealthService.getHealthStatus.mockResolvedValue({
        score: 10,
        status: 'critical',
        canSendMessages: false,
        recommendation: 'risco',
      });
      expect(
        await service.getAgentConversation('tenant-1', instA, instB),
      ).toBeNull();

      mockChipHealthService.getHealthStatus.mockRejectedValue(
        new Error('health down'),
      );
      expect(
        await service.getAgentConversation('tenant-1', instA, instB),
      ).toBeNull();
      expect(mockAiService.generateAgentText).not.toHaveBeenCalled();
    });

    it('sem proxy, warmup desligado ou teto atingido → null', async () => {
      freshInstances({ proxyId: null });
      expect(
        await service.getAgentConversation('tenant-1', instA, instB),
      ).toBeNull();

      freshInstances({ warmupEnabled: false });
      expect(
        await service.getAgentConversation('tenant-1', instA, instB),
      ).toBeNull();

      freshInstances({ dailySent: 50, dailyLimit: 50 });
      expect(
        await service.getAgentConversation('tenant-1', instA, instB),
      ).toBeNull();
      expect(mockAiService.generateAgentText).not.toHaveBeenCalled();
    });

    it('fora da janela de atividade → null', async () => {
      freshInstances();
      const now = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Sao_Paulo',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date());
      const [h, m] = now.split(':').map((n) => parseInt(n, 10));
      const fmt = (t: number) =>
        `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
      mockPersonaService.getProfile.mockImplementation(async (id: string) =>
        id === 'inst-agent'
          ? {
              ...profile,
              active: true,
              janelasAtividade: [
                { inicio: fmt(h * 60 + m + 120), fim: fmt(h * 60 + m + 180) },
              ],
            }
          : null,
      );
      expect(
        await service.getAgentConversation('tenant-1', instA, instB),
      ).toBeNull();
    });

    it('par cross-tenant → null, sem IA e sem memória no tenant errado', async () => {
      freshInstances({}, { tenantId: 'tenant-2' });
      const result = await service.getAgentConversation(
        'tenant-1',
        instA,
        { ...instB, tenantId: 'tenant-2' },
      );
      expect(result).toBeNull();
      expect(mockAiService.generateAgentText).not.toHaveBeenCalled();
      expect(memoryRepo.store).toHaveLength(0);
    });

    it('tenantId do chamador divergente do dono → null', async () => {
      freshInstances();
      expect(
        await service.getAgentConversation('tenant-2', instA, instB),
      ).toBeNull();
    });

    it('primeiros dias (warmupDay<=3): conversa só texto mesmo se a IA pedir áudio', async () => {
      freshInstances({ warmupDay: 2 });
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'audio', content: 'oi em áudio' }),
      );
      const result = await service.getAgentConversation('tenant-1', instA, instB);
      expect(result).not.toBeNull();
      expect(result!.every((t) => t.msgType === 'text')).toBe(true);
      expect(result!.every((t) => t.agentTextOnly)).toBe(true);
      expect(mockElevenLabsService.synthesizeSpeech).not.toHaveBeenCalled();
    });

    it('teto de mídia: IA pedindo áudio sempre não passa do teto', async () => {
      freshInstances();
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'audio', content: 'áudio' }),
      );
      mockElevenLabsService.hasKey.mockResolvedValue(false);
      const result = await service.getAgentConversation('tenant-1', instA, instB);
      expect(result).not.toBeNull();
      const media = result!.filter((t) => t.msgType !== 'text');
      expect(media.length).toBeLessThanOrEqual(
        Math.max(1, Math.floor(result!.length * 0.4)),
      );
    });

    it('canSendAgentMessage revalida: inativo ou erro de leitura → false', async () => {
      mockPersonaService.getProfileById.mockResolvedValue({
        ...profile,
        active: false,
      });
      expect(await service.canSendAgentMessage(['profile-1'])).toBe(false);

      mockPersonaService.getProfileById.mockResolvedValue({
        ...profile,
        active: true,
      });
      mockSettingsService.getSettings.mockRejectedValue(new Error('db down'));
      expect(await service.canSendAgentMessage(['profile-1'])).toBe(false);

      mockSettingsService.getSettings.mockResolvedValue({
        extraSettings: {},
      });
      expect(await service.canSendAgentMessage(['profile-1'])).toBe(true);
      expect(await service.canSendAgentMessage([])).toBe(true);
    });
  });

  describe('voz fixa e cross-tenant no buildTurn', () => {
    it('voiceId sem chave ElevenLabs → sem mediaUrl e sem sintetizar (padrão no envio)', async () => {
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'audio', content: 'fala aí' }),
      );
      mockElevenLabsService.hasKey.mockResolvedValue(false);
      const turn = await service.buildTurn(profile, contact, []);
      expect(turn.type).toBe('audio');
      expect(turn.mediaUrl).toBeUndefined();
      expect(mockElevenLabsService.synthesizeSpeech).not.toHaveBeenCalled();
      expect(mockAiService.synthesizeSpeech).not.toHaveBeenCalled();
    });

    it('erro de síntese ElevenLabs → sem mediaUrl (sem arquivo órfão)', async () => {
      mockAiService.generateAgentText.mockResolvedValue(
        JSON.stringify({ type: 'audio', content: 'fala aí' }),
      );
      mockElevenLabsService.hasKey.mockResolvedValue(true);
      mockElevenLabsService.synthesizeSpeech.mockRejectedValue(
        new Error('eleven down'),
      );
      const persistSpy = jest.spyOn(service as any, 'persistAudioBuffer');
      const turn = await service.buildTurn(profile, contact, []);
      expect(turn.mediaUrl).toBeUndefined();
      expect(persistSpy).not.toHaveBeenCalled();
      persistSpy.mockRestore();
    });

    it('contato de outro tenant → buildTurn bloqueia sem chamar IA', async () => {
      await expect(
        service.buildTurn(profile, { ...contact, tenantId: 'tenant-2' } as any, []),
      ).rejects.toThrow(/cross-tenant/i);
      expect(mockAiService.generateAgentText).not.toHaveBeenCalled();
    });
  });
});
