import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';

import { AuthService } from '../auth.service';

interface JwtPayload {
  sub: string;
  email: string;
  tenantId: string;
  role: string;
  type?: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private authService: AuthService,
    configService: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get('JWT_SECRET', 'wathsaas_jwt_secret'),
    });
  }

  async validate(payload: JwtPayload) {
    // P1-8: refresh token NAO e access token — antes os dois eram
    // indistinguiveis e o refresh (30 dias) abria qualquer rota protegida.
    if (payload.type === 'refresh') {
      throw new UnauthorizedException(
        'Refresh token cannot be used as an access token',
      );
    }
    const user = await this.authService.validateUser(payload.sub);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    return {
      userId: payload.sub,
      email: payload.email,
      tenantId: payload.tenantId,
      role: payload.role,
      tenant: user.tenant,
    };
  }
}
