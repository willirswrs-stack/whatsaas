import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';

import { ProxiesService } from './proxies.service';
import { ProxyEntity } from './entities/proxy.entity';
import { ProxyProviderFactory } from './providers/proxy-provider.factory';
import { createMockRepository, MockRepository } from '../../test-utils';

/**
 * These tests were ported from the old "Proxy management" block of
 * instances.service.spec.ts: proxy CRUD used to live in InstancesService
 * and migrated to ProxiesService (findAllProxies -> getProxies).
 */
describe('ProxiesService', () => {
  let service: ProxiesService;
  let proxyRepo: MockRepository<ProxyEntity>;

  beforeEach(async () => {
    proxyRepo = createMockRepository<ProxyEntity>();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProxiesService,
        {
          provide: getRepositoryToken(ProxyEntity),
          useValue: proxyRepo,
        },
        {
          provide: ProxyProviderFactory,
          useValue: { getProvider: jest.fn() },
        },
      ],
    }).compile();

    service = module.get<ProxiesService>(ProxiesService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getProxies', () => {
    it('should return all proxies for a tenant', async () => {
      // Arrange
      const proxies = [
        { id: 'proxy-1', host: 'proxy1.com', port: 1080 },
        { id: 'proxy-2', host: 'proxy2.com', port: 1080 },
      ];
      proxyRepo.find!.mockResolvedValue(proxies);

      // Act
      const result = await service.getProxies('tenant-123');

      // Assert
      expect(result).toHaveLength(2);
      expect(proxyRepo.find).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-123' },
      });
    });
  });

  describe('createProxy', () => {
    it('should create a new proxy', async () => {
      // Arrange
      const proxyData = { host: 'newproxy.com', port: 1080 };
      proxyRepo.create!.mockImplementation((data) => ({
        id: 'new-proxy',
        ...data,
      }));
      proxyRepo.save!.mockImplementation((data) => Promise.resolve(data));

      // Act
      const result = await service.createProxy('tenant-123', proxyData);

      // Assert
      expect(result.tenantId).toBe('tenant-123');
      expect(result.host).toBe('newproxy.com');
    });
  });

  describe('assignProxy', () => {
    it('should throw NotFoundException (404) if proxy not found for the tenant', async () => {
      // Arrange
      proxyRepo.findOne!.mockResolvedValue(null);

      // Act & Assert — antes lancava Error generico (500); padronizado com deleteProxy
      await expect(
        service.assignProxy('tenant-123', 'non-existent', 'instance-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should assign the instance and save when the proxy exists', async () => {
      // Arrange
      const proxy: any = { id: 'proxy-123', tenantId: 'tenant-123', assignedInstanceId: null };
      proxyRepo.findOne!.mockResolvedValue(proxy);
      proxyRepo.save!.mockImplementation(async (p: any) => p);

      // Act
      const result = await service.assignProxy('tenant-123', 'proxy-123', 'instance-9');

      // Assert
      expect(result.assignedInstanceId).toBe('instance-9');
      expect(proxyRepo.save).toHaveBeenCalledWith(proxy);
    });
  });

  describe('deleteProxy', () => {
    it('should delete proxy if found', async () => {
      // Arrange
      const proxy = { id: 'proxy-123', tenantId: 'tenant-123' };
      proxyRepo.findOne!.mockResolvedValue(proxy);
      proxyRepo.remove!.mockResolvedValue(proxy);

      // Act
      const result = await service.deleteProxy('proxy-123', 'tenant-123');

      // Assert
      expect(result).toEqual({ success: true });
    });

    it('should throw NotFoundException if proxy not found', async () => {
      // Arrange
      proxyRepo.findOne!.mockResolvedValue(null);

      // Act & Assert
      await expect(
        service.deleteProxy('non-existent', 'tenant-123'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
