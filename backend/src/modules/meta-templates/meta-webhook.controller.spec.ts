import { ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import { MetaWebhookController } from './meta-webhook.controller';

/**
 * P1-10/P1-3/P1-7: o webhook da Meta nao tinha testes e tinha dois buracos:
 * verify token com fallback hard-coded e POST sem verificacao de
 * assinatura. Estes testes provam o comportamento novo (fail closed).
 */
describe('MetaWebhookController (P1-3/P1-7)', () => {
  const VERIFY_TOKEN = 'verify-token-de-teste';
  const APP_SECRET = 'app-secret-de-teste';

  function buildController(env: Record<string, string | undefined>) {
    const repo = {
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      increment: jest.fn(),
      save: jest.fn(),
    };
    const configService = {
      get: jest.fn((key: string) => env[key]),
    };
    const controller = new MetaWebhookController(
      repo as any,
      repo as any,
      repo as any,
      repo as any,
      repo as any,
      configService as any,
      { emitToTenant: jest.fn() } as any,
      { processExecution: jest.fn() } as any,
    );
    return controller;
  }

  describe('verifyWebhook (GET)', () => {
    it('devolve o challenge com o token correto', () => {
      const controller = buildController({ META_VERIFY_TOKEN: VERIFY_TOKEN });
      expect(controller.verifyWebhook('subscribe', VERIFY_TOKEN, 'CH-123')).toBe(
        'CH-123',
      );
    });

    it('recusa token errado', () => {
      const controller = buildController({ META_VERIFY_TOKEN: VERIFY_TOKEN });
      expect(controller.verifyWebhook('subscribe', 'errado', 'CH-123')).toBe(
        'Verification failed',
      );
    });

    it('SEM env configurada, recusa ate o token que era o fallback hard-coded', () => {
      const controller = buildController({});
      expect(
        controller.verifyWebhook('subscribe', 'wathsaas_meta_verify_token', 'CH'),
      ).toBe('Verification failed');
    });
  });

  describe('handleWebhook (POST) — assinatura X-Hub-Signature-256', () => {
    function signedRequest(payload: any, keyMaterial: string) {
      const rawBody = Buffer.from(JSON.stringify(payload));
      const sig =
        'sha256=' +
        crypto.createHmac('sha256', keyMaterial).update(rawBody).digest('hex');
      return {
        headers: { 'x-hub-signature-256': sig },
        rawBody,
      } as any;
    }

    it('aceita assinatura valida e processa (payload vazio)', async () => {
      const controller = buildController({ META_APP_SECRET: APP_SECRET });
      const payload = { entry: [] };
      await expect(
        controller.handleWebhook(payload, signedRequest(payload, APP_SECRET)),
      ).resolves.toEqual({ status: 'success' });
    });

    it('recusa assinatura invalida', async () => {
      const controller = buildController({ META_APP_SECRET: APP_SECRET });
      const payload = { entry: [] };
      await expect(
        controller.handleWebhook(payload, signedRequest(payload, 'outro-segredo')),
      ).rejects.toThrow(ForbiddenException);
    });

    it('recusa quando falta o header de assinatura', async () => {
      const controller = buildController({ META_APP_SECRET: APP_SECRET });
      const req = { headers: {}, rawBody: Buffer.from('{}') } as any;
      await expect(controller.handleWebhook({ entry: [] }, req)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('SEM META_APP_SECRET configurado, recusa tudo (fail closed)', async () => {
      const controller = buildController({});
      const payload = { entry: [] };
      await expect(
        controller.handleWebhook(payload, signedRequest(payload, APP_SECRET)),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
