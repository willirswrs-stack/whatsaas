import * as crypto from 'crypto';
import { CryptoService } from './crypto.service';

/**
 * P1-10/P2-1: o CryptoService nao tinha NENHUM teste — justamente o modulo
 * que guarda os tokens de clientes. Estes testes provam: falha sem chave,
 * ida-e-volta com a chave atual e leitura de registros legados (sal fixo).
 */
describe('CryptoService', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = 'crypto-spec-key-0123456789abcdef';
    delete process.env.ENCRYPTION_SALT;
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('falha na construcao sem ENCRYPTION_KEY (nada de chave efemera)', () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() => new CryptoService()).toThrow(/ENCRYPTION_KEY/);
  });

  it('criptografa e descriptografa com a chave atual', () => {
    const service = new CryptoService();
    const encrypted = service.encrypt('segredo-do-cliente');
    expect(encrypted).not.toContain('segredo-do-cliente');
    expect(service.decrypt(encrypted)).toBe('segredo-do-cliente');
  });

  it('duas criptografias do mesmo texto geram saidas diferentes (IV aleatorio)', () => {
    const service = new CryptoService();
    expect(service.encrypt('abc')).not.toBe(service.encrypt('abc'));
  });

  it('le registros legados criptografados com o sal fixo antigo', () => {
    // Reproduz o formato/chave do codigo pre-P2-1 (PBKDF2 com 'whatsaas-salt')
    const legacyKey = crypto.pbkdf2Sync(
      'crypto-spec-key-0123456789abcdef',
      'whatsaas-salt',
      100000,
      32,
      'sha256',
    );
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv, {
      authTagLength: 16,
    });
    let enc = cipher.update('token-legado', 'utf8', 'hex');
    enc += cipher.final('hex');
    const legacyCiphertext = Buffer.concat([
      iv,
      cipher.getAuthTag(),
      Buffer.from(enc, 'hex'),
    ]).toString('base64');

    const service = new CryptoService();
    expect(service.decrypt(legacyCiphertext)).toBe('token-legado');
  });

  it('rejeita texto cifrado adulterado', () => {
    const service = new CryptoService();
    const encrypted = service.encrypt('integro');
    const tampered = Buffer.from(encrypted, 'base64');
    tampered[tampered.length - 1] = tampered[tampered.length - 1] ^ 0xff;
    expect(() => service.decrypt(tampered.toString('base64'))).toThrow(
      'Failed to decrypt data',
    );
  });

  it('maskToken esconde o miolo e mascara tokens curtos', () => {
    const service = new CryptoService();
    expect(service.maskToken('1234567890abcdef')).toBe('123456...cdef');
    expect(service.maskToken('curto')).toBe('****');
  });
});
