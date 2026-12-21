import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  OneToOne,
  JoinColumn,
} from 'typeorm';
import { Instance } from '../../instances/entities/instance.entity';

/**
 * Persona fixa de um agente de chip (1:1 com Instance).
 * Gerada uma única vez pelo PersonaService e reutilizada em todas
 * as conversas daquele número, para manter identidade consistente.
 */
export interface ChipAgentPersona {
  nome: string;
  idade: number;
  cidade: string;
  uf: string;
  profissao: string;
  interesses: string[];
  tomEscrita: {
    formalidade: 'formal' | 'informal';
    girias: boolean;
    emoji: 'nunca' | 'as_vezes' | 'frequente';
  };
}

export interface ChipAgentActivityWindow {
  /** HH:mm */
  inicio: string;
  /** HH:mm */
  fim: string;
}

@Entity('chip_agent_profiles')
export class ChipAgentProfile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'instance_id', unique: true })
  instanceId: string;

  @OneToOne(() => Instance, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'instance_id' })
  instance: Instance;

  @Column('jsonb', { name: 'persona', default: {} })
  persona: ChipAgentPersona;

  @Column({ name: 'elevenlabs_voice_id', type: 'varchar', nullable: true })
  elevenlabsVoiceId: string | null;

  @Column('jsonb', { name: 'janelas_atividade', default: [] })
  janelasAtividade: ChipAgentActivityWindow[];

  @Column({ name: 'timezone', default: 'America/Sao_Paulo' })
  timezone: string;

  @Column({ name: 'active', default: false })
  active: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
