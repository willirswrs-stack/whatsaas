import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { ChipAgentProfile } from './chip-agent-profile.entity';

/**
 * Auditoria das decisões do agente: cada ação planejada/executada
 * (inclusive 'rest') gera um registro com motivo. É a fonte do
 * painel por número.
 */
@Entity('chip_agent_logs')
@Index(['agentProfileId', 'createdAt'])
export class ChipAgentLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'agent_profile_id' })
  agentProfileId: string;

  @ManyToOne(() => ChipAgentProfile, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'agent_profile_id' })
  agentProfile: ChipAgentProfile;

  /** Ex.: 'start_conversation', 'reply', 'group_interact', 'rest', 'session_executed', 'activated', 'deactivated' */
  @Column({ name: 'action', type: 'varchar' })
  action: string;

  @Column({ name: 'reason', type: 'text', nullable: true })
  reason: string | null;

  @Column('jsonb', { name: 'metadata', default: {} })
  metadata: Record<string, any>;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
