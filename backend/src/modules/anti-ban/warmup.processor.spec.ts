import * as fs from 'fs';
import * as path from 'path';
import { WarmupProcessor } from './warmup.processor';

// Isola a cadeia real (WarmupService → instances → socks-proxy-agent ESM)
jest.mock('@nestjs/bullmq', () => ({
  Processor: () => () => undefined,
  WorkerHost: class WorkerHost {},
  OnWorkerEvent: () => () => undefined,
}));
jest.mock('../../config/bull.config', () => ({ WARMUP_QUEUE: 'warmup' }));
jest.mock('./warmup.service', () => ({ WarmupService: class WarmupService {} }));
jest.mock('../whatsapp/whatsapp-provider.factory', () => ({
  WhatsAppProviderFactory: class WhatsAppProviderFactory {},
}));
jest.mock('./human-behavior.service', () => ({
  HumanBehaviorService: class HumanBehaviorService {},
}));
jest.mock('./active-prevention.service', () => ({
  ActivePreventionService: class ActivePreventionService {},
}));
jest.mock('../ai/ai.service', () => ({ AiService: class AiService {} }));
jest.mock('../instances/entities/instance.entity', () => ({
  Instance: class Instance {},
}));

describe('WarmupProcessor (regressão conferência cega)', () => {
  const client = {
    getStatus: jest.fn(async () => ({ status: 'connected' })),
    sendPresence: jest.fn(async () => undefined),
    sendMedia: jest.fn(async () => ({ ok: true })),
    sendText: jest.fn(async () => ({ ok: true })),
    sendSticker: jest.fn(async () => ({ ok: true })),
  };
  const warmupService = {
    validateAgentMessageBeforeSend: jest.fn(async () => true),
    notifyAgentMessageSent: jest.fn(async () => undefined),
  };
  const aiService = {
    synthesizeSpeech: jest.fn(async () => Buffer.from('tts-padrao')),
  };
  const instanceRepo = {
    findOne: jest.fn(async () => ({
      id: 'inst-1',
      status: 'connected',
      instanceName: 'Chip 1',
      metaConfig: {},
    })),
    increment: jest.fn(async () => undefined),
  };

  function buildProcessor() {
    return new WarmupProcessor(
      warmupService as any,
      { getProvider: () => client } as any,
      { generateTimingMetadata: () => ({ typingDurationMs: 100 }) } as any,
      { applyPrevention: jest.fn(async () => undefined) } as any,
      aiService as any,
      instanceRepo as any,
    );
  }

  function job(data: any) {
    return {
      name: 'execute-warmup-message',
      data: {
        instanceId: 'inst-1',
        instanceName: 'Chip 1',
        toPhone: '5511999990002',
        content: 'fala aí',
        provider: 'evolution',
        tenantId: 'tenant-1',
        ...data,
      },
    } as any;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    warmupService.validateAgentMessageBeforeSend.mockResolvedValue(true);
    aiService.synthesizeSpeech.mockResolvedValue(Buffer.from('tts-padrao'));
    client.getStatus.mockResolvedValue({ status: 'connected' });
  });

  it('áudio do agente com mediaUrl: usa o arquivo, NÃO re-sintetiza', async () => {
    const dir = path.join(process.cwd(), 'uploads', 'temp_warmup');
    fs.mkdirSync(dir, { recursive: true });
    const filename = `agent_voice_test_${Date.now()}.mp3`;
    const filepath = path.join(dir, filename);
    fs.writeFileSync(filepath, Buffer.from('voz-fixa-da-persona'));
    try {
      const processor = buildProcessor();
      await processor.process(
        job({
          msgType: 'audio',
          isAudio: true,
          mediaUrl: `/uploads/temp_warmup/${filename}`,
          agentGuardProfileIds: ['profile-1'],
        }),
      );
      expect(aiService.synthesizeSpeech).not.toHaveBeenCalled();
      expect(client.sendMedia).toHaveBeenCalledWith(
        'Chip 1',
        '5511999990002',
        expect.objectContaining({
          type: 'audio',
          url: Buffer.from('voz-fixa-da-persona').toString('base64'),
        }),
      );
    } finally {
      fs.unlinkSync(filepath);
    }
  });

  it('áudio sem mediaUrl: síntese padrão com voz determinística por instância', async () => {
    const processor = buildProcessor();
    await processor.process(job({ msgType: 'audio', isAudio: true }));
    await processor.process(job({ msgType: 'audio', isAudio: true }));
    expect(aiService.synthesizeSpeech).toHaveBeenCalledTimes(2);
    const voices = aiService.synthesizeSpeech.mock.calls.map((c: any[]) => c[1]);
    expect(voices[0]).toBe(voices[1]); // mesma voz, não aleatória
  });

  it('trava fechada na revalidação: não envia e não lança (sem retry)', async () => {
    warmupService.validateAgentMessageBeforeSend.mockResolvedValue(false);
    const processor = buildProcessor();
    const result = await processor.process(
      job({ msgType: 'text', agentGuardProfileIds: ['profile-1'] }),
    );
    expect(result).toEqual({ success: false, reason: 'agent_guard_blocked' });
    expect(client.sendText).not.toHaveBeenCalled();
    expect(client.sendMedia).not.toHaveBeenCalled();
  });

  it('após enviar turno do agente, notifica registro da sessão', async () => {
    const agentSession = { sessionId: 's1', profileId: 'profile-1' };
    const processor = buildProcessor();
    await processor.process(
      job({
        msgType: 'text',
        agentGuardProfileIds: ['profile-1'],
        agentSession,
      }),
    );
    expect(client.sendText).toHaveBeenCalled();
    expect(warmupService.notifyAgentMessageSent).toHaveBeenCalledWith(
      agentSession,
    );
  });
});
