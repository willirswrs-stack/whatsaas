import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { InboxService } from './inbox.service';
import { Message } from './entities/message.entity';
import { Contact } from '../contacts/entities/contact.entity';
import { Instance } from '../instances/entities/instance.entity';
import { WhatsAppProviderFactory } from '../whatsapp/whatsapp-provider.factory';
import { createMockRepository, MockRepository } from '../../test-utils';

/**
 * P1-10: o modulo inbox (caixa de entrada unificada) nao tinha testes.
 * Foco: idempotencia por wamid, retencao de 90 dias e contagem de nao lidas.
 */
describe('InboxService', () => {
  let service: InboxService;
  let messageRepo: MockRepository<Message>;

  beforeEach(async () => {
    messageRepo = createMockRepository<Message>();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InboxService,
        { provide: getRepositoryToken(Message), useValue: messageRepo },
        {
          provide: getRepositoryToken(Contact),
          useValue: createMockRepository<Contact>(),
        },
        {
          provide: getRepositoryToken(Instance),
          useValue: createMockRepository<Instance>(),
        },
        { provide: WhatsAppProviderFactory, useValue: { getProvider: jest.fn() } },
      ],
    }).compile();

    service = module.get<InboxService>(InboxService);
  });

  afterEach(() => jest.clearAllMocks());

  it('saveMessage persiste mensagem nova com expiracao de 90 dias', async () => {
    messageRepo.findOne!.mockResolvedValue(null);
    messageRepo.create!.mockImplementation((data: any) => data);
    messageRepo.save!.mockImplementation(async (data: any) => ({
      id: 'msg-1',
      ...data,
    }));

    const before = Date.now();
    const result = await service.saveMessage({
      tenantId: 'tenant-1',
      remoteJid: '5511999999999@s.whatsapp.net',
      wamid: 'wamid.1',
      direction: 'inbound' as any,
      content: 'oi',
    });

    expect(result).not.toBeNull();
    expect(result!.status).toBe('received');
    const expiresAt = (result as any).expiresAt as Date;
    const expected = before + 90 * 24 * 60 * 60 * 1000;
    expect(Math.abs(expiresAt.getTime() - expected)).toBeLessThan(5000);
  });

  it('saveMessage e idempotente: wamid repetido devolve a mensagem existente sem salvar de novo', async () => {
    const existing = { id: 'msg-0', wamid: 'wamid.1' };
    messageRepo.findOne!.mockResolvedValue(existing);

    const result = await service.saveMessage({
      tenantId: 'tenant-1',
      remoteJid: '5511999999999@s.whatsapp.net',
      wamid: 'wamid.1',
      direction: 'inbound' as any,
      content: 'oi de novo',
    });

    expect(result).toBe(existing);
    expect(messageRepo.save).not.toHaveBeenCalled();
  });

  it('saveMessage devolve null em erro de duplicidade de corrida (23505) sem propagar', async () => {
    messageRepo.findOne!.mockResolvedValue(null);
    messageRepo.create!.mockImplementation((data: any) => data);
    messageRepo.save!.mockRejectedValue({ code: '23505', message: 'duplicate' });

    const result = await service.saveMessage({
      tenantId: 'tenant-1',
      remoteJid: '5511999999999@s.whatsapp.net',
      wamid: 'wamid.2',
      direction: 'inbound' as any,
      content: 'oi',
    });

    expect(result).toBeNull();
  });

  it('getUnreadCount conta so inbound recebidas do tenant', async () => {
    messageRepo.count!.mockResolvedValue(7);

    const count = await service.getUnreadCount('tenant-1');

    expect(count).toBe(7);
    expect(messageRepo.count).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-1', direction: 'inbound', status: 'received' },
    });
  });

  it('cleanupExpiredMessages devolve a quantidade removida', async () => {
    messageRepo.delete!.mockResolvedValue({ affected: 3, raw: [] });

    const deleted = await service.cleanupExpiredMessages();

    expect(deleted).toBe(3);
    expect(messageRepo.delete).toHaveBeenCalled();
  });
});
