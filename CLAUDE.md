# Instruções para o Claude Code neste projeto

## Arquivo de pendências — regra obrigatória

Todas as tarefas pendentes, decisões abertas e itens a fazer ficam em
**`artifacts/pendentes`** (sem extensão). Nunca criar listas de tarefas
em outros arquivos ou só na conversa.

- Itens resolvidos viram `[x]` com data
- Data "Atualizado:" no topo sempre refletindo a última edição
- Novas pendências entram na seção PENDENTE — antes de ir ao ar com clientes reais

## O que é o I.Merca

SaaS web para mercearias/mercadinhos. Arquitetura:
- 1 Google Apps Script centralizado (conta Wellington) para todos os clientes
- 1 Google Sheet por cliente, isolado por token
- Frontend HTML/JS estático em GitHub Pages (src/)
- Painel admin Wellington em admin/index.html

## Arquivos principais

| Arquivo | Papel |
|---|---|
| `src/index.html` | App cliente — PDV, estoque, relatórios |
| `src/style.css` | Mobile-first + tema escuro |
| `src/app.js` | SPA + token injetado automático |
| `gas/backend.gs` | GAS SaaS multi-tenant v2.2 + billing |
| `admin/index.html` | Painel Wellington — clientes, pagamentos, dashboard MRR |
| `artifacts/pendentes` | Plano de trabalho, fases, pendências |
| `artifacts/IMerca — Kit.html` | Proposta + Guia + Árvore + Fluxo (4 abas) |
| `acessos_testes` | URL do GAS + credenciais de teste |

## GAS

- **URL implantada:** ver `acessos_testes`
- **Versão local:** v2.2 — parâmetro de ação é `acao` (português), não `action`
- **Ping:** `?acao=ping` retorna `{ok:true, versao:'2.2', ts:...}` sem token
- **Credenciais:** MASTER_SHEET_ID, ADMIN_TOKEN e CFG_PIN ficam em Script Properties — nunca no código

## Para atualizar o GAS sem perder credenciais

1. Copiar `gas/backend.gs`
2. Colar no editor GAS (substituir tudo)
3. Salvar
4. Implantar > Gerenciar implantações > editar versão > Nova versão > Implantar
   (NÃO criar nova implantação — a URL não muda)

## Regras de desenvolvimento

- Toda edição de HTML/JS → perguntar ao usuário se quer que um agente revisor seja rodado
- Toda mudança no plano de fases → atualizar `artifacts/pendentes` com checks e datas
- Toda decisão de arquitetura → registrar em DECISÕES FECHADAS com motivo
- Toda nova implantação → registrar em IMPLANTAÇÕES ATIVAS no pendentes
- `barrierDismissible: false` não se aplica (web, não Flutter) — mas todo modal destrutivo exige confirmação explícita
- Nunca hardcodar URL do GAS no código — o usuário configura via "Configurar servidor"
