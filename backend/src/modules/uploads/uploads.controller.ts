import {
  Controller,
  Post,
  Get,
  Param,
  Query,
  Req,
  Res,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiBody,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';
import { UploadsService } from './uploads.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/guards/tenant.guard';
import { CurrentTenant } from '../auth/decorators/current-tenant.decorator';

@ApiTags('Uploads')
@Controller('uploads')
export class UploadsController {
  constructor(
    private readonly uploadsService: UploadsService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * P1-2: download de midia. Substitui as duas vias estaticas publicas
   * removidas (express.static + ServeStaticModule). Aceita:
   *  (a) URL assinada valida (?exp=&sig=, gerada no upload), ou
   *  (b) Bearer JWT do tenant dono do arquivo (nome = <tenantId>_<uuid>)
   *      ou de um super_admin.
   */
  @Get('media/:filename')
  @ApiOperation({ summary: 'Download uploaded media (signed URL or JWT)' })
  async getMedia(
    @Param('filename') filename: string,
    @Query('exp') exp: string | undefined,
    @Query('sig') sig: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const signed = this.uploadsService.isSignedMediaUrlValid(
      filename,
      exp,
      sig,
    );

    if (!signed) {
      const auth = req.headers.authorization;
      if (!auth?.startsWith('Bearer ')) {
        throw new UnauthorizedException(
          'Assinatura inválida ou ausente para esta mídia',
        );
      }
      let payload: any;
      try {
        payload = this.jwtService.verify(auth.slice('Bearer '.length));
      } catch {
        throw new UnauthorizedException('Token inválido');
      }
      if (payload.type === 'refresh') {
        throw new UnauthorizedException('Refresh token não baixa mídia');
      }
      const isOwner = filename.startsWith(`${payload.tenantId}_`);
      if (!isOwner && payload.role !== 'super_admin') {
        throw new UnauthorizedException(
          'Mídia pertence a outra conta',
        );
      }
    }

    const filePath = this.uploadsService.resolveUploadPath(filename);
    if (!filePath) {
      throw new NotFoundException('Arquivo não encontrado');
    }
    return res.sendFile(filePath);
  }

  @Post('media')
  @UseGuards(JwtAuthGuard, TenantGuard)
  @ApiBearerAuth()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 60 * 1024 * 1024, // 60MB max
      },
      fileFilter: (req, file, callback) => {
        const allowedMimes = [
          'video/mp4',
          'video/webm',
          'video/quicktime',
          'image/jpeg',
          'image/png',
          'image/gif',
          'image/webp',
          'audio/mpeg',
          'audio/wav',
          'audio/ogg',
          'audio/mp4',
          'application/pdf',
          'application/msword', // .doc
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
          'application/vnd.ms-excel', // .xls
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
          'application/vnd.ms-powerpoint', // .ppt
          'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
        ];
        if (allowedMimes.includes(file.mimetype)) {
          callback(null, true);
        } else {
          callback(
            new BadRequestException(
              `Tipo de arquivo não suportado: ${file.mimetype}`,
            ),
            false,
          );
        }
      },
    }),
  )
  @ApiOperation({
    summary: 'Upload media file (video, image, audio, document)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  async uploadMedia(
    @UploadedFile() file: Express.Multer.File,
    @CurrentTenant() tenantId: string,
  ) {
    if (!file) {
      throw new BadRequestException('Nenhum arquivo enviado');
    }

    const result = await this.uploadsService.saveFile(file, tenantId);

    return {
      success: true,
      ...result,
    };
  }
}
