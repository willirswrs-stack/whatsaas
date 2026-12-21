import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { AuthService, RefreshTokenRedis } from './auth.service';
import {
  Tenant,
  User,
  SubscriptionPlan,
} from '../tenants/entities/tenant.entity';
import {
  createMockRepository,
  mockTenant,
  mockUser,
  MockRepository,
} from '../../test-utils';

/**
 * P1-8: POST /auth/refresh nao existia e o frontend ja chamava a rota.
 * Estes testes usam um JwtService REAL (segredo de teste) para provar o
 * comportamento de verdade: rotacao, claim type e deteccao de reuso.
 */
describe('AuthService.refreshTokens (P1-8)', () => {
  let service: AuthService;
  let userRepo: MockRepository<User>;
  let jwtService: JwtService;
  let redisStore: Map<string, string>;
  let fakeRedis: RefreshTokenRedis;

  const tenant = mockTenant();
  const user = { ...mockUser(), tenant } as any;

  beforeEach(async () => {
    userRepo = createMockRepository<User>();
    jwtService = new JwtService({
      secret: 'refresh-spec-secret',
      signOptions: { expiresIn: '7h' },
    });

    redisStore = new Map<string, string>();
    fakeRedis = {
      get: jest.fn(async (key: string) => redisStore.get(key) ?? null),
      set: jest.fn(async (key: string, value: string) => {
        redisStore.set(key, value);
        return 'OK';
      }),
      del: jest.fn(async (key: string) => {
        const existed = redisStore.delete(key);
        return existed ? 1 : 0;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: getRepositoryToken(Tenant), useValue: createMockRepository<Tenant>() },
        { provide: getRepositoryToken(User), useValue: userRepo },
        {
          provide: getRepositoryToken(SubscriptionPlan),
          useValue: createMockRepository<SubscriptionPlan>(),
        },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    service.setRefreshRedisClient(fakeRedis);
    userRepo.findOne!.mockResolvedValue(user);
  });

  afterEach(() => jest.clearAllMocks());

  it('emite um par novo (rotacao) para um refresh token valido e registra o novo jti', async () => {
    const first = service.generateTokens(user, tenant);
    // Simula o jti registrado no login
    const firstPayload: any = jwtService.decode(first.refreshToken);
    redisStore.set(`auth:refresh:${user.id}`, firstPayload.jti);

    const result = await service.refreshTokens(first.refreshToken);

    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();
    expect(result.refreshToken).not.toBe(first.refreshToken);
    const newPayload: any = jwtService.decode(result.refreshToken);
    expect(newPayload.type).toBe('refresh');
    expect(redisStore.get(`auth:refresh:${user.id}`)).toBe(newPayload.jti);
  });

  it('rejeita access token apresentado como refresh', async () => {
    const { accessToken } = service.generateTokens(user, tenant);
    await expect(service.refreshTokens(accessToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejeita token adulterado/assinatura invalida', async () => {
    const { refreshToken } = service.generateTokens(user, tenant);
    await expect(
      service.refreshTokens(refreshToken + 'x'),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('detecta reuso de um refresh token ja rotacionado e revoga a familia', async () => {
    const first = service.generateTokens(user, tenant);
    const firstPayload: any = jwtService.decode(first.refreshToken);
    redisStore.set(`auth:refresh:${user.id}`, firstPayload.jti);

    // Primeiro uso: rotaciona normalmente
    const rotated = await service.refreshTokens(first.refreshToken);
    expect(rotated.refreshToken).toBeTruthy();

    // Reuso do token ANTIGO: deve ser recusado e a familia revogada
    await expect(service.refreshTokens(first.refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(redisStore.has(`auth:refresh:${user.id}`)).toBe(false);
  });

  it('rejeita quando o usuario nao existe mais', async () => {
    userRepo.findOne!.mockResolvedValue(null);
    const { refreshToken } = service.generateTokens(user, tenant);
    await expect(service.refreshTokens(refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('generateTokens marca access e refresh com claims type distintas', () => {
    const tokens = service.generateTokens(user, tenant);
    const access: any = jwtService.decode(tokens.accessToken);
    const refresh: any = jwtService.decode(tokens.refreshToken);
    expect(access.type).toBe('access');
    expect(refresh.type).toBe('refresh');
    expect(refresh.jti).toBeTruthy();
  });
});
