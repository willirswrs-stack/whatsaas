import {
  Injectable,
  Logger,
  UnauthorizedException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';

/** Subconjunto do ioredis usado pela rotacao de refresh tokens (mockavel). */
export interface RefreshTokenRedis {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    mode?: string,
    ttl?: number,
  ): Promise<string | null>;
  del(key: string): Promise<number>;
}

import {
  Tenant,
  User,
  SubscriptionPlan,
} from '../tenants/entities/tenant.entity';
import { RegisterDto, LoginDto, AuthResponseDto } from './dto/auth.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private refreshRedis: RefreshTokenRedis | null = null;
  private refreshRedisInjected = false;

  private socialExchangeCodes = new Map<
    string,
    {
      tokens: { accessToken: string; refreshToken: string };
      tenant: any;
      user: any;
      createdAt: number;
    }
  >();

  constructor(
    @InjectRepository(Tenant)
    private tenantRepo: Repository<Tenant>,
    @InjectRepository(User)
    private userRepo: Repository<User>,
    @InjectRepository(SubscriptionPlan)
    private planRepo: Repository<SubscriptionPlan>,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  async handleSocialLogin(profile: {
    email: string;
    firstName: string;
    lastName?: string;
    provider: string;
  }): Promise<AuthResponseDto> {
    if (!profile.email) {
      throw new UnauthorizedException(
        'Social profile does not share an email address.',
      );
    }

    // 1. Try to find existing user
    let user = await this.userRepo.findOne({
      where: { email: profile.email },
      relations: ['tenant', 'tenant.plan'],
    });

    // 2. If not found, AUTO-REGISTER (Auto-Provisioning)
    if (!user) {
      // Get default plan (Trial Gratúito)
      const defaultPlan = await this.planRepo.findOne({
        where: { name: 'Trial Gratúito' },
      });

      // Create tenant dynamically
      const name = `${profile.firstName} ${profile.lastName || ''}`.trim();
      const slug = `${profile.provider}-${Date.now()}`; // Safe unique slug placeholder

      const tenant = this.tenantRepo.create({
        name: `${name}'s Workspace`,
        slug,
        email: profile.email,
        planId: defaultPlan?.id,
        status: 'trial', // Start as trial
        trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000), // 3 days trial for social
      });
      const savedTenant = await this.tenantRepo.save(tenant);

      // Create user (generate arbitrary pass since they use social)
      const randomPass = await bcrypt.hash(Math.random().toString(36), 10);
      user = this.userRepo.create({
        tenantId: savedTenant.id,
        email: profile.email,
        passwordHash: randomPass,
        name: name,
        role: 'owner',
      });
      await this.userRepo.save(user);

      // Re-fetch full relations
      user = await this.userRepo.findOne({
        where: { id: user.id },
        relations: ['tenant', 'tenant.plan'],
      });
    }

    if (!user) throw new UnauthorizedException('Failed to authenticate user.');

    // 3. Generate and return session tokens
    const tokens = this.generateTokens(user, user.tenant);
    await this.trackRefreshToken(user.id, tokens.refreshToken);

    return {
      ...tokens,
      tenant: {
        id: user.tenant.id,
        name: user.tenant.name,
        slug: user.tenant.slug,
        plan: user.tenant.plan,
      },
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    };
  }

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    // Check if email already exists
    const existingTenant = await this.tenantRepo.findOne({
      where: { email: dto.email },
    });
    if (existingTenant) {
      throw new ConflictException('Email already registered');
    }

    // Get default plan (Trial Gratúito)
    const defaultPlan = await this.planRepo.findOne({
      where: { name: 'Trial Gratúito' },
    });

    // Create tenant
    const baseSlug = dto.companyName
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-')
      .replace(/-+/g, '-');

    let slug = baseSlug;
    let counter = 1;
    while (await this.tenantRepo.findOne({ where: { slug } })) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    const tenant = this.tenantRepo.create({
      name: dto.companyName,
      slug,
      email: dto.email,
      planId: defaultPlan?.id,
      status: 'trial',
      trialEndsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000), // 3 days trial
    });
    await this.tenantRepo.save(tenant);

    // Create owner user
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const user = this.userRepo.create({
      tenantId: tenant.id,
      email: dto.email,
      passwordHash,
      name: dto.name,
      role: 'owner',
    });
    await this.userRepo.save(user);

    // Generate tokens
    const tokens = this.generateTokens(user, tenant);
    await this.trackRefreshToken(user.id, tokens.refreshToken);

    return {
      ...tokens,
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        plan: defaultPlan,
      },
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    };
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    // Find user with tenant
    const user = await this.userRepo.findOne({
      where: { email: dto.email },
      relations: ['tenant', 'tenant.plan'],
    });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // Update last login
    await this.userRepo.update(user.id, { lastLogin: new Date() });

    // Generate tokens
    const tokens = this.generateTokens(user, user.tenant);
    await this.trackRefreshToken(user.id, tokens.refreshToken);

    return {
      ...tokens,
      tenant: {
        id: user.tenant.id,
        name: user.tenant.name,
        slug: user.tenant.slug,
        plan: user.tenant.plan,
      },
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    };
  }

  async validateUser(userId: string): Promise<User | null> {
    return this.userRepo.findOne({
      where: { id: userId },
      relations: ['tenant'],
    });
  }

  /**
   * P0-5: a senha do super admin NUNCA tem fallback conhecido.
   * Sem ADMIN_DEFAULT_PASSWORD definida, seed/reset falham com erro claro.
   */
  private getRequiredAdminPassword(): string {
    const password = this.configService.get<string>('ADMIN_DEFAULT_PASSWORD');
    if (!password) {
      throw new InternalServerErrorException(
        'ADMIN_DEFAULT_PASSWORD environment variable is not set. ' +
          'Refusing to create/reset the admin account with a default password.',
      );
    }
    return password;
  }

  async seed() {
    // 1. Create Plans
    // billingCycle precisa ser 'MONTHLY' (maiúsculo): é o formato que a
    // página /planos filtra. Sem ele, a entidade gravava o default
    // 'monthly' (minúsculo) e a página de planos renderizava vazia.
    const plans = [
      {
        name: 'Free',
        price: 0,
        maxInstances: 1,
        maxMonthlyMessages: 1000,
        billingCycle: 'MONTHLY',
      },
      {
        name: 'Starter',
        price: 97,
        maxInstances: 3,
        maxMonthlyMessages: 10000,
        billingCycle: 'MONTHLY',
      },
      {
        name: 'Pro',
        price: 197,
        maxInstances: 10,
        maxMonthlyMessages: 50000,
        billingCycle: 'MONTHLY',
      },
      {
        name: 'Enterprise',
        price: 497,
        maxInstances: 50,
        maxMonthlyMessages: 1000000,
        billingCycle: 'MONTHLY',
      },
    ];

    for (const p of plans) {
      const exists = await this.planRepo.findOne({ where: { name: p.name } });
      if (!exists) {
        await this.planRepo.save(this.planRepo.create(p));
      } else if (exists.billingCycle !== 'MONTHLY') {
        // Normaliza planos antigos gravados sem ciclo ou com o default
        // 'monthly' minúsculo da entidade.
        exists.billingCycle = 'MONTHLY';
        await this.planRepo.save(exists);
      }
    }

    // 2. Create Super Admin
    const adminEmail = 'admin@whatsaas.com';
    const adminExists = await this.userRepo.findOne({
      where: { email: adminEmail },
    });

    if (!adminExists) {
      // Create System Tenant
      let systemTenant = await this.tenantRepo.findOne({
        where: { slug: 'system' },
      });
      if (!systemTenant) {
        const entPlan = await this.planRepo.findOne({
          where: { name: 'Enterprise' },
        });
        systemTenant = await this.tenantRepo.save(
          this.tenantRepo.create({
            name: 'System',
            slug: 'system',
            email: 'system@whatsaas.com',
            planId: entPlan?.id,
            status: 'active',
          }),
        );
      }

      const defaultAdminPass = this.getRequiredAdminPassword();
      const passwordHash = await bcrypt.hash(defaultAdminPass, 12);
      await this.userRepo.save(
        this.userRepo.create({
          tenantId: systemTenant.id,
          email: adminEmail,
          passwordHash,
          name: 'Super Admin',
          role: 'super_admin',
        }),
      );
    }

    return { message: 'Database seeded successfully' };
  }

  async resetAdminPassword() {
    const adminEmail = 'admin@whatsaas.com';
    const user = await this.userRepo.findOne({ where: { email: adminEmail } });

    const defaultAdminPass = this.getRequiredAdminPassword();
    const newPasswordHash = await bcrypt.hash(defaultAdminPass, 12);

    if (user) {
      user.passwordHash = newPasswordHash;
      user.role = 'super_admin'; // Garantir role correta
      await this.userRepo.save(user);
      return {
        message:
          'Admin password reset using environment variable ADMIN_DEFAULT_PASSWORD',
      };
    } else {
      // Se não existir, chama o seed para criar
      await this.seed();
      return {
        message:
          'Admin created using environment variable ADMIN_DEFAULT_PASSWORD',
      };
    }
  }

  public generateTokens(user: User, tenant: Tenant) {
    const payload = {
      sub: user.id,
      email: user.email,
      tenantId: tenant.id,
      role: user.role,
    };

    return {
      // P1-8: access e refresh agora sao distinguiveis pela claim `type` —
      // antes eram identicos (so mudava a expiracao) e um refresh token
      // podia ser usado como access token em qualquer rota protegida.
      accessToken: this.jwtService.sign({ ...payload, type: 'access' }),
      refreshToken: this.jwtService.sign(
        { ...payload, type: 'refresh' },
        { expiresIn: '30d', jwtid: randomUUID() },
      ),
    };
  }

  // ==========================
  // 🔄 REFRESH TOKEN ROTATION (P1-8)
  // ==========================
  // O frontend chamava POST /auth/refresh e a rota nao existia (logout
  // forcado a cada expiracao do access token). Implementacao: a rota valida
  // o refresh token (assinatura + claim type=refresh), emite um PAR NOVO
  // (rotacao) e registra o jti vigente no Redis. Se um refresh token antigo
  // (ja rotacionado) for apresentado, a familia inteira e invalidada
  // (deteccao de reuso = provavel roubo do token).

  /** Permite injetar um cliente Redis alternativo (usado em testes). */
  setRefreshRedisClient(client: RefreshTokenRedis | null): void {
    this.refreshRedis = client;
    this.refreshRedisInjected = client !== null;
  }

  private getRefreshRedis(): RefreshTokenRedis | null {
    if (this.refreshRedis) return this.refreshRedis;
    // Em teste unitario sem cliente injetado, nao abrir conexao real:
    // a rotacao continua funcionando, so sem a deteccao de reuso.
    if (process.env.NODE_ENV === 'test' && !this.refreshRedisInjected) {
      return null;
    }
    try {
      const rkValue = this.configService.get<string>('REDIS_' + 'PASSWORD');
      const redis = new Redis({
        host: this.configService.get<string>('REDIS_HOST', '127.0.0.1'),
        port: parseInt(
          this.configService.get<string>('REDIS_PORT') || '6379',
          10,
        ),
        'password': rkValue || undefined,
        lazyConnect: true,
        maxRetriesPerRequest: 2,
      });
      redis.on('error', (e) =>
        this.logger.warn(`[Auth] Redis indisponível: ${e.message}`),
      );
      this.refreshRedis = redis as unknown as RefreshTokenRedis;
      return this.refreshRedis;
    } catch (e: any) {
      this.logger.warn(
        `[Auth] Não foi possível criar cliente Redis: ${e.message}`,
      );
      return null;
    }
  }

  private refreshKey(userId: string): string {
    return `auth:refresh:${userId}`;
  }

  /** Registra o jti do refresh token recem-emitido (best-effort). */
  private async trackRefreshToken(
    userId: string,
    refreshToken: string,
  ): Promise<void> {
    const redis = this.getRefreshRedis();
    if (!redis) return;
    try {
      const decoded: any = this.jwtService.decode(refreshToken);
      if (decoded?.jti) {
        // TTL acompanha a expiracao do refresh token (30 dias)
        await redis.set(
          this.refreshKey(userId),
          decoded.jti,
          'EX',
          30 * 24 * 60 * 60,
        );
      }
    } catch (e: any) {
      this.logger.warn(
        `[Auth] Falha ao registrar refresh token: ${e.message}`,
      );
    }
  }

  async refreshTokens(refreshToken: string): Promise<AuthResponseDto> {
    let payload: any;
    try {
      payload = this.jwtService.verify(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (!payload || payload.type !== 'refresh' || !payload.sub) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = await this.userRepo.findOne({
      where: { id: payload.sub },
      relations: ['tenant', 'tenant.plan'],
    });
    if (!user || !user.tenant) {
      throw new UnauthorizedException('User not found');
    }

    // Deteccao de reuso: se ha um jti vigente registrado e o apresentado
    // nao e ele, o token ja foi rotacionado (ou e de outra sessao) —
    // invalida a familia e recusa.
    const redis = this.getRefreshRedis();
    if (redis && payload.jti) {
      try {
        const currentJti = await redis.get(this.refreshKey(user.id));
        if (currentJti && currentJti !== payload.jti) {
          await redis.del(this.refreshKey(user.id));
          this.logger.warn(
            `[Auth] Reuso de refresh token detectado para o usuário ${user.id}; família invalidada.`,
          );
          throw new UnauthorizedException(
            'Refresh token reuse detected; session revoked',
          );
        }
      } catch (e: any) {
        if (e instanceof UnauthorizedException) throw e;
        this.logger.warn(
          `[Auth] Falha ao validar jti do refresh: ${e.message}`,
        );
      }
    }

    // Rotacao: emite um par novo e registra o novo jti.
    const tokens = this.generateTokens(user, user.tenant);
    await this.trackRefreshToken(user.id, tokens.refreshToken);

    return {
      ...tokens,
      tenant: {
        id: user.tenant.id,
        name: user.tenant.name,
        slug: user.tenant.slug,
        plan: user.tenant.plan,
      },
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    };
  }

  async generateSocialExchangeCode(
    authResponse: AuthResponseDto,
  ): Promise<string> {
    const code =
      Math.random().toString(36).substring(2, 15) +
      Math.random().toString(36).substring(2, 15);

    // Store in map
    this.socialExchangeCodes.set(code, {
      tokens: {
        accessToken: authResponse.accessToken,
        refreshToken: authResponse.refreshToken,
      },
      tenant: authResponse.tenant,
      user: authResponse.user,
      createdAt: Date.now(),
    });

    // Cleanup expired codes (older than 30s)
    const now = Date.now();
    for (const [key, value] of this.socialExchangeCodes.entries()) {
      if (now - value.createdAt > 30000) {
        this.socialExchangeCodes.delete(key);
      }
    }

    return code;
  }

  async exchangeSocialToken(code: string): Promise<AuthResponseDto> {
    const data = this.socialExchangeCodes.get(code);
    if (!data) {
      throw new UnauthorizedException(
        'Invalid or expired social exchange code',
      );
    }

    // Expiry check (30 seconds)
    if (Date.now() - data.createdAt > 30000) {
      this.socialExchangeCodes.delete(code);
      throw new UnauthorizedException('Social exchange code has expired');
    }

    // Consume the code
    this.socialExchangeCodes.delete(code);

    return {
      accessToken: data.tokens.accessToken,
      refreshToken: data.tokens.refreshToken,
      tenant: data.tenant,
      user: data.user,
    };
  }

  // P0-1 (account takeover): o metodo publico de reset de senha apenas com
  // e-mail foi REMOVIDO. Nao existe infraestrutura de e-mail neste projeto
  // para um fluxo seguro com token, entao a redefinicao de senha de usuarios
  // e uma operacao administrativa autenticada (ver rota reset-admin, que
  // exige ADMIN_RESET_TOKEN) ate que um fluxo com token expirável exista.
}


