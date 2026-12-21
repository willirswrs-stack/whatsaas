import { Test, TestingModule } from '@nestjs/testing';

import { ProxiesController } from './proxies.controller';
import { ProxiesService } from './proxies.service';

/**
 * These tests were ported from the old "Proxies" block of
 * instances.controller.spec.ts: proxy endpoints used to live in
 * InstancesController and migrated to ProxiesController, where the
 * tenant comes from the authenticated request (req.user.tenantId)
 * instead of an explicit argument.
 */
describe('ProxiesController', () => {
  let controller: ProxiesController;
  let proxiesService: {
    getProxies: jest.Mock;
    createProxy: jest.Mock;
  };

  beforeEach(async () => {
    proxiesService = {
      getProxies: jest.fn().mockResolvedValue([]),
      createProxy: jest
        .fn()
        .mockImplementation((_tenantId: string, data: any) =>
          Promise.resolve({ id: 'proxy-123', ...data }),
        ),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ProxiesController],
      providers: [{ provide: ProxiesService, useValue: proxiesService }],
    }).compile();

    controller = module.get<ProxiesController>(ProxiesController);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getProxies', () => {
    it('should return all proxies', async () => {
      const req = { user: { tenantId: 'tenant-123' } };

      const result = await controller.getProxies(req as any);

      expect(result).toEqual([]);
      expect(proxiesService.getProxies).toHaveBeenCalledWith('tenant-123');
    });
  });

  describe('createProxy', () => {
    it('should create a new proxy', async () => {
      const req = { user: { tenantId: 'tenant-123' } };
      const data = { host: 'proxy.com', port: 1080 };

      const result = await controller.createProxy(req as any, data);

      expect(result.id).toBe('proxy-123');
      expect(proxiesService.createProxy).toHaveBeenCalledWith(
        'tenant-123',
        data,
      );
    });
  });
});
