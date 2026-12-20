import {
  Controller,
  Post,
  Get,
  Patch,
  Request,
  UseGuards,
  Body,
  Param,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, MoreThanOrEqual } from 'typeorm';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PersonaService } from './persona.service';
import {
  ChipAgentPersona,
  ChipAgentActivityWindow,
} from './entities/chip-agent-profile.entity';
import { ChipAgentLog } from './entities/chip-agent-log.entity';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { Instance } from '../instances/entities/instance.entity';
import { ChipHealthService } from '../anti-ban/chip-health.service';

interface UpdateChipAgentBody {
  persona?: Partial<ChipAgentPersona>;
  elevenlabsVoiceId?: string | null;
  janelasAtividade?: ChipAgentActivityWindow[];
  timezone?: string;
}

/**
 * Rotas do agente por número. Todas escopadas ao tenant do usuário
 * logado: instância de outro tenant responde 404 (não vaza existência).
 */
@Controller('chip-agent')
@UseGuards(JwtAuthGuard)
export class ChipAgentController {
  constructor(
    private readonly personaService: PersonaService,
    @InjectRepository(ChipAgentProfile)
    private profileRepo: Repository<ChipAgentProfile>,
    @InjectRepository(ChipAgentLog)
    private logRepo: Repository<ChipAgentLog>,
    @InjectRepository(Instance)
    private instanceRepo: Repository<Instance>,
    private chipHealthService: ChipHealthService,
  ) {}

  private tenantIdOf(req: any): string {
    // Fail-closed: sem tenantId no JWT não há escopo seguro (nunca
    // usar o id do usuário como tenant nem liberar sem escopo).
    const tenantId = req.user?.tenantId;
    if (!tenantId || typeof tenantId !== 'string') {
      throw new UnauthorizedException('Tenant não identificado no token');
    }
    return tenantId;
  }

  /** Garante que a instância existe e pertence ao tenant; senão 404. */
  private async findTenantInstance(
    req: any,
    instanceId: string,
  ): Promise<Instance> {
    const tenantId = this.tenantIdOf(req);
    const instance = await this.instanceRepo.findOne({
      where: { id: instanceId },
    });
    if (!instance || instance.tenantId !== tenantId) {
      throw new NotFoundException('Instância não encontrada');
    }
    return instance;
  }

  // =========================================================================
  // GRADE DO TENANT
  // =========================================================================

  @Get()
  async listAgents(@Request() req) {
    const tenantId = this.tenantIdOf(req);
    const instances = await this.instanceRepo.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
    if (instances.length === 0) return [];

    const profiles = await this.profileRepo.find({
      where: { instanceId: In(instances.map((i) => i.id)) },
    });
    const profileByInstance = new Map(profiles.map((p) => [p.instanceId, p]));

    // Linhas em paralelo (saúde + último log por número). Residual:
    // ainda são 2 consultas por agente — aceitável na escala atual
    // (dezenas de números); agregação SQL fica como melhoria futura.
    const rows = await Promise.all(
      instances
        .filter((instance) => profileByInstance.has(instance.id))
        .map(async (instance) => {
          const profile = profileByInstance.get(instance.id)!;

          const [health, lastLog] = await Promise.all([
            this.chipHealthService
              .getHealthStatus(instance.id)
              .then((h) => ({ score: h.score, status: h.status }))
              .catch(() => null),
            this.logRepo.findOne({
              where: { agentProfileId: profile.id },
              order: { createdAt: 'DESC' },
            }),
          ]);

          return {
        instanceId: instance.id,
        instanceName: instance.instanceName,
        phone: instance.phone,
        status: instance.status,
        active: profile.active,
        persona: profile.persona,
        warmupDay: instance.warmupDay,
        dailySent: instance.dailySent,
        dailyLimit: instance.dailyLimit,
        health,
        lastAction: lastLog
          ? {
              action: lastLog.action,
              reason: lastLog.reason,
              at: lastLog.createdAt,
            }
          : null,
          };
        }),
    );
    return rows;
  }

  // =========================================================================
  // DIAGNÓSTICO E RELATÓRIO (rotas literais — declarar antes de :instanceId)
  // =========================================================================

  @Get('diagnostics')
  async diagnostics(@Request() req) {
    const tenantId = this.tenantIdOf(req);
    const instances = await this.instanceRepo.find({
      where: { tenantId },
    });
    const instanceById = new Map(instances.map((i) => [i.id, i]));
    const profiles =
      instances.length === 0
        ? []
        : await this.profileRepo.find({
            where: { instanceId: In(instances.map((i) => i.id)) },
          });

    // Personas com nome+cidade repetidos (risco de números "iguais")
    const comboCount = new Map<string, string[]>();
    for (const p of profiles) {
      const key = `${(p.persona?.nome || '').toLowerCase()}|${(p.persona?.cidade || '').toLowerCase()}`;
      const list = comboCount.get(key) || [];
      list.push(p.instanceId);
      comboCount.set(key, list);
    }
    const duplicatePersonas = [...comboCount.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([key, instanceIds]) => {
        const [nome, cidade] = key.split('|');
        return { nome, cidade, instanceIds };
      });

    // Agentes ativos sem proxy (não deveriam existir — setActive barra;
    // se existirem, o proxy foi removido depois da ativação)
    const activeWithoutProxy = profiles
      .filter((p) => p.active)
      .filter((p) => !instanceById.get(p.instanceId)?.proxyId)
      .map((p) => ({
        instanceId: p.instanceId,
        instanceName: instanceById.get(p.instanceId)?.instanceName,
        phone: instanceById.get(p.instanceId)?.phone,
      }));

    // Agentes ativos dividindo proxy com outra instância do tenant
    // (proxy deve ser exclusivo por número; ativação já barra, mas o
    // vínculo pode ter sido alterado depois).
    const proxyUseCount = new Map<string, number>();
    for (const i of instances) {
      if (i.proxyId) {
        proxyUseCount.set(i.proxyId, (proxyUseCount.get(i.proxyId) || 0) + 1);
      }
    }
    const activeWithSharedProxy = profiles
      .filter((p) => p.active)
      .filter((p) => {
        const proxyId = instanceById.get(p.instanceId)?.proxyId;
        return !!proxyId && (proxyUseCount.get(proxyId) || 0) > 1;
      })
      .map((p) => ({
        instanceId: p.instanceId,
        instanceName: instanceById.get(p.instanceId)?.instanceName,
        phone: instanceById.get(p.instanceId)?.phone,
      }));

    return {
      totalAgents: profiles.length,
      activeAgents: profiles.filter((p) => p.active).length,
      duplicatePersonas,
      activeWithoutProxy,
      activeWithSharedProxy,
    };
  }

  @Get('report/daily')
  async dailyReport(@Request() req) {
    const tenantId = this.tenantIdOf(req);
    const instances = await this.instanceRepo.find({
      where: { tenantId },
    });
    const instanceById = new Map(instances.map((i) => [i.id, i]));
    const profiles =
      instances.length === 0
        ? []
        : await this.profileRepo.find({
            where: { instanceId: In(instances.map((i) => i.id)) },
          });
    const profileById = new Map(profiles.map((p) => [p.id, p]));

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const logs =
      profiles.length === 0
        ? []
        : await this.logRepo.find({
            where: {
              agentProfileId: In(profiles.map((p) => p.id)),
              createdAt: MoreThanOrEqual(startOfDay),
            },
            order: { createdAt: 'ASC' },
          });

    const emptyRow = (instanceId: string) => ({
      instanceId,
      instanceName: instanceById.get(instanceId)?.instanceName,
      phone: instanceById.get(instanceId)?.phone,
      conversations: 0,
      sessionsExecuted: 0,
      turns: 0,
      audios: 0,
      images: 0,
      stickers: 0,
      texts: 0,
      healthPauses: 0,
      rests: 0,
      decisions: 0,
    });

    const byInstance = new Map<string, ReturnType<typeof emptyRow>>();
    for (const p of profiles) {
      byInstance.set(p.instanceId, emptyRow(p.instanceId));
    }

    for (const log of logs) {
      const profile = profileById.get(log.agentProfileId);
      if (!profile) continue;
      const row = byInstance.get(profile.instanceId);
      if (!row) continue;
      row.decisions++;
      const meta = log.metadata || {};
      switch (log.action) {
        case 'conversation_generated':
          row.conversations++;
          row.turns += Number(meta.turns || 0);
          row.audios += Number(meta.audioCount || 0);
          row.images += Number(meta.imageCount || 0);
          row.stickers += Number(meta.stickerCount || 0);
          row.texts += Number(meta.textCount || 0);
          break;
        case 'session_executed':
          // Não soma em conversations: a conversa já é contada uma
          // única vez em conversation_generated (pós-envio). Aqui é
          // só o registro de que runOnce agendou a sessão.
          if (meta.success) row.sessionsExecuted++;
          break;
        case 'rest':
          row.rests++;
          if ((log.reason || '').includes('Saúde do chip')) {
            row.healthPauses++;
          }
          break;
      }
    }

    const perInstance = [...byInstance.values()];
    const totals = perInstance.reduce(
      (acc, r) => ({
        conversations: acc.conversations + r.conversations,
        sessionsExecuted: acc.sessionsExecuted + r.sessionsExecuted,
        turns: acc.turns + r.turns,
        audios: acc.audios + r.audios,
        images: acc.images + r.images,
        stickers: acc.stickers + r.stickers,
        texts: acc.texts + r.texts,
        healthPauses: acc.healthPauses + r.healthPauses,
        rests: acc.rests + r.rests,
        decisions: acc.decisions + r.decisions,
      }),
      {
        conversations: 0,
        sessionsExecuted: 0,
        turns: 0,
        audios: 0,
        images: 0,
        stickers: 0,
        texts: 0,
        healthPauses: 0,
        rests: 0,
        decisions: 0,
      },
    );

    return {
      date: startOfDay.toISOString().slice(0, 10),
      source: 'chip_agent_logs',
      perInstance,
      totals,
    };
  }

  // =========================================================================
  // POR INSTÂNCIA
  // =========================================================================

  @Get(':instanceId')
  async getAgent(@Request() req, @Param('instanceId') instanceId: string) {
    const instance = await this.findTenantInstance(req, instanceId);
    const profile = await this.personaService.getProfile(instanceId);

    let lastAction: ChipAgentLog | null = null;
    if (profile) {
      lastAction = await this.logRepo.findOne({
        where: { agentProfileId: profile.id },
        order: { createdAt: 'DESC' },
      });
    }

    return {
      instanceId: instance.id,
      instanceName: instance.instanceName,
      phone: instance.phone,
      status: instance.status,
      hasAgent: !!profile,
      active: profile?.active ?? false,
      profile: profile || null,
      warmupDay: instance.warmupDay,
      dailySent: instance.dailySent,
      dailyLimit: instance.dailyLimit,
      lastAction: lastAction
        ? {
            action: lastAction.action,
            reason: lastAction.reason,
            at: lastAction.createdAt,
          }
        : null,
    };
  }

  @Post(':instanceId/generate-persona')
  async generatePersona(
    @Request() req,
    @Param('instanceId') instanceId: string,
  ) {
    await this.findTenantInstance(req, instanceId);
    return this.personaService.generatePersona(instanceId);
  }

  @Patch(':instanceId')
  async updateAgent(
    @Request() req,
    @Param('instanceId') instanceId: string,
    @Body() body: UpdateChipAgentBody,
  ) {
    await this.findTenantInstance(req, instanceId);
    return this.personaService.updateProfile(instanceId, body || {});
  }

  @Post(':instanceId/activate')
  async activate(@Request() req, @Param('instanceId') instanceId: string) {
    await this.findTenantInstance(req, instanceId);
    return this.personaService.setActive(instanceId, true);
  }

  @Post(':instanceId/deactivate')
  async deactivate(@Request() req, @Param('instanceId') instanceId: string) {
    await this.findTenantInstance(req, instanceId);
    return this.personaService.setActive(instanceId, false);
  }

  @Get(':instanceId/log')
  async getLog(@Request() req, @Param('instanceId') instanceId: string) {
    await this.findTenantInstance(req, instanceId);
    const profile = await this.personaService.getProfile(instanceId);
    if (!profile) return [];
    return this.logRepo.find({
      where: { agentProfileId: profile.id },
      order: { createdAt: 'DESC' },
      take: 50,
    });
  }
}
