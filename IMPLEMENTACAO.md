# Implementação — Camada de Agente por Número (chip-agent)

**Data:** 20/12/2026 · **Branch local:** `chip-agent` (clone de `willirswrs-stack/whatsaas`)
**Base:** especificação em `workspace/goals/whatsaas-app-redeploy-on-new-vps/files/especificacao-agente-por-numero-whatsaas.md`
**Status:** Fases 1–6 implementadas **e corrigidas após conferência cega** (ver seção própria abaixo). **Nada foi publicado** (nenhum push/deploy) — a publicação é o passo único no fim deste documento. **Não está pronto para ativar 20 números de uma vez: o caminho é piloto controlado com 1 número primeiro.**

---

## Resumo do que foi construído

Um módulo novo `backend/src/modules/chip-agent/` com um agente por número: persona fixa (PersonaService), memória rolante por par agente↔contato (AgentConversationService) e um "cérebro" que decide a próxima ação respeitando teto diário, saúde do chip, janelas de atividade e curva de parceiros (ChipAgentService). O envio continua sendo do WarmupService, pela fila e com os tempos do HumanBehaviorService — como a especificação mandava.

## Arquivos criados

### Backend — módulo novo `backend/src/modules/chip-agent/`
| Arquivo | O que é |
|---|---|
| `entities/chip-agent-profile.entity.ts` | Persona do número (1:1 com Instance): persona jsonb, voz ElevenLabs, janelas, fuso, active |
| `entities/chip-agent-memory.entity.ts` | Memória rolante por par: summary (≤600 chars), intimacy 1–5, sessionCount, lastInteractionAt; índice único do par |
| `entities/chip-agent-log.entity.ts` | Auditoria de todas as decisões do agente (inclusive `rest`) |
| `persona.service.ts` | Gera persona brasileira 1x (listas internas, sem repetir nome+cidade+profissão nem voz enquanto houver voz livre), edita com validação (janelas HH:mm, timezone IANA, persona), ativa/desativa validando proxy presente **e exclusivo**, warmupEnabled e integridade da persona |
| `agent-conversation.service.ts` | Gera turnos (text/audio/image/sticker) com persona+memória+últimas 6 msgs; áudio com a voz fixa via ElevenLabs; implementa o gancho `AgentTurnProvider` **com travas fail-closed** e a revalidação no envio; memória/log só após o 1º envio real |
| `chip-agent.service.ts` | Cérebro: `planNextAction` (kill switch → proxy/warmup → teto → saúde → janela → parceiro, tudo fail-closed) e `runOnce` (lock de par no Redis mantido durante a sessão agendada + teto de sessões por tenant, default 5; sem Redis não executa); registra o gancho no WarmupService no boot |
| `chip-agent.controller.ts` | Rotas `/chip-agent` (grade, detalhe, gerar persona, editar, ativar/desativar, log, diagnostics, report/daily) — escopadas ao tenant do JWT, **fail-closed sem tenantId (401)** |
| `chip-agent.module.ts` | Módulo Nest reunindo os serviços e importando Settings/Ai/AntiBan |
| `persona.service.spec.ts` / `agent-conversation.service.spec.ts` / `chip-agent.service.spec.ts` / `chip-agent.controller.spec.ts` | Testes do módulo (incl. regressões da conferência cega) |

### Backend — outros arquivos novos
| Arquivo | O que é |
|---|---|
| `backend/src/modules/anti-ban/media-proportions.ts` (+ spec) | Proporções/tetos de mídia como função pura testável; pool de mídia padrão com escolha determinística |
| `backend/src/modules/anti-ban/warmup.processor.spec.ts` | Regressão: mediaUrl sem re-síntese, voz determinística, trava no envio, registro pós-envio |
| `backend/src/modules/settings/dto/update-tenant-settings.dto.spec.ts` | Whitelist do kill switch no DTO de settings |

### Backend — migration
- `backend/src/migrations/1782600000000-CreateChipAgentTables.ts` — cria `chip_agent_profiles`, `chip_agent_memories` (índice único do par) e `chip_agent_logs` (índice profile+created_at). **Idempotente** (`IF NOT EXISTS`/`duplicate_object`), porque em não-produção o `synchronize` pode já ter criado as tabelas. **Não foi executada** (sem banco neste ambiente) — roda junto do deploy, ver passo único.

### Frontend
| Arquivo | O que é |
|---|---|
| `frontend/src/lib/chip-agent.ts` | Serviço de API + tipos dos endpoints `/chip-agent` e do kill switch (`/settings`) |
| `frontend/src/app/agentes/page.tsx` | Página "Agentes": grade de números com agente, números sem agente com "Gerar persona", detalhe com persona editável/janelas/log, e **botão de kill switch** (desligar/religar todos os agentes do tenant) |

## Arquivos existentes alterados
| Arquivo | Mudança |
|---|---|
| `backend/src/app.module.ts` | +2 linhas: import e registro do `ChipAgentModule` |
| `backend/src/modules/ai/ai.service.ts` | Método aditivo `generateAgentText(...)` com teto de tokens (default 400, máx. 1000), timeout de espera (default 30s) e fail-closed sem tenantId; tipo `WarmupConversation` ganhou campos opcionais do agente (`agentProfileId`, `agentGuardProfileIds`, `agentTextOnly`, `agentSession`, `mediaUrl` já existia) |
| `backend/src/modules/anti-ban/warmup.service.ts` | Gancho opcional `AgentTurnProvider` (geração + revalidação no envio + registro pós-envio); enqueue/live carregam guard/session; live revalida travas a cada turno, usa `mediaUrl` pré-sintetizado sem re-sintetizar e aplica teto de mídia; proporções de mídia delegadas a `media-proportions.ts` |
| `backend/src/modules/anti-ban/warmup.processor.ts` | Revalida travas do agente antes de enviar mensagem enfileirada (bloqueio sem retry); áudio com `mediaUrl` usa o arquivo direto (sem custo duplo/voz aleatória); sem `mediaUrl`, síntese padrão com voz **determinística** por instância; notifica registro da sessão após envio |
| `backend/src/modules/settings/dto/update-tenant-settings.dto.ts` | Whitelist: `extraSettings.agentGlobalEnabled` (kill switch) e `chipAgentMaxConcurrentSessions`, além de `customLlmKey/customLlmUrl` que o service já aceitava |
| `backend/src/modules/settings/settings.service.ts` | `chipAgentElevenLabsVoiceIds` no `GlobalConfig`: preservado e sanitizado no update global (antes era descartado) |
| `frontend/src/components/Sidebar.tsx` | +1 item de menu: "Agentes" → `/agentes` |

---

## Correções da conferência cega (20/12/2026)

### Bloqueadores — resolvidos
1. **Travas no gancho real, fail-closed.** `getAgentConversation` relê instâncias frescas e só gera conversa do agente se **todos** os agentes ativos do par passarem: kill switch do tenant, `profile.active`, `warmupEnabled` (dois lados), proxy presente, janela de atividade (timezone/janela inválida fecha), teto diário (turnos limitados pelo restante) e saúde do chip. Erro de leitura de qualquer trava ⇒ retorna `null` e o warmup padrão assume (o agente não fala). `planNextAction` ganhou as mesmas pré-condições e deixou de ser fail-open em saúde/kill switch. **Mensagens enfileiradas e live revalidam as travas no envio** (`canSendAgentMessage` via processor/live; bloqueio não gera retry). Log `rest` registra o motivo no gancho.
2. **Voz fixa sem custo duplo.** Áudio do agente sintetizado com a voz da persona vai em `mediaUrl` e processor/live **usam o arquivo direto**, sem re-sintetizar. Sem `mediaUrl`, caminho padrão com voz determinística por instância (processor não sorteia mais). VoiceId sem chave ElevenLabs ou erro de síntese: nada é sintetizado/persistido na geração (sem mp3 órfão), o envio usa o padrão. Falha de geração no meio limpa áudios já sintetizados daquela conversa. Sem voiceId fixo, a geração não sintetiza (o padrão sintetiza 1x no envio).
3. **Mídia nos primeiros dias e teto.** Se qualquer agente do par está em `warmupDay <= 3`, a conversa inteira é só texto (`agentTextOnly`) e `enforceMediaProportions` força texto removendo `mediaUrl`. Conversa do agente 100% texto **não** recebe mídia injetada. Teto de mídia: ≤40% dos turnos (mín. 1), áudio ≤20% (arred. p/ cima), imagem/sticker ≤1 a cada ~10; excesso rebaixado a texto. Geração também limita mídia e evita mídia consecutiva. Live agora aplica o mesmo teto (antes não aplicava).
4. **Cross-tenant bloqueado.** Par de tenants diferentes (ou `tenantId` do chamador divergente do dono) ⇒ `null` (warmup padrão). Geração/resumo usam **sempre o tenant dono da persona** (nunca o do contato); `buildTurn`/`recordSession` lançam em par cross-tenant ou tenant dono desconhecido. Memória/log do registro pós-envio conferem o tenant antes de gravar.

### Altos — corrigidos
- **Curva de parceiros** no `choosePartner`: teto de parceiros distintos/dia agora é respeitado (atingido o teto, só retoma quem já falou hoje; antes parceiro novo tinha prioridade sempre) e a fórmula foi alinhada ao `getScheduleForInstance` (cold 60d, warm/groups 30d, demais 14d).
- **Lock/concorrência:** lock do par não libera mais no enqueue — TTL estendido para a duração agendada + 5min e expira sozinho; sem Redis, `runOnce` **não executa** (fail-closed; warmup padrão intacto). Residual abaixo.
- **Memória/relatório:** memória e log `conversation_generated` só contam **após o primeiro envio real** (dedupe por `sessionId` no processo); relatório não soma mais `session_executed` em `conversations` (campo novo `sessionsExecuted`).
- **Validação:** edição/ativação validam janelas (HH:mm, 1–6, início≠fim), timezone IANA, persona (idade 18–90, UF, interesses, tom) e **proxy exclusivo** na ativação; diagnostics ganhou `activeWithSharedProxy`.
- **Custo/latência:** `generateAgentText` com `maxTokens` limitado e timeout de espera; turnos pedem 300 tokens, genérico 200, resumo 300.
- **Settings/UI:** whitelist do kill switch/vozes (DTO + preservação no update global) e botão de kill switch na página Agentes.
- **Controller fail-closed:** sem `tenantId` no JWT ⇒ 401 (não usa mais `user.id` como tenant nem libera sem escopo).
- **Migration/synchronize:** migration idempotente.
- **Frontend N+1:** grade busca saúde/log em paralelo por linha (residual abaixo). Voz da persona não repete enquanto houver voz livre na lista.

### Pendências honestas (não resolvidas nesta correção)
- **Scheduler:** nenhum cron chama `runOnce` automaticamente — decisão de operação do Willian (muda volume de sessões). Hoje o agente atua nas sessões que as rotinas existentes já criam, via gancho com travas.
- **`group_interact`:** tipo existe, `planNextAction` não emite; integração com GroupWarmupService fora do escopo.
- **Slot de concorrência do tenant** é liberado no enqueue (contador simples sem expiração por sessão; corrigir exige redesenho com sorted set/leases). O lock do par, esse sim, cobre a sessão.
- **Gancho sem lock de par:** sessões criadas pelas rotinas globais não passam pelo lock do `runOnce` (a rotina global já deduplica pares por ciclo); dois ciclos podem gerar conversas do mesmo par em sequência — as travas/teto revalidados no envio limitam o dano.
- **Pool de mídia padrão pequeno** (2 imagens, 1 sticker): tetos evitam repetir dentro da conversa e a escolha é determinística por instância+conteúdo, mas repetição entre conversas continua até existir biblioteca de mídia.
- **Registro pós-envio** usa dedupe em memória: restart entre envio e registro pode **perder** o registro da sessão (não duplica). Timeout de `generateAgentText` não cancela a requisição no provedor (custo residual possível).
- **Grade de agentes** ainda faz 2 consultas por agente (paralelizadas); agregação SQL é melhoria futura. Persona guard na UI é básico (backend valida de verdade).
- **Migration não executada** e **frontend build não confirmado** neste ambiente (abaixo).

---

## Evidência de build e testes (comandos executados neste clone, após as correções)

### Backend — build
```
cd backend && npm run build   →   nest build OK (sem erros)
```

### Backend — testes focados (chip-agent + regressões novas)
```
npx jest src/modules/chip-agent src/modules/anti-ban/media-proportions.spec.ts \
         src/modules/anti-ban/warmup.processor.spec.ts \
         src/modules/settings/dto/update-tenant-settings.dto.spec.ts
→ Test Suites: 7 passed, 7 total
→ Tests:       75 passed, 75 total
```
Cobrem, entre outros: kill switch/erro de leitura/saúde/proxy/warmup/teto/janela ⇒ gancho retorna null sem gerar; cross-tenant ⇒ null sem IA/memória; primeiros dias só texto; teto de mídia; revalidação no envio; voz fixa sem re-síntese no processor; fallback ElevenLabs sem arquivo órfão; memória só após envio com dedupe; curva de parceiros; lock mantido durante a sessão e fail-closed sem Redis; proxy exclusivo; validação de janelas/timezone/persona; controller 401 sem tenant; relatório sem dupla contagem; whitelist do kill switch.

### Backend — regressão (suíte completa)
```
npx jest
  HEAD puro (medido na entrega anterior): 22 suites (13F/9P) · 189 testes (54F/135P)
  Esta branch agora:                      29 suites (13F/16P) · 264 testes (54F/210P)
  → +7 suites e +75 testes novos, TODOS passando; as 54 falhas são as MESMAS do HEAD
    (ex.: socks-proxy-agent ESM quebra o Jest/CommonJS em suítes pré-existentes).
```

### Frontend
```
cd frontend && npx tsc --noEmit  →  apenas 3 erros pré-existentes em src/app/farm/page.tsx
                                    (arquivo não tocado); arquivos novos limpos.
cd frontend && npm run build     →  FALHA neste sandbox: Turbopack não baixa Inter/Outfit
                                    do Google Fonts (src/app/layout.tsx, pré-existente;
                                    o fetcher não usa o proxy desta máquina).
```
O `next build` precisa ser confirmado no ambiente normal (Antigravity/VPS, internet direta) antes do deploy do frontend.

## Decisões e desvios honestos em relação à especificação

1. **Persona sem IA:** gerada por banco de listas (determinístico, grátis, testável) — a IA entra nas conversas.
2. **Voz da persona:** lista em `chipAgentElevenLabsVoiceIds` nas configurações globais; vazia ⇒ persona sem voz fixa e áudio pelo caminho padrão determinístico.
3. **`group_interact`** e **scheduler do `runOnce`**: pendências declaradas acima, decisão de operação.
4. **Kill switch:** `extraSettings.agentGlobalEnabled` do tenant (default ligado), ajustável pelo botão na página Agentes; teto de sessões em `extraSettings.chipAgentMaxConcurrentSessions` (default 5).
5. **Relatório diário** dos `chip_agent_logs` do dia: `conversations` conta `conversation_generated` (pós-envio) uma única vez; `sessionsExecuted` é o agendamento via `runOnce`.

## Pré-requisitos operacionais (antes de ativar agentes de verdade)
- Chave nova da Webshare e **1 proxy exclusivo vinculado por número** (ativação recusa sem proxy ou com proxy compartilhado).
- Números conectados via QR, `warmupEnabled` ligado, janelas/timezone conferidos.
- Chave ElevenLabs configurada se quiser voz fixa (sem ela, áudio cai para a voz padrão determinística).
- Conferir `GET /chip-agent/diagnostics` (duplicadas, sem proxy, proxy compartilhado) e a página **Agentes**.

---

## Passo único de publicação e piloto (para o Willian)

Tudo está na branch local `chip-agent` deste clone — nenhum push/deploy foi feito.

1. **Publicar (uma aprovação):** revisar este arquivo e autorizar o push da branch `chip-agent` para `willirswrs-stack/whatsaas` (ou aplicar o conteúdo no projeto do Antigravity).
2. **Subir o backend:** no ambiente do WhatSaas:
   ```
   cd backend && npm run migration:run   # cria as 3 tabelas chip_agent_* (idempotente)
   npm run build && (restart do serviço)
   ```
3. **Subir o frontend:** `cd frontend && npm run build` (confirmar que passa lá) e deploy de costume (página `/agentes`).
4. **Piloto controlado — 1 número, não 20:** abrir **Agentes** → escolher **um** número conectado, com proxy exclusivo e warmup ligado → **Gerar persona** → conferir/editar persona, janelas e voz → **Ativar só esse** → acompanhar por pelo menos um ciclo completo: log de decisões, conversas geradas, áudios com a voz fixa, teto/janela respeitados e o kill switch desligando/religando. Só depois do piloto limpo, ativar em lotes pequenos (ex.: 5 por vez) conferindo diagnostics a cada lote.
