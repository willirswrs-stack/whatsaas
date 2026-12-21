# src/admin × src/modules/admin — quem é quem (P2-7)

A auditoria de 20/12/2026 apontou "duplicidade estrutural" entre estes dois
lugares. Não é duplicidade de código — são responsabilidades diferentes que
só pareciam iguais pelo nome:

| Pasta | O que é | Rotas |
|---|---|---|
| `src/modules/admin/` | **API de administração** do produto: stats globais, gestão de tenants, planos, feature toggles (kill switches), logs. Protegida por JWT + `AdminGuard` (role `super_admin`). | `/api/v1/admin/*` |
| `src/admin/` (este diretório) | **Proxy de painéis internos**: repassa `/admin/panels/evolution` e `/admin/panels/waha` pras UIs das engines, atrás do `SuperAdminMiddleware` (Basic Auth ou JWT de super_admin). Não tem regra de negócio — é só ponte de acesso pras telas das engines. | `/admin/panels/*` |

Regra prática: regra de negócio de administração nasce em `modules/admin`;
este diretório só ganha código se um novo painel interno precisar de proxy.

## E o módulo tenants?

`src/modules/tenants/` contém **só as entidades** (`Tenant`, `User`,
`SubscriptionPlan`) — de propósito: tenant é um conceito transversal.
Quem **gerencia** tenants é:

- cadastro/seed/planos padrão → `modules/auth` (`AuthService`);
- gestão pelo super-admin (listar, inspecionar, impersonar) → `modules/admin`;
- leitura/escrita de configurações por tenant → `modules/settings`.

Não criar `TenantsService` novo sem necessidade real: a gestão já tem dono
nos três módulos acima.
