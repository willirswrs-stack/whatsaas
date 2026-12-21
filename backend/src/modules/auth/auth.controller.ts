import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  Get,
  Req,
  Res,
  UseGuards,
  Headers,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';

import { AuthService } from './auth.service';
import {
  RegisterDto,
  LoginDto,
  AuthResponseDto,
  RefreshTokenDto,
  SocialExchangeTokenDto,
} from './dto/auth.dto';
import { Throttle } from '@nestjs/throttler';


@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private configService: ConfigService,
  ) {}

  // P2-2 (parcial): o registro publico segue aberto (decisao de produto —
  // verificacao de e-mail/captcha/convite — pendente do Willian), mas com
  // throttle proprio bem mais estrito que o global, como barreira de abuso.
  @Throttle({ default: { limit: 10, ttl: 3600000 } })
  @Post('register')
  @ApiOperation({ summary: 'Register a new tenant and user' })
  @ApiResponse({ status: 201, description: 'Registration successful' })
  @ApiResponse({ status: 409, description: 'Email already registered' })
  async register(@Body() dto: RegisterDto): Promise<AuthResponseDto> {
    return this.authService.register(dto);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login with email and password' })
  @ApiResponse({ status: 200, description: 'Login successful' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  async login(@Body() dto: LoginDto): Promise<AuthResponseDto> {
    return this.authService.login(dto);
  }

  // P1-8: a rota POST /auth/refresh NAO existia e o frontend ja a chamava
  // a cada 401 — sessao expirava com logout forcado. Agora existe de
  // verdade, com rotacao + deteccao de reuso (ver AuthService.refreshTokens).
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange a refresh token for a new token pair' })
  @ApiResponse({ status: 200, description: 'Tokens rotated successfully' })
  @ApiResponse({ status: 401, description: 'Invalid or expired refresh token' })
  async refresh(@Body() dto: RefreshTokenDto): Promise<AuthResponseDto> {
    return this.authService.refreshTokens(dto.refreshToken);
  }

  // P0-1 (account takeover): a rota publica POST /auth/reset-password foi
  // REMOVIDA — ela trocava a senha de qualquer conta apenas com o e-mail.
  // Sem infraestrutura de e-mail para um fluxo com token expirável, o reset
  // fica restrito a operacao administrativa autenticada (reset-admin abaixo,
  // protegida por ADMIN_RESET_TOKEN). A rota retorna 404, como no patch de
  // producao de 06/12/2026.

  @Post('reset-admin')
  @ApiOperation({ summary: 'Force reset admin password' })
  async resetAdmin(@Headers('x-admin-reset-token') token: string) {
    const expectedToken = this.configService.get<string>('ADMIN_RESET_TOKEN');
    if (!expectedToken || token !== expectedToken) {
      throw new UnauthorizedException('Invalid or missing admin reset token');
    }
    return this.authService.resetAdminPassword();
  }



  // ==========================
  // 🌐 SOCIAL LOGIN ROUTES
  // ==========================

  // 1. GOOGLE
  @Get('google')
  @UseGuards(AuthGuard('google'))
  async googleAuth(@Req() req) {}

  @Get('google/callback')
  @UseGuards(AuthGuard('google'))
  async googleAuthRedirect(@Req() req, @Res() res: any) {
    return this.handleSocialRedirect(req, res);
  }

  // 2. FACEBOOK
  @Get('facebook')
  @UseGuards(AuthGuard('facebook'))
  async facebookAuth(@Req() req) {}

  @Get('facebook/callback')
  @UseGuards(AuthGuard('facebook'))
  async facebookAuthRedirect(@Req() req, @Res() res: any) {
    return this.handleSocialRedirect(req, res);
  }

  // 3. GITHUB
  @Get('github')
  @UseGuards(AuthGuard('github'))
  async githubAuth(@Req() req) {}

  @Get('github/callback')
  @UseGuards(AuthGuard('github'))
  async githubAuthRedirect(@Req() req, @Res() res: any) {
    return this.handleSocialRedirect(req, res);
  }

  @Post('social/token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Exchange a temporary social auth code for JWT tokens',
  })
  @ApiResponse({ status: 200, description: 'Token exchange successful' })
  @ApiResponse({ status: 401, description: 'Invalid or expired code' })
  async exchangeSocialToken(
    @Body() dto: SocialExchangeTokenDto,
  ): Promise<AuthResponseDto> {
    return this.authService.exchangeSocialToken(dto.code);
  }

  // Reusable logic to generate session and shoot user back to Frontend
  private async handleSocialRedirect(req: any, res: any) {
    try {
      // req.user here is the profile parsed by Passport strategy
      const result = await this.authService.handleSocialLogin(req.user);

      const frontendUrl = this.configService.get(
        'FRONTEND_URL',
        'http://localhost:3000',
      );

      // Generate secure temp exchange code
      const code = await this.authService.generateSocialExchangeCode(result);

      // Pass ONLY the code in query to simulate auto-login on UI side
      const redirectUri = `${frontendUrl}/login/callback?code=${code}`;

      return res.redirect(redirectUri);
    } catch (err) {
      const frontendUrl = this.configService.get(
        'FRONTEND_URL',
        'http://localhost:3000',
      );
      return res.redirect(`${frontendUrl}/login?error=social_failed`);
    }
  }
}

