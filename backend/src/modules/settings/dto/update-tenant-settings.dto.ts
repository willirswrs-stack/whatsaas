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
