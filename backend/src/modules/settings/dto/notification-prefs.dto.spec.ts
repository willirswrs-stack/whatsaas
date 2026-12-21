import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  UpdateTenantSettingsDto,
  TenantExtraSettingsDto,
} from './update-tenant-settings.dto';

/**
 * Tour P2-16: as preferencias de notificacao precisam passar pelo
 * ValidationPipe global (whitelist + forbidNonWhitelisted) — sem o campo
 * declarado no DTO, o PUT /settings rejeitaria/descartaria o objeto.
 */
describe('NotificationPrefsDto (via TenantExtraSettingsDto)', () => {
  it('aceita preferencias de notificacao validas', async () => {
    const dto = plainToInstance(TenantExtraSettingsDto, {
      notifications: {
        emailDailySummary: true,
        emailInstanceDisconnected: false,
        pushCriticalError: true,
      },
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.notifications?.emailDailySummary).toBe(true);
  });

  it('rejeita valor nao-booleano nas preferencias', async () => {
    const dto = plainToInstance(TenantExtraSettingsDto, {
      notifications: { emailDailySummary: 'sim' },
    });
    const errors = await validate(dto);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('aceita o PUT /settings completo com extraSettings.notifications', async () => {
    const dto = plainToInstance(UpdateTenantSettingsDto, {
      extraSettings: {
        agentGlobalEnabled: true,
        notifications: { pushCampaignFinished: true },
      },
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });
});
