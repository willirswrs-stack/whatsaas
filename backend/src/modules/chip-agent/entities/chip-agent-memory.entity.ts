import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { ChipAgentProfile } from './chip-agent-profile.entity';

/**
 * Memória rolante de um par agente ↔ contato (outra instância).
 * Guarda apenas um resumo curto + metadados — nunca a conversa inteira —
 * para ser injetado no prompt sem estourar o contexto.
 */
@Entity('chip_agent_memories')
@Index(['agentProfileId', 'contactInstanceId'], { unique: true })
export class ChipAgentMemory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'agent_profile_id' })
  agentProfileId: string;

  @ManyToOne(() => ChipAgentProfile, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'agent_profile_id' })
  agentProfile: ChipAgentProfile;

  /** A outra instância (contato) desta conversa */
  @Column({ name: 'contact_instance_id' })
  contactInstanceId: string;

  @Column({ type: 'text', name: 'summary', default: '' })
  summary: string;

  /** Nível de intimidade 1–5; sobe +1 a cada 3 sessões */
  @Column({ name: 'intimacy_level', type: 'int', default: 1 })
  intimacyLevel: number;

  /** Total de sessões registradas com este contato */
  @Column({ name: 'session_count', type: 'int', default: 0 })
  sessionCount: number;

  @Column({ name: 'last_interaction_at', type: 'timestamp', nullable: true })
  lastInteractionAt: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
