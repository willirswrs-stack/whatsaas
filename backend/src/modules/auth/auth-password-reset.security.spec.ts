import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { Tenant, User, SubscriptionPlan } from '../tenants/entities/tenant.entity';
import { createMockRepository, MockRepository } from '../../test-utils';

jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('$2b$12$hashedpassword'),
  compare: jest.fn(),
}));

/**
 * P0-1 / P0-5 — testes de regressao de seguranca:
 *  - a rota publica POST /auth/reset-password NAO pode existir (404);
 *  - seed/reset de admin SEM ADMIN_DEFAULT_PASSWORD devem falhar,
 *    nunca usar uma senha padrao conhecida.
 */
describe('P0-1: public password reset route must not exist', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const authServiceMock = {
      register: jest.fn(),
      login: jest.fn(),
      resetAdminPassword: jest.fn().mockResolvedValue({ message: 'ok' }),
      handleSocialLogin: jest.fn(),
      generateSocialExchangeCode: jest.fn(),
      exchangeSocialToken: jest.fn(),
    };
    const configMock = { get: jest.fn().mockReturnValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authServiceMock },
        { provide: ConfigService, useValue: configMock },
      ],
    }).compile();

    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('POST /auth/reset-password returns 404 (route removed)', async () => {
    await request(app.getHttpServer())
      .post('/auth/reset-password')
      .send({ email: 'admin@whatsaas.com', newPassword: 'pwned-password' })
      .expect(404);
  });

  it('AuthController has no resetPassword handler and AuthService has no resetUserPassword', () => {
    expect((AuthController.prototype as any).resetPassword).toBeUndefined();
    expect((AuthService.prototype as any).resetUserPassword).toBeUndefined();
  });

  it('POST /auth/reset-admin without the admin token is still rejected (401)', async () => {
    await request(app.getHttpServer()).post('/auth/reset-admin').expect(401);
  });
});

describe('P0-5: admin seed/reset without ADMIN_DEFAULT_PASSWORD must fail', () => {
  let service: AuthService;
  let userRepo: MockRepository<User>;
  let tenantRepo: MockRepository<Tenant>;
  let planRepo: MockRepository<SubscriptionPlan>;
  let configGet: jest.Mock;

  beforeEach(async () => {
    userRepo = createMockRepository<User>();
    tenantRepo = createMockRepository<Tenant>();
    planRepo = createMockRepository<SubscriptionPlan>();
    configGet = jest.fn().mockReturnValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: getRepositoryToken(Tenant), useValue: tenantRepo },
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(SubscriptionPlan), useValue: planRepo },
        { provide: JwtService, useValue: { sign: jest.fn() } },
        { provide: ConfigService, useValue: { get: configGet } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('seed() throws when ADMIN_DEFAULT_PASSWORD is not set', async () => {
    (planRepo.findOne as jest.Mock).mockResolvedValue(null);
    (planRepo.create as jest.Mock).mockImplementation((dto) => dto);
    (planRepo.save as jest.Mock).mockResolvedValue({});
    (userRepo.findOne as jest.Mock).mockResolvedValue(null);
    (tenantRepo.findOne as jest.Mock).mockResolvedValue(null);
    (tenantRepo.create as jest.Mock).mockImplementation((dto) => ({
      id: 'tenant-1',
      ...dto,
    }));
    (tenantRepo.save as jest.Mock).mockResolvedValue({ id: 'tenant-1' });

    await expect(service.seed()).rejects.toThrow('ADMIN_DEFAULT_PASSWORD');
    // o admin NAO pode ter sido criado com senha padrao
    expect(userRepo.save).not.toHaveBeenCalled();
  });

  it('resetAdminPassword() throws when ADMIN_DEFAULT_PASSWORD is not set', async () => {
    (userRepo.findOne as jest.Mock).mockResolvedValue({
      id: 'admin-1',
      email: 'admin@whatsaas.com',
      role: 'super_admin',
    });

    await expect(service.resetAdminPassword()).rejects.toThrow(
      'ADMIN_DEFAULT_PASSWORD',
    );
    expect(userRepo.save).not.toHaveBeenCalled();
  });

  it('resetAdminPassword() works when ADMIN_DEFAULT_PASSWORD is set', async () => {
    configGet.mockImplementation((key: string) =>
      key === 'ADMIN_DEFAULT_PASSWORD' ? 'Sup3r-Secret-Pass' : undefined,
    );
    const admin: any = {
      id: 'admin-1',
      email: 'admin@whatsaas.com',
      role: 'user',
      passwordHash: 'old-hash',
    };
    (userRepo.findOne as jest.Mock).mockResolvedValue(admin);
    (userRepo.save as jest.Mock).mockResolvedValue(admin);

    const result = await service.resetAdminPassword();

    expect(userRepo.save).toHaveBeenCalled();
    expect(admin.passwordHash).toBe('$2b$12$hashedpassword');
    expect(admin.role).toBe('super_admin');
    expect(result.message).toContain('ADMIN_DEFAULT_PASSWORD');
  });
});
