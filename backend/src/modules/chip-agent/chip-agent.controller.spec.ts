import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ChipAgentController } from './chip-agent.controller';
import { PersonaService } from './persona.service';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { ChipAgentLog } from './entities/chip-agent-log.entity';
import { Instance } from '../instances/entities/instance.entity';
import { ChipHealthService } from '../anti-ban/chip-health.service';

// Mesma causa pré-existente: a cadeia real do WarmupService quebra o
// Jest (socks-proxy-agent ESM). O controller só usa ChipHealthService,
// mas o import de tipo/valor é isolado aqui por segurança.
jest.mock('../anti-ban/warmup.service', () => ({
  WarmupService: class WarmupService {},
}));

const req = { user: { tenantId: 'tenant-1' } };

const instance: any = {
  id: 'inst-1',
  tenantId: 'tenant-1',
  instanceName: 'Chip 1',
  phone: '5511999990001',
  status: 'connected',
  warmupDay: 7,
  dailySent: 3,
  dailyLimit: 80,
};

const profile: any = {
  id: 'profile-1',
  instanceId: 'inst-1',
  active: true,
  persona: { nome: 'Lucas Silva', cidade: 'Goiânia', uf: 'GO' },
};

describe('ChipAgentController', () => {
  let controller: ChipAgentController;

  const mockPersonaService = {
    getProfile: jest.fn(),
    generatePersona: jest.fn(),
    updateProfile: jest.fn(),
    setActive: jest.fn(),
  };
  const mockProfileRepo = { find: jest.fn() };
  const mockLogRepo = { findOne: jest.fn(), find: jest.fn() };
  const mockInstanceRepo = { findOne: jest.fn(), find: jest.fn() };
  const mockChipHealthService = { getHealthStatus: jest.fn() };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ChipAgentController],
      providers: [
        { provide: PersonaService, useValue: mockPersonaService },
        {
          provide: getRepositoryToken(ChipAgentProfile),
          useValue: mockProfileRepo,
        },
        { provide: getRepositoryToken(ChipAgentLog), useValue: mockLogRepo },
        { provide: getRepositoryToken(Instance), useValue: mockInstanceRepo },
        { provide: ChipHealthService, useValue: mockChipHealthService },
      ],
    }).compile();

    controller = module.get<ChipAgentController>(ChipAgentController);
    jest.clearAllMocks();

    mockInstanceRepo.findOne.mockResolvedValue({ ...instance });
    mockPersonaService.getProfile.mockResolvedValue({ ...profile });
    mockLogRepo.findOne.mockResolvedValue({
      action: 'start_conversation',
      reason: 'Iniciar conversa',
      createdAt: new Date(),
    });
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('GET /chip-agent/:instanceId retorna perfil + status + última ação', async () => {
    const result = await controller.getAgent(req, 'inst-1');

    expect(result.hasAgent).toBe(true);
    expect(result.active).toBe(true);
    expect(result.warmupDay).toBe(7);
    expect(result.dailySent).toBe(3);
    expect(result.dailyLimit).toBe(80);
    expect(result.lastAction?.action).toBe('start_conversation');
  });

  it('instância de outro tenant responde 404', async () => {
    mockInstanceRepo.findOne.mockResolvedValue({
      ...instance,
      tenantId: 'outro-tenant',
    });

    await expect(controller.getAgent(req, 'inst-1')).rejects.toThrow(
      NotFoundException,
    );
    await expect(controller.activate(req, 'inst-1')).rejects.toThrow(
      NotFoundException,
    );
    expect(mockPersonaService.setActive).not.toHaveBeenCalled();
  });

  it('sem tenantId no token → 401 (fail-closed, nunca escopo aberto)', async () => {
    await expect(controller.getAgent({ user: {} }, 'inst-1')).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(controller.listAgents({ user: { id: 'user-1' } })).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(controller.dailyReport({})).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('POST activate delega ao PersonaService (que valida proxy/warmup)', async () => {
    mockPersonaService.setActive.mockResolvedValue({ ...profile, active: true });
    const result = await controller.activate(req, 'inst-1');
    expect(mockPersonaService.setActive).toHaveBeenCalledWith('inst-1', true);
    expect(result.active).toBe(true);
  });

  it('GET log retorna os últimos registros do perfil', async () => {
    mockLogRepo.find.mockResolvedValue([
      { action: 'rest', reason: 'Teto diário' },
    ]);
    const logs = await controller.getLog(req, 'inst-1');
    expect(logs).toHaveLength(1);
    expect(mockLogRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ take: 50 }),
    );
  });

  it('GET diagnostics aponta personas duplicadas e ativos sem proxy', async () => {
    mockInstanceRepo.find.mockResolvedValue([
      { ...instance, proxyId: 'proxy-1' },
      { ...instance, id: 'inst-2', instanceName: 'Chip 2', proxyId: null },
      { ...instance, id: 'inst-3', instanceName: 'Chip 3', proxyId: 'proxy-3' },
    ]);
    mockProfileRepo.find.mockResolvedValue([
      { ...profile },
      {
        ...profile,
        id: 'profile-2',
        instanceId: 'inst-2',
        persona: { nome: 'Lucas Silva', cidade: 'Goiânia', uf: 'GO' },
      },
      {
        ...profile,
        id: 'profile-3',
        instanceId: 'inst-3',
        persona: { nome: 'Maria Souza', cidade: 'Recife', uf: 'PE' },
      },
    ]);

    const diag = await controller.diagnostics(req);

    expect(diag.totalAgents).toBe(3);
    expect(diag.duplicatePersonas).toHaveLength(1);
    expect(diag.duplicatePersonas[0].instanceIds).toEqual(
      expect.arrayContaining(['inst-1', 'inst-2']),
    );
    expect(diag.activeWithoutProxy).toHaveLength(1);
    expect(diag.activeWithoutProxy[0].instanceId).toBe('inst-2');
  });

  it('GET report/daily agrega os logs do dia por instância e no total', async () => {
    mockInstanceRepo.find.mockResolvedValue([{ ...instance }]);
    mockProfileRepo.find.mockResolvedValue([{ ...profile }]);
    mockLogRepo.find.mockResolvedValue([
      {
        agentProfileId: 'profile-1',
        action: 'conversation_generated',
        reason: 'Conversa gerada',
        metadata: {
          turns: 3,
          textCount: 2,
          audioCount: 1,
          imageCount: 0,
          stickerCount: 0,
        },
        createdAt: new Date(),
      },
      {
        agentProfileId: 'profile-1',
        action: 'rest',
        reason: 'Saúde do chip em risco (critical, score 10)',
        metadata: {},
        createdAt: new Date(),
      },
      {
        agentProfileId: 'profile-1',
        action: 'session_executed',
        reason: 'ok',
        metadata: { success: true, messages: 5 },
        createdAt: new Date(),
      },
    ]);

    const report = await controller.dailyReport(req);

    expect(report.perInstance).toHaveLength(1);
    // Sem dupla contagem: session_executed não soma em conversations
    expect(report.perInstance[0].conversations).toBe(1);
    expect(report.perInstance[0].sessionsExecuted).toBe(1);
    expect(report.perInstance[0].turns).toBe(3);
    expect(report.perInstance[0].audios).toBe(1);
    expect(report.perInstance[0].healthPauses).toBe(1);
    expect(report.totals.conversations).toBe(1);
    expect(report.totals.sessionsExecuted).toBe(1);
    expect(report.totals.decisions).toBe(3);
  });

  it('GET /chip-agent (grade) lista só instâncias com agente, com saúde e última ação', async () => {
    mockInstanceRepo.find.mockResolvedValue([
      { ...instance },
      { ...instance, id: 'inst-2', instanceName: 'Chip 2' },
    ]);
    mockProfileRepo.find.mockResolvedValue([{ ...profile }]); // só inst-1 tem agente
    mockChipHealthService.getHealthStatus.mockResolvedValue({
      score: 88,
      status: 'excellent',
    });

    const rows = await controller.listAgents(req);

    expect(rows).toHaveLength(1);
    expect(rows[0].instanceId).toBe('inst-1');
    expect(rows[0].health).toEqual({ score: 88, status: 'excellent' });
    expect(rows[0].persona.nome).toBe('Lucas Silva');
  });
});
