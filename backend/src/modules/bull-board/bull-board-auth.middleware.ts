import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, timingSafeEqual } from 'crypto';
import { NextFunction, Request, Response } from 'express';

/** Comparacao em tempo constante (via digest, para nao vazar tamanho). */
export function safeSecretEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a ?? '').digest();
  const db = createHash('sha256').update(b ?? '').digest();
  return timingSafeEqual(da, db);
}

/**
 * P0-4: o Bull Board (/api/v1/queues) estava montado SEM autenticacao —
 * qualquer um que alcancasse a API podia ver e manipular as filas de envio.
 *
 * Acesso legitimo (qualquer um dos dois):
 *  1. JWT Bearer de um usuario com role 'super_admin' (mesmo criterio do
 *     AdminGuard do projeto);
 *  2. Basic Auth com BULL_BOARD_USERNAME / BULL_BOARD_PASSWORD definidos
 *     no ambiente (padrao recomendado para painéis Bull Board).
 * Sem nenhum dos dois validos -> 401 (fail closed).
 */
@Injectable()
export class BullBoardAuthMiddleware implements NestMiddleware {
  private readonly logger = new Logger(BullBoardAuthMiddleware.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  use(req: Request, res: Response, next: NextFunction) {
    const auth = (req.headers['authorization'] as string) || '';

    // 1) JWT Bearer de super_admin
    if (auth.startsWith('Bearer ')) {
      try {
        const payload = this.jwtService.verify(auth.slice(7));
        if (payload && payload.role === 'super_admin') {
          return next();
        }
      } catch {
        // token invalido/expirado — tenta o proximo metodo e falha no fim
      }
    }

    // 2) Basic Auth via env
    const boardUser = this.configService.get<string>('BULL_BOARD_USERNAME');
    const boardPass = this.configService.get<string>('BULL_BOARD_PASSWORD');
    if (boardUser && boardPass && auth.startsWith('Basic ')) {
      let decoded = '';
      try {
        decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
      } catch {
        decoded = '';
      }
      const sep = decoded.indexOf(':');
      if (sep > -1) {
        const user = decoded.slice(0, sep);
        const pass = decoded.slice(sep + 1);
        if (safeSecretEqual(user, boardUser) && safeSecretEqual(pass, boardPass)) {
          return next();
        }
      }
    }

    this.logger.warn(
      `Bull Board access denied for ${req.method} ${req.originalUrl || req.url}`,
    );
    res.setHeader('WWW-Authenticate', 'Basic realm="WhatSaas Queues"');
    res.status(401).json({
      statusCode: 401,
      message: 'Authentication required to access the queue board',
    });
  }
}
