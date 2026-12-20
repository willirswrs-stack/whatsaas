import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Instance } from '../instances/entities/instance.entity';
import { WarmupService } from './warmup.service';
import { WARMUP_QUEUE } from '../../config/bull.config';
import { WhatsAppProviderFactory } from '../whatsapp/whatsapp-provider.factory';
import { HumanBehaviorService } from './human-behavior.service';
import { ActivePreventionService } from './active-prevention.service';
import { AiService } from '../ai/ai.service';
import {
  pickDefaultMedia,
  DEFAULT_WARMUP_IMAGES,
  DEFAULT_WARMUP_STICKERS,
} from './media-proportions';
import * as fs from 'fs';
import * as path from 'path';

@Processor(WARMUP_QUEUE)
@Injectable()
export class WarmupProcessor extends WorkerHost {
  private readonly logger = new Logger(WarmupProcessor.name);

  constructor(
    private readonly warmupService: WarmupService,
    private readonly whatsappFactory: WhatsAppProviderFactory,
    private readonly humanBehavior: HumanBehaviorService,
    private readonly activePrevention: ActivePreventionService,
    private readonly aiService: AiService,
    @InjectRepository(Instance)
    private instanceRepo: Repository<Instance>,
  ) {
    super();
  }

  async process(job: Job): Promise<any> {
    this.logger.log(`🔥 Processing Warmup Job: ${job.name}`);

    switch (job.name) {
      case 'daily-warmup-routine':
        return this.handleDailyWarmup(job);

      case 'continuous-warmup-routine':
        return this.handleContinuousWarmup(job);

      case 'execute-warmup-message':
        return this.handleWarmupMessage(job);

      default:
        this.logger.warn(`Unknown job name: ${job.name}`);
    }
  }

  private async handleDailyWarmup(job: Job): Promise<any> {
    this.logger.log('📅 Starting Daily Warmup Routine check...');
    try {
      const result = await this.warmupService.executeDailyWarmupRoutine();
      this.logger.log(`✅ Daily Warmup Completed: ${JSON.stringify(result)}`);
      return result;
    } catch (error) {
      this.logger.error(
        `❌ Warmup Routine Failed: ${error.message}`,
        error.stack,
      );
      throw error;
    }
  }

  private async handleContinuousWarmup(job: Job): Promise<any> {
    this.logger.log('💧 Starting Continuous Warmup Routine...');
    try {
      const result = await this.warmupService.executeContinuousWarmupRoutine();
      this.logger.log(
        `✅ Continuous Warmup Completed: ${JSON.stringify(result)}`,
      );
      return result;
    } catch (error) {
      this.logger.error(
        `❌ Continuous Warmup Failed: ${error.message}`,
        error.stack,
      );
      throw error;
    }
  }

  private async handleWarmupMessage(job: Job): Promise<any> {
    const {
      instanceId,
      instanceName,
      toPhone,
      content,
      provider,
      tenantId,
      msgType,
      isAudio,
      mediaUrl,
      agentGuardProfileIds,
      agentSession,
    } = job.data;
    const resolvedProvider = provider || 'evolution';
    const targetType = msgType || (isAudio ? 'audio' : 'text');

    this.logger.log(
      `💌 Sending Warmup Message (${targetType}): ${instanceName} -> ${toPhone} (provider: ${resolvedProvider})`,
    );

    try {
      // Mensagem de agente enfileirada: revalida as travas AGORA
      // (kill switch/saúde/teto/janela podem ter fechado desde o
      // enqueue). Bloqueio não lança erro: sem retry, só não envia.
      if (
        agentGuardProfileIds?.length &&
        !(await this.warmupService.validateAgentMessageBeforeSend(
          agentGuardProfileIds,
        ))
      ) {
        this.logger.warn(
          `🛑 Mensagem de agente bloqueada na revalidação do envio: ${instanceName} -> ${toPhone}`,
        );
        return { success: false, reason: 'agent_guard_blocked' };
      }

      let senderInstance: Instance | null = null;
      // VERIFICAÇÃO DE SEGURANÇA 1: O remetente ainda está conectado?
      if (instanceId) {
        senderInstance = await this.instanceRepo.findOne({
          where: { id: instanceId },
        });
        if (!senderInstance || senderInstance.status !== 'connected') {
          this.logger.warn(
            `🛑 Remetente ${instanceName} não está conectado (Status: ${senderInstance?.status}). Abortando envio para evitar falhas.`,
          );
          return { success: false, reason: 'sender_disconnected' };
        }
      }

      // VERIFICAÇÃO DE SEGURANÇA 2: O destinatário ainda está conectado?
      if (toPhone) {
        const receiver = await this.instanceRepo.findOne({
          where: { phone: toPhone },
        });
        if (!receiver || receiver.status !== 'connected') {
          this.logger.warn(
            `🛑 Destinatário ${toPhone} (${receiver?.instanceName || 'Desconhecido'}) não está conectado. Abortando envio para proteger o remetente contra banimento.`,
          );
          return { success: false, reason: 'receiver_disconnected' };
        }
      }

      const client = this.whatsappFactory.getProvider(resolvedProvider);

      // VERIFICAÇÃO DE SEGURANÇA 3: O provedor (Evolution/WAHA) concorda que está conectado?
      try {
        const senderStatus = await client.getStatus(instanceName);
        if (senderStatus.status !== 'connected') {
          this.logger.warn(
            `🛑 Remetente ${instanceName} consta como '${senderStatus.status}' diretamente no Provedor! Abortando envio.`,
          );
          return { success: false, reason: 'sender_disconnected_provider' };
        }
      } catch (e) {
        this.logger.warn(
          `🛑 Falha ao checar status do remetente no provedor: ${e.message}. Abortando por segurança.`,
        );
        return { success: false, reason: 'provider_check_failed' };
      }

      // --- [PREVENÇÃO ATIVA & DISPARO DE MÍDIAS] ---
      await this.activePrevention.applyPrevention(instanceId);

      let result: any;

      if (targetType === 'audio') {
        // Áudio já sintetizado pelo agente (voz fixa da persona em
        // mediaUrl): envia o arquivo direto, SEM re-sintetizar com
        // voz aleatória e sem custo duplicado. Só sem mediaUrl (ou
        // arquivo ausente) cai para a síntese padrão, com voz
        // determinística por instância.
        let base64Audio = '';
        let remoteAudioUrl = '';
        if (mediaUrl) {
          const buffer = this.readLocalMediaBuffer(mediaUrl);
          if (buffer) {
            base64Audio = buffer.toString('base64');
            this.logger.log(
              `🎙️ Usando áudio pré-sintetizado do agente (${mediaUrl}), sem nova síntese.`,
            );
          } else if (/^https?:\/\//.test(mediaUrl)) {
            remoteAudioUrl = mediaUrl;
          } else {
            this.logger.warn(
              `🎙️ mediaUrl do agente inacessível (${mediaUrl}); caindo para síntese padrão.`,
            );
          }
        }

        if (!base64Audio && !remoteAudioUrl) {
          this.logger.log(`🎙️ Generating voice TTS for warmup background job...`);
          const HUMAN_VOICES = ['nova', 'onyx', 'echo', 'shimmer', 'fable', 'alloy'];
          const deterministicVoice = () => {
            let hash = 0;
            const str = instanceId || instanceName || '';
            for (let i = 0; i < str.length; i++) {
              hash = (Math.imul(31, hash) + str.charCodeAt(i)) | 0;
            }
            return HUMAN_VOICES[Math.abs(hash) % HUMAN_VOICES.length];
          };
          const voice =
            senderInstance?.metaConfig?.voiceProfile || deterministicVoice();
          const speed = Number(senderInstance?.metaConfig?.voiceSpeed) || 1.0;
          const model = senderInstance?.metaConfig?.voiceModel || 'tts-1-hd';

          try {
            const buffer = await this.aiService.synthesizeSpeech(
              content,
              voice,
              speed,
              model,
              tenantId,
            );
            base64Audio = buffer.toString('base64');
          } catch (synthErr) {
            this.logger.warn(`TTS Synthesis failed: ${synthErr.message}. Fallback to text.`);
          }
        }

        if (base64Audio || remoteAudioUrl) {
          await client.sendPresence(instanceName, toPhone, 'recording', 3000);
          result = await client.sendMedia(instanceName, toPhone, {
            type: 'audio',
            url: remoteAudioUrl || base64Audio,
            filename: 'audio.mp3',
          });
        } else {
          await client.sendPresence(instanceName, toPhone, 'composing', 2000);
          result = await client.sendText(instanceName, toPhone, content);
        }
      } else if (targetType === 'image') {
        this.logger.log(`🖼️ Sending warmup image...`);
        const imgUrl =
          mediaUrl ||
          pickDefaultMedia(DEFAULT_WARMUP_IMAGES, `${instanceId}:${content}`);

        await client.sendPresence(instanceName, toPhone, 'composing', 2000);
        result = await client.sendMedia(instanceName, toPhone, {
          type: 'image',
          url: imgUrl,
          caption: content,
        });
      } else if (targetType === 'sticker') {
        this.logger.log(`🏷️ Sending warmup sticker...`);
        const stickerUrl =
          mediaUrl ||
          pickDefaultMedia(
            DEFAULT_WARMUP_STICKERS,
            `${instanceId}:${content}`,
          );

        await client.sendPresence(instanceName, toPhone, 'composing', 1500);
        if (client.sendSticker) {
          result = await client.sendSticker(instanceName, toPhone, {
            url: stickerUrl,
          });
        } else {
          result = await client.sendMedia(instanceName, toPhone, {
            type: 'sticker',
            url: stickerUrl,
          });
        }
      } else {
        // Text message
        const timing = this.humanBehavior.generateTimingMetadata(content);
        await client.sendPresence(
          instanceName,
          toPhone,
          'composing',
          timing.typingDurationMs,
        );
        result = await client.sendText(instanceName, toPhone, content);
      }

      if (instanceId) {
        await this.instanceRepo
          .increment({ id: instanceId }, 'dailySent', 1)
          .catch((err) => {
            this.logger.warn(
              `Failed to increment dailySent for instance ${instanceId}: ${err.message}`,
            );
          });
      }

      // Sessão do agente: memória/log contam a partir do envio real.
      if (agentSession) {
        await this.warmupService.notifyAgentMessageSent(agentSession);
      }

      this.logger.log(
        `✅ Warmup Message (${targetType}) Sent with Active Protection | instanceName=${instanceName} | to=${toPhone}`,
      );
      return result;
    } catch (error) {
      this.logger.error(
        `❌ Failed to send warmup message | instance=${instanceName} | to=${toPhone} | error=${error.message}`,
      );
      throw error;
    }
  }

  /**
   * Lê arquivo local de mídia pré-sintetizada (/uploads/temp_warmup/...).
   * Null se não for caminho local válido ou não existir.
   */
  private readLocalMediaBuffer(mediaUrl: string): Buffer | null {
    try {
      if (!mediaUrl.startsWith('/uploads/')) return null;
      const normalized = path.normalize(mediaUrl).replace(/^([/\\])+/, '');
      if (normalized.includes('..')) return null;
      const filepath = path.join(process.cwd(), normalized);
      if (!fs.existsSync(filepath)) return null;
      const buffer = fs.readFileSync(filepath);
      return buffer.length > 0 ? buffer : null;
    } catch {
      return null;
    }
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job) {
    this.logger.debug(`Job ${job.id} has completed!`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job) {
    this.logger.error(`Job ${job.id} has failed: ${job.failedReason}`);
  }
}
