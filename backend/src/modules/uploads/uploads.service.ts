import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import sharp from 'sharp';

@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);
  private readonly uploadDir: string;
  private readonly baseUrl: string;

  constructor(private configService: ConfigService) {
    // Upload directory - relative to backend root
    this.uploadDir = path.join(process.cwd(), 'uploads');

    // Base URL for serving files - configurable for Docker/Production access
    // In production behind Nginx/SSL, this should be the full public URL
    // P1-2: a base agora aponta pra rota autenticada/assinada
    // (GET /api/v1/uploads/media/:filename) — os arquivos NAO sao mais
    // servidos por uma pasta estatica publica.
    const enforcedBaseUrl = configService.get<string>('UPLOADS_BASE_URL');

    if (enforcedBaseUrl) {
      this.baseUrl = enforcedBaseUrl.endsWith('/')
        ? enforcedBaseUrl.slice(0, -1)
        : enforcedBaseUrl;
    } else {
      // Development: Use host.docker.internal so Docker containers (Evolution API, etc.)
      // can always reach the backend regardless of IP changes.
      const port = configService.get('PORT', 3333);
      this.baseUrl = `http://host.docker.internal:${port}/api/v1/uploads/media`;
    }

    this.logger.log(`Uploads base URL: ${this.baseUrl}`);

    // Ensure upload directory exists
    this.ensureUploadDir();
  }

  private ensureUploadDir(): void {
    if (!fs.existsSync(this.uploadDir)) {
      fs.mkdirSync(this.uploadDir, { recursive: true });
      this.logger.log(`Created uploads directory: ${this.uploadDir}`);
    }
  }

  async saveFile(
    file: Express.Multer.File,
    tenantId: string,
  ): Promise<{
    filename: string;
    url: string;
    mimetype: string;
    size: number;
  }> {
    const ext =
      path.extname(file.originalname) ||
      this.getExtensionFromMimetype(file.mimetype);
    const filename = `${tenantId}_${uuidv4()}${ext}`;
    const filePath = path.join(this.uploadDir, filename);

    let finalSize = file.size;

    if (file.mimetype.startsWith('image/')) {
      try {
        // Remove meta to avoid blocks (by default sharp removes metadata)
        const processedBuffer = await sharp(file.buffer, {
          animated: true,
        }).toBuffer();
        fs.writeFileSync(filePath, processedBuffer);
        finalSize = processedBuffer.length;
        this.logger.log(
          `Image processed & metadata stripped with sharp: ${filename}`,
        );
      } catch (err: any) {
        this.logger.warn(
          `Failed to process image with sharp, saving original: ${err.message}`,
        );
        fs.writeFileSync(filePath, file.buffer);
      }
    } else {
      // Write file to disk normally
      fs.writeFileSync(filePath, file.buffer);
    }

    this.logger.log(
      `Saved file: ${filename} (${file.mimetype}, ${finalSize} bytes)`,
    );

    return {
      filename,
      url: this.buildSignedMediaUrl(filename),
      mimetype: file.mimetype,
      size: finalSize,
    };
  }

  // ==========================
  // 🔐 URLs ASSINADAS (P1-2)
  // ==========================
  // A midia de cliente era servida sem autenticacao por DUAS vias estaticas
  // (express.static no main.ts + ServeStaticModule no app.module). As duas
  // foram removidas. O acesso agora e: (a) URL assinada com expiracao
  // (HMAC-SHA256), gerada no upload — e o que a Evolution e o frontend
  // consomem; ou (b) JWT do tenant dono do arquivo (ver UploadsController).

  private signingSecret(): string {
    return (
      this.configService.get<string>('UPLOADS_SIGNING_SECRET') ||
      this.configService.get<string>('JWT_SECRET') ||
      ''
    );
  }

  private signatureFor(filename: string, exp: number): string {
    return crypto
      .createHmac('sha256', this.signingSecret())
      .update(`${filename}:${exp}`)
      .digest('hex');
  }

  buildSignedMediaUrl(filename: string): string {
    const ttlSeconds = parseInt(
      this.configService.get<string>('UPLOADS_URL_TTL_SECONDS') ||
        `${30 * 24 * 60 * 60}`,
      10,
    );
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.signatureFor(filename, exp);
    return `${this.baseUrl}/${filename}?exp=${exp}&sig=${sig}`;
  }

  isSignedMediaUrlValid(
    filename: string,
    expRaw: string | undefined,
    sig: string | undefined,
  ): boolean {
    if (!expRaw || !sig || !this.signingSecret()) return false;
    const exp = parseInt(expRaw, 10);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
      return false;
    }
    const expected = this.signatureFor(filename, exp);
    const given = Buffer.from(sig);
    const wanted = Buffer.from(expected);
    return (
      given.length === wanted.length && crypto.timingSafeEqual(given, wanted)
    );
  }

  /** Caminho absoluto seguro de um arquivo de upload (anti path traversal). */
  resolveUploadPath(filename: string): string | null {
    if (
      !filename ||
      filename.includes('/') ||
      filename.includes('\\') ||
      filename.includes('..')
    ) {
      return null;
    }
    const filePath = path.join(this.uploadDir, filename);
    return fs.existsSync(filePath) ? filePath : null;
  }

  async deleteFile(filename: string): Promise<void> {
    const filePath = path.join(this.uploadDir, filename);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      this.logger.log(`Deleted file: ${filename}`);
    }
  }

  private getExtensionFromMimetype(mimetype: string): string {
    const map: Record<string, string> = {
      'video/mp4': '.mp4',
      'video/webm': '.webm',
      'video/quicktime': '.mov',
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'audio/mpeg': '.mp3',
      'audio/wav': '.wav',
      'audio/ogg': '.ogg',
      'audio/mp4': '.m4a',
      'application/pdf': '.pdf',
      'application/msword': '.doc',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
        '.docx',
      'application/vnd.ms-excel': '.xls',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
        '.xlsx',
      'application/vnd.ms-powerpoint': '.ppt',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation':
        '.pptx',
    };
    return map[mimetype] || '.bin';
  }
}
