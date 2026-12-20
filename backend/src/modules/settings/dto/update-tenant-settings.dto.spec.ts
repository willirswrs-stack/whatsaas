import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateTenantSettingsDto } from './update-tenant-settings.dto';

describe('UpdateTenantSettingsDto (whitelist do kill switch)', () => {
  const pipeOptions = { whitelist: true, forbidNonWhitelisted: true };

  it('aceita extraSettings.agentGlobalEnabled (kill switch dos agentes)', async () => {
    const dto = plainToInstance(UpdateTenantSettingsDto, {
      extraSettings: { agentGlobalEnabled: false, chipAgentMaxConcurrentSessions: 3 },
    });
    const errors = await validate(dto, pipeOptions);
    expect(errors).toHaveLength(0);
    expect(dto.extraSettings?.agentGlobalEnabled).toBe(false);
  });

  it('rejeita campo desconhecido dentro de extraSettings', async () => {
    const dto = plainToInstance(UpdateTenantSettingsDto, {
      extraSettings: { campoInventado: true },
    });
    const errors = await validate(dto, pipeOptions);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejeita agentGlobalEnabled não-booleano', async () => {
    const dto = plainToInstance(UpdateTenantSettingsDto, {
      extraSettings: { agentGlobalEnabled: 'sim' },
    });
    const errors = await validate(dto, pipeOptions);
    expect(errors.length).toBeGreaterThan(0);
  });
});
