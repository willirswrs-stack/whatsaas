import { Test, TestingModule } from '@nestjs/testing';
import { WarmupService, MATURE_LIMIT } from './warmup.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Instance } from '../instances/entities/instance.entity';
import { InstancesService } from '../instances/instances.service';
import { AiService } from '../ai/ai.service';
import { ElevenLabsService } from '../ai/elevenlabs.service';
import { HumanBehaviorService } from './human-behavior.service';
import { EventsGateway } from '../events/events.gateway';
import { WhatsAppProviderFactory } from '../whatsapp/whatsapp-provider.factory';
import { GroupWarmupService } from './group-warmup.service';
import { WARMUP_QUEUE } from '../../config/bull.config';

// Mock Repository
const mockInstanceRepo = {
  find: jest.fn(),
  update: jest.fn(),
};

// Mock Queue
const mockQueue = {
  add: jest.fn(),
  getRepeatableJobs: jest.fn().mockResolvedValue([]),
  removeRepeatableByKey: jest.fn(),
};

describe('WarmupService', () => {
  let service: WarmupService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WarmupService,
        {
          provide: getRepositoryToken(Instance),
          useValue: mockInstanceRepo,
        },
        {
          provide: `BullQueue_${WARMUP_QUEUE}`,
          useValue: mockQueue,
        },
        {
          provide: InstancesService,
          useValue: {
            findAll: jest.fn(),
            getStatus: jest.fn(),
          },
        },
        {
          provide: AiService,
          useValue: {
            generateWarmupConversation: jest.fn(),
            synthesizeSpeech: jest.fn(),
          },
        },
        {
          provide: ElevenLabsService,
          useValue: {
            hasKey: jest.fn(),
            synthesizeSpeech: jest.fn(),
          },
        },
        {
          provide: HumanBehaviorService,
          useValue: {
            generateTimingMetadata: jest.fn(),
          },
        },
        {
          provide: EventsGateway,
          useValue: {
            emitToTenant: jest.fn(),
          },
        },
        {
          provide: WhatsAppProviderFactory,
          useValue: {
            getProvider: jest.fn(),
          },
        },
        {
          provide: GroupWarmupService,
          useValue: {
            processGroupWarmupForInstance: jest
              .fn()
              .mockResolvedValue({ success: false, message: 'mock' }),
          },
        },
      ],
    }).compile();

    service = module.get<WarmupService>(WarmupService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // =========================================================================
  // WARMUP ADVANCEMENT
  // =========================================================================

  describe('advanceInstanceWarmup', () => {
    it('should advance to next day if schedule exists', async () => {
      const instance = {
        id: 'inst-1',
        instanceName: 'test',
        status: 'connected',
        warmupEnabled: true,
        warmupDay: 1, // Currently on Day 1
      } as Instance;

      // Run
      const result = await service.advanceInstanceWarmup(instance);

      // Expect: day advances and the daily limit is the day-2 schedule
      // limit with the designed ±15% randomization applied
      expect(result).toBe('advanced');
      expect(mockInstanceRepo.update).toHaveBeenCalledWith(
        'inst-1',
        expect.objectContaining({
          warmupDay: 2, // Should advance to Day 2
          dailySent: 0,
        }),
      );
      const baseLimit = service.getScheduleForInstance(instance, 2).limit;
      const writtenLimit = mockInstanceRepo.update.mock.calls[0][1].dailyLimit;
      expect(writtenLimit).toBeGreaterThanOrEqual(Math.floor(baseLimit * 0.85));
      expect(writtenLimit).toBeLessThanOrEqual(Math.ceil(baseLimit * 1.15));
    });

    it('should keep advancing with MATURE_LIMIT after the last warmup day', async () => {
      // Default profile (cold_outbound) has maxDays = 60; beyond that the
      // dynamic schedule uses MATURE_LIMIT as the base and the instance
      // keeps warming (no graduation/disable step anymore)
      const instance = {
        id: 'inst-ready',
        instanceName: 'test',
        status: 'connected',
        warmupEnabled: true,
        warmupDay: 60, // On the last warmup day
      } as Instance;

      // Run
      const result = await service.advanceInstanceWarmup(instance);

      // Expect
      expect(result).toBe('advanced');
      expect(mockInstanceRepo.update).toHaveBeenCalledWith(
        'inst-ready',
        expect.objectContaining({
          warmupDay: 61,
          dailySent: 0,
        }),
      );
      const updateArg = mockInstanceRepo.update.mock.calls[0][1];
      expect(updateArg).not.toHaveProperty('warmupEnabled');
      expect(updateArg.dailyLimit).toBeGreaterThanOrEqual(
        Math.floor(MATURE_LIMIT * 0.85),
      );
      expect(updateArg.dailyLimit).toBeLessThanOrEqual(
        Math.ceil(MATURE_LIMIT * 1.15),
      );
    });

    it('should NOT advance if instance is disconnected', async () => {
      const instance = {
        id: 'inst-down',
        instanceName: 'test',
        status: 'disconnected',
        warmupEnabled: true,
        warmupDay: 5,
      } as Instance;

      // Run
      const result = await service.advanceInstanceWarmup(instance);

      // Expect
      expect(result).toBe('no-change');
      expect(mockInstanceRepo.update).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // ROUTINE EXECUTION
  // =========================================================================

  describe('executeDailyWarmupRoutine', () => {
    it('should process all eligible instances', async () => {
      // Setup mock to return 2 instances
      mockInstanceRepo.find.mockResolvedValue([
        { id: '1', status: 'connected', warmupDay: 1 },
        { id: '2', status: 'connected', warmupDay: 5 },
      ]);

      // Run
      const result = await service.executeDailyWarmupRoutine();

      // Expect
      expect(result.advanced).toBe(2);
      expect(mockInstanceRepo.update).toHaveBeenCalledTimes(2);
    });
  });

  // =========================================================================
  // SCHEDULING
  // =========================================================================

  describe('scheduleDailyJob', () => {
    it('should add repeatable job to queue', async () => {
      await service.scheduleDailyJob();

      expect(mockQueue.add).toHaveBeenCalledWith(
        'daily-warmup-routine',
        {},
        expect.objectContaining({
          repeat: expect.objectContaining({
            pattern: '0 4 * * *',
          }),
        }),
      );
    });
  });
});
