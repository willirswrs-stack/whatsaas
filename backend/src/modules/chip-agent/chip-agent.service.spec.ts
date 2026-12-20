import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ChipAgentService } from './chip-agent.service';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { ChipAgentMemory } from './entities/chip-agent-memory.entity';
import { ChipAgentLog } from './entities/chip-agent-log.entity';
import { Instance } from '../instances/entities/instance.entity';
import { ChipHealthService } from '../anti-ban/chip-health.service';
import { WarmupService } from '../anti-ban/warmup.service';
import { AgentConversationService } from './agent-conversation.service';
import { SettingsService } from '../settings/settings.service';
import { ConfigService } from '@nestjs/config';

// Isola a unidade: o módulo real do WarmupService arrasta a cadeia
// instances→proxies→socks-proxy-agent (ESM), que o Jest (CommonJS) não
// parseia — mesma causa da falha pré-existente de warmup.service.spec.ts.
// Aqui só precisamos da classe como token de DI; o provider é mockado.
jest.mock('../anti-ban/warmup.service', () => ({
  WarmupService: class WarmupService {},
}));

const FULL_DAY_WINDOWS = [
  { inicio: '00:00', fim: '12:00' },
  { inicio: '12:00', fim: '00:00' },
];

function windowOutsideNow(): { inicio: string; fim: string }[] {
  const now = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
  const [h, m] = now.split(':').map((n) => parseInt(n, 10));
  const fmt = (total: number) =>
    `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  const base = h * 60 + m;
  return [{ inicio: fmt(base + 120), fim: fmt(base + 180) }];
}

const baseProfile: any = {
  id: 'profile-1',
  instanceId: 'inst-1',
  active: true,
  timezone: 'America/Sao_Paulo',
  janelasAtividade: FULL_DAY_WINDOWS,
  persona: { nome: 'Lucas Silva' },
};

const baseInstance: any = {
  id: 'inst-1',
  tenantId: 'tenant-1',
  instanceName: 'Chip 1',
  phone: '5511999990001',
  dailySent: 0,
  dailyLimit: 50,
  warmupDay: 5,
  warmupEnabled: true,
  proxyId: 'proxy-1',
};

const partnerInstance: any = {
  id: 'inst-2',
  tenantId: 'tenant-1',
  instanceName: 'Chip 2',
  phone: '5511999990002',
  status: 'connected',
  warmupEnabled: true,
};

describe('ChipAgentService', () => {
  let service: ChipAgentService;

  const mockProfileRepo = { findOne: jest.fn() };
  const mockMemoryRepo = { findOne: jest.fn(), find: jest.fn() };
  const mockLogRepo = {
    create: jest.fn((d: any) => d),
    save: jest.fn(async (d: any) => d),
  };
  const mockInstanceRepo = { findOne: jest.fn(), find: jest.fn() };
  const mockChipHealthService = { getHealthStatus: jest.fn() };
  const mockWarmupService = {
    registerAgentTurnProvider: jest.fn(),
    createWarmupSession: jest.fn(),
  };
  const mockAgentConversationService = { getAgentConversation: jest.fn() };
  const mockSettingsService = {
    getSettings: jest.fn().mockResolvedValue({ extraSettings: {} }),
  };
  const mockConfigService = { get: jest.fn((k: string, d?: any) => d) };

  // Redis falso em memória para os testes de lock/concorrência (Fase 6)
  function createFakeRedis() {
    const kv = new Map<string, string>();
    const counters = new Map<string, number>();
    return {
      kv,
      counters,
      set: jest.fn(
        async (
          key: string,
          value: string,
          _mode?: string,
          _ttl?: number,
          flag?: string,
        ) => {
          if (flag === 'NX' && kv.has(key)) return null;
          kv.set(key, value);
          return 'OK';
        },
      ),
      get: jest.fn(async (key: string) => kv.get(key) ?? null),
      del: jest.fn(async (key: string) => (kv.delete(key) ? 1 : 0)),
      incr: jest.fn(async (key: string) => {
        const v = (counters.get(key) || 0) + 1;
        counters.set(key, v);
        return v;
      }),
      decr: jest.fn(async (key: string) => {
        const v = (counters.get(key) || 0) - 1;
        counters.set(key, v);
        return v;
      }),
      expire: jest.fn(async () => 1),
      eval: jest.fn(
        async (
          _script: string,
          _n: number,
          key: string,
          token: string,
        ) => {
          if (kv.get(key) === token) {
            kv.delete(key);
            return 1;
          }
          return 0;
        },
      ),
    };
  }

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChipAgentService,
        {
          provide: getRepositoryToken(ChipAgentProfile),
          useValue: mockProfileRepo,
        },
        {
          provide: getRepositoryToken(ChipAgentMemory),
          useValue: mockMemoryRepo,
        },
        { provide: getRepositoryToken(ChipAgentLog), useValue: mockLogRepo },
        { provide: getRepositoryToken(Instance), useValue: mockInstanceRepo },
        { provide: ChipHealthService, useValue: mockChipHealthService },
        { provide: WarmupService, useValue: mockWarmupService },
        {
          provide: AgentConversationService,
          useValue: mockAgentConversationService,
        },
        { provide: SettingsService, useValue: mockSettingsService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    service = module.get<ChipAgentService>(ChipAgentService);
    jest.clearAllMocks();

    mockProfileRepo.findOne.mockResolvedValue({ ...baseProfile });
    mockInstanceRepo.findOne.mockResolvedValue({ ...baseInstance });
    mockChipHealthService.getHealthStatus.mockResolvedValue({
      score: 92,
      status: 'excellent',
      canSendMessages: true,
      recommendation: 'ok',
    });
    mockMemoryRepo.find.mockResolvedValue([]);
    mockMemoryRepo.findOne.mockResolvedValue(null);
    mockSettingsService.getSettings.mockResolvedValue({ extraSettings: {} });
    service.setRedisClient(createFakeRedis() as any);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('onModuleInit registra o provider de turnos no WarmupService', () => {
    service.onModuleInit();
    expect(mockWarmupService.registerAgentTurnProvider).toHaveBeenCalledWith(
      mockAgentConversationService,
    );
  });

  describe('planNextAction', () => {
    it('respeita o teto diário: dailySent >= dailyLimit → rest + log', async () => {
      mockInstanceRepo.findOne.mockResolvedValue({
        ...baseInstance,
        dailySent: 50,
        dailyLimit: 50,
      });

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('rest');
      expect(intent.reason).toMatch(/Teto diário/);
      expect(mockLogRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'rest', agentProfileId: 'profile-1' }),
      );
      // Nem consulta parceiros quando o teto estourou
      expect(mockInstanceRepo.find).not.toHaveBeenCalled();
    });

    it('pausa por saúde quando o chip está crítico', async () => {
      mockChipHealthService.getHealthStatus.mockResolvedValue({
        score: 12,
        status: 'critical',
        canSendMessages: false,
        recommendation: 'Chip em risco alto de ban.',
      });

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('rest');
      expect(intent.reason).toMatch(/Saúde do chip/);
      expect(mockLogRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'rest',
          metadata: expect.objectContaining({ healthStatus: 'critical' }),
        }),
      );
    });

    it('respeita a janela de atividade da persona', async () => {
      mockProfileRepo.findOne.mockResolvedValue({
        ...baseProfile,
        janelasAtividade: windowOutsideNow(),
      });

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('rest');
      expect(intent.reason).toMatch(/Fora das janelas/);
      expect(mockInstanceRepo.find).not.toHaveBeenCalled();
    });

    it('dentro da janela e com parceiro, inicia conversa e grava log', async () => {
      mockInstanceRepo.find.mockResolvedValue([baseInstance, partnerInstance]);

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('start_conversation');
      expect(intent.partnerInstanceId).toBe('inst-2');
      expect(mockLogRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'start_conversation' }),
      );
    });

    it('retoma conversa (reply) quando já existe memória com sessões', async () => {
      mockInstanceRepo.find.mockResolvedValue([baseInstance, partnerInstance]);
      mockMemoryRepo.findOne.mockResolvedValue({
        id: 'mem-1',
        agentProfileId: 'profile-1',
        contactInstanceId: 'inst-2',
        sessionCount: 2,
        intimacyLevel: 1,
      });

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('reply');
      expect(intent.partnerInstanceId).toBe('inst-2');
    });

    it('sem parceiro conectado → rest', async () => {
      mockInstanceRepo.find.mockResolvedValue([baseInstance]);

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('rest');
      expect(intent.reason).toMatch(/Sem parceiro/);
    });

    it('erro de saúde → rest (fail-closed, não segue sem freio)', async () => {
      mockChipHealthService.getHealthStatus.mockRejectedValue(
        new Error('health down'),
      );
      const intent = await service.planNextAction('inst-1');
      expect(intent.action).toBe('rest');
      expect(intent.reason).toMatch(/fail-closed/i);
    });

    it('erro ao ler kill switch → rest (fail-closed)', async () => {
      mockSettingsService.getSettings.mockRejectedValue(new Error('db down'));
      const intent = await service.planNextAction('inst-1');
      expect(intent.action).toBe('rest');
      expect(intent.reason).toMatch(/Kill switch/);
    });

    it('sem proxy ou warmup desligado → rest', async () => {
      mockInstanceRepo.findOne.mockResolvedValue({
        ...baseInstance,
        proxyId: null,
      });
      expect((await service.planNextAction('inst-1')).reason).toMatch(
        /proxy/i,
      );

      mockInstanceRepo.findOne.mockResolvedValue({
        ...baseInstance,
        warmupEnabled: false,
      });
      expect((await service.planNextAction('inst-1')).reason).toMatch(
        /warmupEnabled/,
      );
    });

    it('curva de parceiros: teto do dia atingido não abre parceiro novo', async () => {
      // Dia 1 (cold_outbound): maxPartners = 1. Já falou com inst-2 hoje;
      // inst-3 é parceiro novo e NÃO pode ser escolhido.
      mockInstanceRepo.findOne.mockResolvedValue({
        ...baseInstance,
        warmupDay: 1,
        warmupProfile: 'cold_outbound',
      });
      mockInstanceRepo.find.mockResolvedValue([
        { ...baseInstance, warmupDay: 1 },
        partnerInstance,
        { ...partnerInstance, id: 'inst-3', instanceName: 'Chip 3' },
      ]);
      mockMemoryRepo.find.mockResolvedValue([
        {
          agentProfileId: 'profile-1',
          contactInstanceId: 'inst-2',
          sessionCount: 1,
          intimacyLevel: 1,
          lastInteractionAt: new Date(),
        },
      ]);
      mockMemoryRepo.findOne.mockResolvedValue({
        agentProfileId: 'profile-1',
        contactInstanceId: 'inst-2',
        sessionCount: 1,
        intimacyLevel: 1,
      });

      const intent = await service.planNextAction('inst-1');

      expect(intent.partnerInstanceId).toBe('inst-2');
      expect(intent.action).toBe('reply');
    });

    it('agente inativo → rest, sem gravar log (sem perfil ativo)', async () => {
      mockProfileRepo.findOne.mockResolvedValue({
        ...baseProfile,
        active: false,
      });

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('rest');
      expect(mockLogRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('runOnce', () => {
    it('entrega a execução ao WarmupService e registra session_executed', async () => {
      mockInstanceRepo.find.mockResolvedValue([baseInstance, partnerInstance]);
      mockWarmupService.createWarmupSession.mockResolvedValue({
        success: true,
        messages: 5,
      });

      const { intent, result } = await service.runOnce('inst-1');

      expect(intent.action).toBe('start_conversation');
      expect(mockWarmupService.createWarmupSession).toHaveBeenCalledWith(
        'tenant-1',
        'inst-1',
        'inst-2',
      );
      expect(result.success).toBe(true);
      expect(mockLogRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'session_executed' }),
      );
    });

    it('não chama o WarmupService quando a decisão é rest', async () => {
      mockInstanceRepo.findOne.mockResolvedValue({
        ...baseInstance,
        dailySent: 50,
        dailyLimit: 50,
      });

      const { intent, result } = await service.runOnce('inst-1');

      expect(intent.action).toBe('rest');
      expect(result).toBeUndefined();
      expect(mockWarmupService.createWarmupSession).not.toHaveBeenCalled();
    });
  });

  describe('Fase 6 — kill switch, lock de par e concorrência', () => {
    beforeEach(() => {
      mockInstanceRepo.find.mockResolvedValue([baseInstance, partnerInstance]);
      mockWarmupService.createWarmupSession.mockResolvedValue({
        success: true,
        messages: 4,
      });
      mockSettingsService.getSettings.mockResolvedValue({ extraSettings: {} });
    });

    it('kill switch do tenant (agentGlobalEnabled=false) → rest e nenhuma ação nova', async () => {
      mockSettingsService.getSettings.mockResolvedValue({
        extraSettings: { agentGlobalEnabled: false },
      });

      const intent = await service.planNextAction('inst-1');

      expect(intent.action).toBe('rest');
      expect(intent.reason).toMatch(/Kill switch/);

      const { result } = await service.runOnce('inst-1');
      expect(result).toBeUndefined();
      expect(mockWarmupService.createWarmupSession).not.toHaveBeenCalled();
    });

    it('lock de par: se o par já está em conversa, não executa e libera o slot', async () => {
      const redis = createFakeRedis();
      // Outro agente já detém o lock do par inst-1↔inst-2
      redis.kv.set('chip-agent:lock:inst-1:inst-2', 'outro-token');
      service.setRedisClient(redis as any);

      const { result } = await service.runOnce('inst-1');

      expect(result).toEqual({ success: false, reason: 'pair_lock_conflict' });
      expect(mockWarmupService.createWarmupSession).not.toHaveBeenCalled();
      // Slot do tenant foi devolvido
      expect(
        redis.counters.get('chip-agent:tenant:tenant-1:active-sessions'),
      ).toBe(0);
    });

    it('teto de sessões simultâneas do tenant bloqueia novas execuções', async () => {
      const redis = createFakeRedis();
      redis.counters.set('chip-agent:tenant:tenant-1:active-sessions', 5);
      service.setRedisClient(redis as any);

      const { result } = await service.runOnce('inst-1');

      expect(result).toEqual({
        success: false,
        reason: 'tenant_concurrency_limit',
      });
      expect(mockWarmupService.createWarmupSession).not.toHaveBeenCalled();
    });

    it('com lock livre, executa e MANTÉM o lock durante a sessão agendada', async () => {
      const redis = createFakeRedis();
      service.setRedisClient(redis as any);
      mockWarmupService.createWarmupSession.mockResolvedValue({
        success: true,
        messages: 4,
        totalDurationMs: 20 * 60 * 1000,
      });

      const { result } = await service.runOnce('inst-1');

      expect(result.success).toBe(true);
      expect(mockWarmupService.createWarmupSession).toHaveBeenCalled();
      // Lock não libera no enqueue: TTL estendido p/ duração + margem
      expect(redis.kv.has('chip-agent:lock:inst-1:inst-2')).toBe(true);
      expect(redis.expire).toHaveBeenCalledWith(
        'chip-agent:lock:inst-1:inst-2',
        20 * 60 + 300,
      );
      // Slot do tenant é liberado no enqueue (residual documentado)
      expect(
        redis.counters.get('chip-agent:tenant:tenant-1:active-sessions'),
      ).toBe(0);
    });

    it('Redis indisponível → não executa sessão do agente (fail-closed)', async () => {
      const redis = createFakeRedis();
      redis.incr.mockRejectedValue(new Error('redis down'));
      service.setRedisClient(redis as any);

      const { result } = await service.runOnce('inst-1');

      expect(result).toEqual({ success: false, reason: 'lock_unavailable' });
      expect(mockWarmupService.createWarmupSession).not.toHaveBeenCalled();
    });
  });
});
