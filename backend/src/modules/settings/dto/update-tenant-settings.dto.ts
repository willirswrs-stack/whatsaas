import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Configurações extras do tenant que a UI pode ajustar.
 * Sem declarar aqui, o ValidationPipe global (whitelist +
 * forbidNonWhitelisted) descartava/rejeitava esses campos — era o
 * caso do kill switch dos agentes (agentGlobalEnabled).
 */
/** Preferências de notificação do tenant (aba Notificações de Configurações). */
export class NotificationPrefsDto {
  @IsOptional()
  @IsBoolean()
  emailDailySummary?: boolean;

  @IsOptional()
  @IsBoolean()
  emailInstanceDisconnected?: boolean;

  @IsOptional()
  @IsBoolean()
  emailWeeklyReport?: boolean;

  @IsOptional()
  @IsBoolean()
  emailNews?: boolean;

  @IsOptional()
  @IsBoolean()
  pushCampaignFinished?: boolean;

  @IsOptional()
  @IsBoolean()
  pushCriticalError?: boolean;

  @IsOptional()
  @IsBoolean()
  pushMessageLimit?: boolean;
}

export class TenantExtraSettingsDto {
  /** Kill switch global dos agentes por número (chip-agent). */
  @IsOptional()
  @IsBoolean()
  agentGlobalEnabled?: boolean;

  /** Teto de sessões simultâneas de agente por tenant (chip-agent). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  chipAgentMaxConcurrentSessions?: number;

  /**
   * Preferências de notificação (tour P2-16): a aba de Notificações do
   * frontend era só visual (toggles sem persistência). A persistência já
   * existia via merge genérico de extraSettings — faltava o campo ser
   * DECLARADO aqui pra passar no ValidationPipe.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => NotificationPrefsDto)
  notifications?: NotificationPrefsDto;
}

export class UpdateTenantSettingsDto {
  @IsOptional()
  @IsString()
  openaiKey?: string;

  @IsOptional()
  @IsString()
  anthropicKey?: string;

  @IsOptional()
  @IsString()
  geminiKey?: string;

  @IsOptional()
  @IsString()
  groqKey?: string;

  @IsOptional()
  @IsString()
  elevenLabsKey?: string;

  @IsOptional()
  @IsString()
  customLlmKey?: string;

  @IsOptional()
  @IsString()
  customLlmUrl?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => TenantExtraSettingsDto)
  extraSettings?: TenantExtraSettingsDto;
}
