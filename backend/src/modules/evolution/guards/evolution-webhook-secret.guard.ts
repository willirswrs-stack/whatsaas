import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';

/** Comparacao em tempo constante (via digest, para nao vazar tamanho). */
function safeSecretEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a ?? '').digest();
  const db = createHash('sha256').update(b ?? '').digest();
  return timingSafeEqual(da, db);
}

/**
 * P0-6: o webhook da Evolution estava aberto — sem autenticacao, sem
 * assinatura e com o throttle desligado (@SkipThrottle), processando
 * eventos que mudam estado (conexao, mensagens, campanhas, fluxos).
 *
 * Agora a requisicao precisa provar o segredo compartilhado, aceito por:
 *   - header `x-webhook-secret: <segredo>`
 *   - header `apikey: <segredo>`
 *   - query `?secret=<segredo>` (a URL do webhook e configuravel na
 *     Evolution, entao o segredo pode ir embutido nela)
 *
 * Segredo esperado: EVOLUTION_WEBHOOK_SECRET; se nao estiver definido,
 * usa EVOLUTION_API_KEY (a chave global que a Evolution ja conhece).
 * Se NENHUM dos dois estiver configurado, tudo e recusado (fail closed).
 */
@Injectable()
export class EvolutionWebhookSecretGuard implements CanActivate {
  private readonly logger = new Logger(EvolutionWebhookSecretGuard.name);

  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();

    const expected =
      this.configService.get<string>('EVOLUTION_WEBHOOK_SECRET') ||
      this.configService.get<string>('EVOLUTION_API_KEY');

    if (!expected) {
      this.logger.error(
        'EVOLUTION_WEBHOOK_SECRET/EVOLUTION_API_KEY nao configurados — webhook recusado (fail closed)',
      );
      throw new UnauthorizedException('Webhook secret not configured');
    }

    const provided =
      (req.headers?.['x-webhook-secret'] as string) ||
      (req.headers?.['apikey'] as string) ||
      (req.query?.secret as string);

    if (!provided || typeof provided !== 'string') {
      throw new UnauthorizedException('Missing webhook secret');
    }

    if (!safeSecretEqual(provided, expected)) {
      throw new UnauthorizedException('Invalid webhook secret');
    }

    return true;
  }
}
