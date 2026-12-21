import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';

@Injectable()
export class CryptoService {
  private readonly logger = new Logger(CryptoService.name);
  private readonly algorithm = 'aes-256-gcm';
  private readonly keyLength = 32; // 256 bits
  private readonly ivLength = 16; // 128 bits
  private readonly authTagLength = 16;
  private readonly key: Buffer;
  /**
   * Chave derivada com o sal fixo antigo ('whatsaas-salt'). Mantida SOMENTE
   * como fallback de leitura, para nao tornar ilegivel o que ja foi
   * criptografado antes da correcao P2-1. Nada novo e gravado com ela.
   */
  private readonly legacyKey: Buffer;

  constructor() {
    const secretKey = process.env.ENCRYPTION_KEY;

    // P2-1: antes, sem ENCRYPTION_KEY o servico gerava uma chave ALEATORIA
    // a cada boot — tudo o que estava criptografado virava ilegivel no
    // restart seguinte, silenciosamente. Agora a ausencia da chave e um
    // erro fatal e explicito na subida.
    if (!secretKey) {
      throw new Error(
        'ENCRYPTION_KEY nao definida. Defina uma chave forte (>= 32 caracteres) ' +
          'no ambiente; sem ela o servico de criptografia nao sobe (P2-1).',
      );
    }

    // P2-1: o sal do PBKDF2 era a string fixa publica 'whatsaas-salt'.
    // Agora o sal e por instalacao: ENCRYPTION_SALT, se definida; caso
    // contrario, um sal deterministico derivado da propria chave da
    // instalacao (unico por instalacao, estavel entre restarts).
    const salt =
      process.env.ENCRYPTION_SALT ||
      crypto
        .createHash('sha256')
        .update(`whatsaas-kdf-salt:${secretKey}`)
        .digest();

    this.key = crypto.pbkdf2Sync(
      secretKey,
      salt,
      100000,
      this.keyLength,
      'sha256',
    );

    this.legacyKey = crypto.pbkdf2Sync(
      secretKey,
      'whatsaas-salt',
      100000,
      this.keyLength,
      'sha256',
    );
  }

  /**
   * Encrypts a plaintext string using AES-256-GCM
   * Returns a base64 encoded string containing: iv:authTag:ciphertext
   */
  encrypt(plaintext: string): string {
    try {
      const iv = crypto.randomBytes(this.ivLength);
      const cipher = crypto.createCipheriv(this.algorithm, this.key, iv, {
        authTagLength: this.authTagLength,
      });

      let encrypted = cipher.update(plaintext, 'utf8', 'hex');
      encrypted += cipher.final('hex');
      const authTag = cipher.getAuthTag();

      // Combine iv, authTag, and encrypted data
      const combined = Buffer.concat([
        iv,
        authTag,
        Buffer.from(encrypted, 'hex'),
      ]);

      return combined.toString('base64');
    } catch (error) {
      this.logger.error(`Encryption error: ${error.message}`);
      throw new Error('Failed to encrypt data');
    }
  }

  /**
   * Decrypts an encrypted string back to plaintext
   */
  decrypt(encryptedData: string): string {
    try {
      return this.decryptWithKey(encryptedData, this.key);
    } catch {
      // Fallback de migracao (P2-1): registros antigos foram criptografados
      // com a chave derivada do sal fixo. Tenta a chave legada antes de
      // desistir; registros novos nunca dependem dela.
      try {
        const plaintext = this.decryptWithKey(encryptedData, this.legacyKey);
        this.logger.warn(
          'Registro descriptografado com a chave legada (sal fixo antigo); ' +
            'ele sera regravado com a chave atual no proximo update.',
        );
        return plaintext;
      } catch (error) {
        this.logger.error(`Decryption error: ${error.message}`);
        throw new Error('Failed to decrypt data');
      }
    }
  }

  private decryptWithKey(encryptedData: string, key: Buffer): string {
    const combined = Buffer.from(encryptedData, 'base64');

    // Extract iv, authTag, and ciphertext
    const iv = combined.subarray(0, this.ivLength);
    const authTag = combined.subarray(
      this.ivLength,
      this.ivLength + this.authTagLength,
    );
    const ciphertext = combined.subarray(this.ivLength + this.authTagLength);

    const decipher = crypto.createDecipheriv(this.algorithm, key, iv, {
      authTagLength: this.authTagLength,
    });
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(ciphertext.toString('hex'), 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  }

  /**
   * Masks a token for display (shows only first and last 4 characters)
   */
  maskToken(token: string): string {
    if (token.length <= 12) {
      return '****';
    }
    return `${token.substring(0, 6)}...${token.substring(token.length - 4)}`;
  }
}
