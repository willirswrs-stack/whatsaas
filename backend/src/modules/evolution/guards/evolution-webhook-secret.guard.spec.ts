import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EvolutionWebhookSecretGuard } from './evolution-webhook-secret.guard';

/**
 * P0-6 — o webhook da Evolution nao pode processar eventos sem o
 * segredo compartilhado (header x-webhook-secret, header apikey ou
 * query ?secret=), validado contra EVOLUTION_WEBHOOK_SECRET
 * (fallback: EVOLUTION_API_KEY). Sem segredo configurado: fail closed.
 */
describe('P0-6: EvolutionWebhookSecretGuard', () => {
  const SECRET = 'whsec-test-secret-123456';

  const makeGuard = (env: Record<string, string | undefined>) => {
    const config = {
      get: jest.fn((key: string) => env[key]),
    } as unknown as ConfigService;
    return new EvolutionWebhookSecretGuard(config);
  };

  const makeContext = (
    headers: Record<string, string> = {},
    query: Record<string, string> = {},
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers, query }),
      }),
    }) as unknown as ExecutionContext;

  it('rejects when no secret is provided', () => {
    const guard = makeGuard({ EVOLUTION_WEBHOOK_SECRET: SECRET });
    expect(() => guard.canActivate(makeContext())).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a wrong secret', () => {
    const guard = makeGuard({ EVOLUTION_WEBHOOK_SECRET: SECRET });
    expect(() =>
      guard.canActivate(makeContext({ 'x-webhook-secret': 'wrong-secret' })),
    ).toThrow(UnauthorizedException);
  });

  it('accepts the secret via x-webhook-secret header', () => {
    const guard = makeGuard({ EVOLUTION_WEBHOOK_SECRET: SECRET });
    expect(
      guard.canActivate(makeContext({ 'x-webhook-secret': SECRET })),
    ).toBe(true);
  });

  it('accepts the secret via apikey header', () => {
    const guard = makeGuard({ EVOLUTION_WEBHOOK_SECRET: SECRET });
    expect(guard.canActivate(makeContext({ apikey: SECRET }))).toBe(true);
  });

  it('accepts the secret via ?secret= query param', () => {
    const guard = makeGuard({ EVOLUTION_WEBHOOK_SECRET: SECRET });
    expect(guard.canActivate(makeContext({}, { secret: SECRET }))).toBe(true);
  });

  it('falls back to EVOLUTION_API_KEY when EVOLUTION_WEBHOOK_SECRET is unset', () => {
    const guard = makeGuard({ EVOLUTION_API_KEY: 'evo-global-key-789' });
    expect(
      guard.canActivate(makeContext({ apikey: 'evo-global-key-789' })),
    ).toBe(true);
    expect(() =>
      guard.canActivate(makeContext({ apikey: SECRET })),
    ).toThrow(UnauthorizedException);
  });

  it('fails closed when no secret is configured at all', () => {
    const guard = makeGuard({});
    expect(() =>
      guard.canActivate(makeContext({ 'x-webhook-secret': SECRET })),
    ).toThrow(UnauthorizedException);
  });
});
