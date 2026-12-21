import { useCallback, useEffect, useState } from 'react';
import { instancesService, Instance } from '@/lib/instances';
import { warmupService, WarmupStats } from '@/lib/warmup';

/**
 * FONTE UNICA de dados de chip do frontend (tour P1-8).
 *
 * Chips, Farm e Warm-up sao TRES LENTES sobre os mesmos chips — nao tres
 * produtos diferentes:
 *  - /chips   (Painel)      → conectar, parear e gerenciar os numeros;
 *  - /farm    (Estoque)     → inventario fisico/detalhes de cada chip;
 *  - /warmup  (Aquecimento) → sessoes e progresso de aquecimento.
 *
 * Antes cada tela buscava os chips por um caminho proprio. Agora TODA
 * leitura de chip passa por este modulo: `fetchChips` (instancias base) e
 * `fetchWarmupChips` (a mesma base enriquecida com os dados de aquecimento).
 * Nenhuma regra de negocio muda — e organizacao de codigo + rotulos claros.
 */
export async function fetchChips(): Promise<Instance[]> {
    return instancesService.list();
}

export async function fetchWarmupChips(): Promise<WarmupStats> {
    return warmupService.getStats();
}

export function useChips() {
    const [chips, setChips] = useState<Instance[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const reload = useCallback(async () => {
        setIsLoading(true);
        try {
            const data = await fetchChips();
            setChips(data);
            setError(null);
        } catch (err: any) {
            setError(err?.message || 'Erro ao carregar os chips');
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        reload();
    }, [reload]);

    return { chips, isLoading, error, reload };
}

/** Subtitulos que deixam explicita a lente de cada tela de chip. */
export const CHIP_LENS_SUBTITLES = {
    chips: 'Painel dos chips — conectar, parear e gerenciar seus números de WhatsApp',
    farm: 'Estoque de chips — inventário e detalhes físicos de cada número (os mesmos chips do Painel)',
    warmup: 'Aquecimento — sessões e progresso dos mesmos chips do Painel, rumo à maturidade',
} as const;
