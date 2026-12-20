import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChipAgentProfile } from './entities/chip-agent-profile.entity';
import { ChipAgentMemory } from './entities/chip-agent-memory.entity';
import { ChipAgentLog } from './entities/chip-agent-log.entity';
import { Instance } from '../instances/entities/instance.entity';
import { SettingsModule } from '../settings/settings.module';
import { AiModule } from '../ai/ai.module';
import { AntiBanModule } from '../anti-ban/anti-ban.module';
import { PersonaService } from './persona.service';
import { AgentConversationService } from './agent-conversation.service';
import { ChipAgentService } from './chip-agent.service';
import { ChipAgentController } from './chip-agent.controller';

@Module({
  controllers: [ChipAgentController],
  imports: [
    TypeOrmModule.forFeature([
      ChipAgentProfile,
      ChipAgentMemory,
      ChipAgentLog,
      Instance,
    ]),
    SettingsModule,
    AiModule,
    AntiBanModule,
  ],
  providers: [PersonaService, AgentConversationService, ChipAgentService],
  exports: [
    TypeOrmModule,
    PersonaService,
    AgentConversationService,
    ChipAgentService,
  ],
})
export class ChipAgentModule {}
