# D — MCP в scope пресета: механизм и цена (2026-11-30)

Проверка на изолированной копии профиля `web` (`DSH_HOME=/tmp/d-mcp/home`,
`127.0.0.1:18080`). Живой `~/.dsh` только читался: sha256
`~/.dsh/profiles/web/cordis.patch.yml` до и после —
`bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0` (совпал).
`dsh.service` не трогался. Машиночитаемый журнал: `evidence/d-mcp-2026-11-30.json`.

## Сводка чисел

| Состояние | Пресет | Инструментов | `mcp__*` | Токены схемы | Δ инструментов | Δ токенов |
|---|---|---:|---:|---:|---:|---:|
| База (M1, воспроизведена) | researcher | 218 | 141 | 38 452 | — | — |
| База | chief | 229 | 141 | 41 418 | — | — |
| База | tester | 225 | 141 | 39 910 | — | — |
| **D0** MCP выключен | researcher | 74 | 0 | 14 626 | −144 | −23 826 (−62,0 %) |
| **D0** MCP выключен | chief | 85 | 0 | 17 593 | −144 | −23 825 (−57,5 %) |
| **D1** probe в tester | tester | 228 | 144 | 40 058 | +3 | +148 |
| **D1** probe в tester | researcher | 218 | 141 | 38 452 | 0 | 0 |
| **D1** probe в tester | chief | 229 | 141 | 41 418 | 0 | 0 |

D0 — верхняя граница экономии «убрать MCP у роли»: 144 инструмента и ~23,8 тыс. токенов
схем на роль. Вместе с 141 `mcp__*` исчезают ещё 3 нативных инструмента
`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`.

D1 добавляет 3 инструмента и 148 токенов схемы к `tester`; `researcher`/`chief` не меняются.

## D1: что подтвердилось и чего стоило

Подтверждено исполнением:

- `tester` видит `mcp__probe__probe_ping|probe_echo|probe_env` в `request/header.tools` (228 инструментов, 144 `mcp__*`).
- `researcher` и `chief` этих инструментов не видят (218/141 и 229/141).
- `mcp__probe__probe_env` из сессии `tester` вернул `tool/result`, побайтово равный
  тестовому значению из копии `.credentials.yaml` — шаблон раскрылся.
- В YAML копии и в `--dump-config` значения секрета нет (0 совпадений), `--dump-config` — exit 0.
- `researcher` на просьбу вызвать `mcp__probe__probe_env` ответил, что такого инструмента
  в сессии нет; `tool-call` не появился.

Одной строки в пресете **недостаточно**. Рабочая конфигурация — три структурных элемента:

```yaml
- id: probe-mcp
  name: cordis:group
  group: true
  isolate: { credentials: true }
  config:
    - id: credentials
      name: '@deepseek-ai/dsh-credentials-local'
    - id: dsh-mcp-client
      name: '@deepseek-ai/dsh-mcp-client'
      inject: [tools, credentials]
      config: { serverName: probe, transport: stdio, command: node, ... }
```

Две отвергнутые формы (точные ошибки в журнале):

1. `credentials` и `dsh-mcp-client` соседними строками пресета: `agent-preset/invalid`,
   `service "credentials" has been registered at <LocalCredentialProvider>` — провайдер
   пытается зарегистрироваться в корневом realm, где он уже есть.
2. Группа с `isolate: {credentials: true}`, но без row-level `inject`: `agent-preset/invalid`,
   `MCP credential templates require a credentials provider` — клиент активируется раньше провайдера.

Ссылка на секрет должна быть POSIX-именем: шаблон — `\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}`
(`dsh-mcp-client/src/templates.ts:14`). Запись `probe/test-token` из задания как
`${credential:probe/test-token}` невалидна; использован `refs.PROBE_TEST_TOKEN`.

## D2: чего изоляция не делает

- Глобальные 141 `mcp__*` остаются у всех: `researcher` 141, `chief` 141 в сборке D1.
- Per-preset клиент только **добавляет** инструменты своей роли; чужие инструменты он не убирает.
- Декларативного способа скрыть глобальные MCP у пресета нет: в `--dump-config` (exit 0) и
  в JSON от `--dump-config-schema` ноль вхождений `restrict`; в README `dsh-mcp-client`,
  `dsh-mcp-manager`, `dsh-agent-preset` такого поля нет. Оговорка: `--dump-config-schema` на этом
  профиле завершается кодом 1 и на нетронутой копии (10 ошибок «unrecognized Loader tree carrier»),
  поэтому отсутствие `restrict` подтверждено ещё и чистым `--dump-config`.
- Единственный путь — код-плагин, вызывающий `ctx.tools.restrict({deny|allow})` в scope агента
  (`dsh-tools/src/index.ts:162,165,182`; `dsh-tools/README.md:88`). Маска может называть только
  известные глобальные инструменты. Это не YAML-настройка.
- `dsh-mcp-manager/README.md:32`: менеджер управляет только глобальной плоскостью.

Вывод: без отдельного механизма скрытия число инструментов роли от переноса серверов
в пресет только растёт (225 → 228 у `tester`).

## D3: цена

- **Процессы MCP:** база 5 → D1 6 (+1 `probe-server.mjs`). Probe поднимается при монтировании
  пресета на старте Host; четыре последовательные сессии `tester` дали всё тот же один процесс.
  D0 — 0 процессов.
- **Задержка спавна** (`session.createdAt` → первый `request/header.time`), мс:
  база `[390, 314, 258]`, медиана 314; D1 `[675, 272, 266, 445]`, медиана 358,5.
  Разброс перекрывается; устойчивого штрафа на 3–4 замерах не видно (первые замеры после
  старта завышены синхронизацией инструментов).
- **Инструкции сервера в системном промпте:** 241 символ; блок атрибуции целиком 266 символов;
  плюс 8 символов в списке MCP-resource серверов. Итоговая дельта системного промпта `tester`:
  **+274 символа** (8 934 → 9 208).
- **Дельта контекста `tester`:** +3 инструмента, +148 токенов схемы (39 910 → 40 058).

## Что не проверено

- Параллельные субагенты: множитель процессов и задержки при двух живых `tester` одновременно.
- Падение probe-сервера после старта (reconnect) и уведомления об изменении списка инструментов.
- Эксперимент со скрытием через `ctx.tools.restrict` (нужен плагин, здесь не реализован).
- Холодный старт: в одном прогоне первая сессия после старта получила 84 инструмента и 0 `mcp__*`,
  потому что синхронизация MCP ещё не завершилась. Замеры базы берутся из прогретых сессий;
  для воспроизводимости первый ход после старта в замер не включать.

## Воспроизведение

`/tmp/d-mcp/`: `cordis.patch.orig` (исходный), `cordis.patch.d1.yml` (рабочий D1),
`probe-server.mjs`, `run-one.sh`, `prompt-wait.sh`, `measure2.mjs`, `evidence/*.json`,
`dump-base.yml`, `dump-d0.yml`, `dump-d1-final.yml`, `processes-d1.txt`.
