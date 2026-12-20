import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PersonaService } from './persona.service';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { Instance } from '../instances/entities/instance.entity';
import { SettingsService } from '../settings/settings.service';

const mockProfileRepo = {
  findOne: jest.fn(),
  find: jest.fn(),
  create: jest.fn((data: any) => ({ id: 'profile-1', ...data })),
  save: jest.fn(async (entity: any) => ({ id: 'profile-1', ...entity })),
};

const mockInstanceRepo = {
  findOne: jest.fn(),
  find: jest.fn(),
};

const mockSettingsService = {
  getGlobalSettings: jest.fn().mockResolvedValue({}),
};

describe('PersonaService', () => {
  let service: PersonaService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PersonaService,
        {
          provide: getRepositoryToken(ChipAgentProfile),
          useValue: mockProfileRepo,
        },
        { provide: getRepositoryToken(Instance), useValue: mockInstanceRepo },
        { provide: SettingsService, useValue: mockSettingsService },
      ],
    }).compile();

    service = module.get<PersonaService>(PersonaService);
    jest.clearAllMocks();
    mockSettingsService.getGlobalSettings.mockResolvedValue({});
    mockInstanceRepo.find.mockResolvedValue([]);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generatePersona', () => {
    it('cria e salva uma persona nova quando não existe perfil', async () => {
      mockInstanceRepo.findOne.mockResolvedValue({ id: 'inst-1' });
      mockProfileRepo.findOne.mockResolvedValue(null);
      mockProfileRepo.find.mockResolvedValue([]);

      const profile = await service.generatePersona('inst-1');

      expect(mockProfileRepo.save).toHaveBeenCalledTimes(1);
      expect(profile.persona.nome).toBeTruthy();
      expect(profile.persona.cidade).toBeTruthy();
      expect(profile.persona.uf).toHaveLength(2);
      expect(profile.persona.profissao).toBeTruthy();
      expect(profile.persona.interesses.length).toBeGreaterThanOrEqual(3);
      expect(profile.persona.interesses.length).toBeLessThanOrEqual(5);
      expect(profile.janelasAtividade.length).toBeGreaterThanOrEqual(2);
      expect(profile.active).toBe(false);
    });

    it('NÃO duplica: retorna o perfil existente sem salvar de novo', async () => {
      const existing = {
        id: 'profile-1',
        instanceId: 'inst-1',
        persona: { nome: 'Teste Existente' },
      };
      mockInstanceRepo.findOne.mockResolvedValue({ id: 'inst-1' });
      mockProfileRepo.findOne.mockResolvedValue(existing);

      const profile = await service.generatePersona('inst-1');

      expect(profile).toBe(existing);
      expect(mockProfileRepo.save).not.toHaveBeenCalled();
      expect(mockProfileRepo.create).not.toHaveBeenCalled();
    });

    it('lança NotFound se a instância não existe', async () => {
      mockInstanceRepo.findOne.mockResolvedValue(null);
      await expect(service.generatePersona('nope')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('setActive', () => {
    const baseProfile = {
      id: 'profile-1',
      instanceId: 'inst-1',
      active: false,
      elevenlabsVoiceId: null,
      janelasAtividade: [{ inicio: '07:00', fim: '22:00' }],
      timezone: 'America/Sao_Paulo',
      persona: {
        nome: 'Teste Silva',
        idade: 30,
        cidade: 'Goiânia',
        uf: 'GO',
        profissao: 'vendedor',
        interesses: ['futebol'],
        tomEscrita: { formalidade: 'informal', girias: true, emoji: 'as_vezes' },
      },
    };

    it('falha ao ativar sem proxy vinculado', async () => {
      mockProfileRepo.findOne.mockResolvedValue({ ...baseProfile });
      mockInstanceRepo.findOne.mockResolvedValue({
        id: 'inst-1',
        proxyId: null,
        warmupEnabled: true,
      });

      await expect(service.setActive('inst-1', true)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.setActive('inst-1', true)).rejects.toThrow(
        /sem proxy/i,
      );
      expect(mockProfileRepo.save).not.toHaveBeenCalled();
    });

    it('falha ao ativar com warmupEnabled = false', async () => {
      mockProfileRepo.findOne.mockResolvedValue({ ...baseProfile });
      mockInstanceRepo.findOne.mockResolvedValue({
        id: 'inst-1',
        proxyId: 'proxy-1',
        warmupEnabled: false,
      });

      await expect(service.setActive('inst-1', true)).rejects.toThrow(
        BadRequestException,
      );
      expect(mockProfileRepo.save).not.toHaveBeenCalled();
    });

    it('ativa quando há proxy e warmup ligado', async () => {
      mockProfileRepo.findOne.mockResolvedValue({ ...baseProfile });
      mockInstanceRepo.findOne.mockResolvedValue({
        id: 'inst-1',
        proxyId: 'proxy-1',
        warmupEnabled: true,
      });

      const saved = await service.setActive('inst-1', true);
      expect(saved.active).toBe(true);
      expect(mockProfileRepo.save).toHaveBeenCalled();
    });

    it('falha ao ativar com proxy compartilhado com outra instância', async () => {
      mockProfileRepo.findOne.mockResolvedValue({ ...baseProfile });
      mockInstanceRepo.findOne.mockResolvedValue({
        id: 'inst-1',
        proxyId: 'proxy-1',
        warmupEnabled: true,
      });
      mockInstanceRepo.find.mockResolvedValue([
        { id: 'inst-1', proxyId: 'proxy-1' },
        { id: 'inst-2', proxyId: 'proxy-1' },
      ]);

      await expect(service.setActive('inst-1', true)).rejects.toThrow(
        /proxy exclusivo/i,
      );
      expect(mockProfileRepo.save).not.toHaveBeenCalled();
    });

    it('desativa sem exigir proxy', async () => {
      mockProfileRepo.findOne.mockResolvedValue({
        ...baseProfile,
        active: true,
      });

      const saved = await service.setActive('inst-1', false);
      expect(saved.active).toBe(false);
      expect(mockInstanceRepo.findOne).not.toHaveBeenCalled();
    });
  });
  describe('updateProfile — validação', () => {
    const existing = {
      id: 'profile-1',
      instanceId: 'inst-1',
      active: false,
      elevenlabsVoiceId: null,
      janelasAtividade: [{ inicio: '07:00', fim: '22:00' }],
      timezone: 'America/Sao_Paulo',
      persona: {
        nome: 'Teste Silva',
        idade: 30,
        cidade: 'Goiânia',
        uf: 'GO',
        profissao: 'vendedor',
        interesses: ['futebol'],
        tomEscrita: { formalidade: 'informal', girias: true, emoji: 'as_vezes' },
      },
    };

    beforeEach(() => {
      mockProfileRepo.findOne.mockResolvedValue(
        JSON.parse(JSON.stringify(existing)),
      );
    });

    it('rejeita janela inválida, timezone inválido e persona inválida', async () => {
      await expect(
        service.updateProfile('inst-1', {
          janelasAtividade: [{ inicio: '25:00', fim: '26:00' }],
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateProfile('inst-1', {
          janelasAtividade: [{ inicio: '07:00', fim: '07:00' }],
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateProfile('inst-1', { timezone: 'Marte/Olympus' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateProfile('inst-1', { persona: { idade: 12 } as any }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateProfile('inst-1', { persona: { nome: '  ' } as any }),
      ).rejects.toThrow(BadRequestException);
      expect(mockProfileRepo.save).not.toHaveBeenCalled();
    });

    it('aceita edição válida', async () => {
      const saved = await service.updateProfile('inst-1', {
        janelasAtividade: [{ inicio: '08:00', fim: '21:00' }],
        timezone: 'America/Fortaleza',
      });
      expect(saved.timezone).toBe('America/Fortaleza');
      expect(mockProfileRepo.save).toHaveBeenCalled();
    });
  });

  describe('voz fixa sem repetir', () => {
    it('escolhe voz ainda não usada por outro perfil', async () => {
      mockInstanceRepo.findOne.mockResolvedValue({ id: 'inst-9' });
      mockProfileRepo.findOne.mockResolvedValue(null);
      mockProfileRepo.find.mockResolvedValue([
        {
          persona: { nome: 'A', cidade: 'X', profissao: 'Y' },
          elevenlabsVoiceId: 'voice-1',
        },
      ]);
      mockSettingsService.getGlobalSettings.mockResolvedValue({
        chipAgentElevenLabsVoiceIds: ['voice-1', 'voice-2'],
      });

      const profile = await service.generatePersona('inst-9');
      expect(profile.elevenlabsVoiceId).toBe('voice-2');
    });
  });
});
