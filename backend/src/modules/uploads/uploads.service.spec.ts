import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { UploadsService } from './uploads.service';

/**
 * P1-10/P1-2: uploads nao tinha testes. O foco e o mecanismo novo de
 * URLs assinadas (a via publica estatica foi removida): assinatura valida,
 * expirada, adulterada e bloqueio de path traversal.
 */
describe('UploadsService (URLs assinadas — P1-2)', () => {
  let service: UploadsService;
  let tmpDir: string;

  beforeEach(() => {
    const config = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'JWT_SECRET') return 'uploads-spec-secret';
        if (key === 'PORT') return 3333;
        return def;
      }),
    } as unknown as ConfigService;

    service = new UploadsService(config);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsaas-uploads-'));
    (service as any).uploadDir = tmpDir;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('gera URL assinada que valida', () => {
    const url = service.buildSignedMediaUrl('tenant1_arquivo.pdf');
    const params = new URL(url).searchParams;
    expect(
      service.isSignedMediaUrlValid(
        'tenant1_arquivo.pdf',
        params.get('exp') || undefined,
        params.get('sig') || undefined,
      ),
    ).toBe(true);
  });

  it('rejeita assinatura adulterada', () => {
    const url = service.buildSignedMediaUrl('tenant1_arquivo.pdf');
    const params = new URL(url).searchParams;
    expect(
      service.isSignedMediaUrlValid(
        'tenant1_arquivo.pdf',
        params.get('exp') || undefined,
        'deadbeef'.repeat(8),
      ),
    ).toBe(false);
  });

  it('rejeita URL expirada', () => {
    const pastExp = `${Math.floor(Date.now() / 1000) - 60}`;
    // Assinatura correta para o exp passado, mas ja vencida
    const crypto = require('crypto');
    const sig = crypto
      .createHmac('sha256', 'uploads-spec-secret')
      .update(`tenant1_arquivo.pdf:${pastExp}`)
      .digest('hex');
    expect(
      service.isSignedMediaUrlValid('tenant1_arquivo.pdf', pastExp, sig),
    ).toBe(false);
  });

  it('rejeita quando faltam exp/sig', () => {
    expect(
      service.isSignedMediaUrlValid('tenant1_arquivo.pdf', undefined, undefined),
    ).toBe(false);
  });

  it('a assinatura de um arquivo nao serve para outro', () => {
    const url = service.buildSignedMediaUrl('tenant1_a.pdf');
    const params = new URL(url).searchParams;
    expect(
      service.isSignedMediaUrlValid(
        'tenant1_b.pdf',
        params.get('exp') || undefined,
        params.get('sig') || undefined,
      ),
    ).toBe(false);
  });

  it('resolveUploadPath bloqueia path traversal e aceita arquivo real', async () => {
    const file = {
      originalname: 'doc.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('conteudo'),
      size: 8,
    } as Express.Multer.File;

    const saved = await service.saveFile(file, 'tenant1');
    expect(saved.url).toContain('sig=');
    expect(service.resolveUploadPath(saved.filename)).toBe(
      path.join(tmpDir, saved.filename),
    );
    expect(service.resolveUploadPath('../segredo')).toBeNull();
    expect(service.resolveUploadPath('a/b.pdf')).toBeNull();
    expect(service.resolveUploadPath('inexistente.pdf')).toBeNull();
  });
});
