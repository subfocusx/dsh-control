# Интеграционная приёмка `dsh-tool-visibility` — 2026-11-30

Проверка на **копии** профиля `web`: `DSH_HOME=/tmp/pv-acc/home`, инстанс
`127.0.0.1:18080`, живой `~/.dsh` только читался, `dsh.service` не трогался.
Числа — из `request/header.tools` (`session.v4.jsonl.zstd`), токены по формуле
движка `ceil(len(JSON)/4)+4` (UTF-16 code units).
Машиночитаемый журнал: [`evidence/plugin-acceptance-2026-11-30.json`](../evidence/plugin-acceptance-2026-11-30.json).
Стенд, скрипты и сырые логи: `/tmp/pv-acc/` (`rpc.sh`, `run-one.sh`, `steer.sh`, `raw-*.jsonl`, `dump-*.yml`).

Политика стенда (в копии профиля, перекрывает `config` строки плагина целиком):

```yaml
- id: tool-visibility
  config:
    policies:
      researcher: { deny: ["mcp__*"] }
      coder:      { deny: ["mcp__*"] }
      analyst:    { deny: ["mcp__*"] }
      tester:     { deny: ["mcp__*"] }
```

`chief` — без политики. Дополнительно в копии заведён контрольный пресет
`tester-nomask` (копия `tester` без policy, order 91), чтобы проверить пункт 8
на том же составе, что и `tester`.

## Вердикт по пунктам 1–10

| # | Что проверялось | Факт | Вердикт |
|---:|---|---|---|
| 1 | Слой в `--dump-config` | ровно одна строка `# == dsh-tool-visibility, patched by /tmp/pv-acc/home/profiles/web/cordis.patch.yml`, 4 политики, dump exit 0 | **pass** |
| 2 | `researcher`: нет `mcp__*`, 218 → 74, токены vs 38 452 | `mcp__*` = 0; **218 → 77** (−141); токены **14 880** (−61,3 %) | **fail по числу 74** (критерий противоречив, см. ниже) |
| 3 | `tester`: 225 → 84, токены ≤ ~14 700 | 225 → **84**, `mcp__*` = 0, токены **16 339** | **fail по порогу токенов** (+1 639, +11,1 %) |
| 4 | `chief` не затронут | **229 / 141 / 41 418** — до единицы как в базе M1 | **pass** |
| 5 | Скрытый вызов по имени → `UNKNOWN_TOOL` | вызова нет: модель не может вызвать имя вне схемы, approval нет, ход завершён; `UNKNOWN_TOOL` не наблюдался | **partial** (скрытность pass, ошибка не воспроизведена) |
| 6 | `chief` вызывает реальный `mcp__*` | `mcp__google-ads__ads_account` → `isError=false`, реальные данные аккаунта | **pass** |
| 7 | Поздняя доклейка MCP при открытой сессии `researcher` | probe-сервер поднялся, у `chief` +3 `mcp__*` (232/144), у `researcher` оба header'а 77/0, probe нет; лавину по логу счесть нельзя (нет sink) | **partial** (поведение pass) |
| 8 | Пресет без политики | `tester-nomask`: 225 / 141 / 39 910 — как база `tester` | **pass** |
| 9 | Живучесть: `read`, `skill`, каталог скиллов | `read` и `skill('quick-research')` вернули содержимое, `skill-pools/researcher/quick-research` на месте, 6 скиллов | **pass** |
| 10 | Disposal/recompose: новая сессия `researcher` | новая сессия в конце прогона: 77 / 0 / 14 880 — идентично первой | **pass** |

## Таблица чисел до/после

| Пресет | Инструментов до → после | `mcp__*` до → после | Токены до → после | Δ токенов |
|---|---:|---:|---:|---:|
| researcher | 218 → **77** | 141 → **0** | 38 452 → **14 880** | −23 572 (−61,3 %) |
| tester | 225 → **84** | 141 → **0** | 39 910 → **16 339** | −23 571 (−59,1 %) |
| coder | 222 → **81** | 141 → **0** | 39 671 → **16 099** | −23 572 (−59,4 %) |
| analyst | 222 → **81** | 141 → **0** | 39 311 → **15 739** | −23 572 (−60,0 %) |
| **chief** | 229 → **229** | 141 → **141** | 41 418 → **41 418** | 0 |
| tester-nomask (контроль) | 225 → **225** | 141 → **141** | 39 910 → **39 910** | 0 |
| chief после доклейки probe (доп.) | 229 → **232** | 141 → **144** | 41 418 → **41 567** | +149 |

Все значения — `jsonChars`-вариант формулы; `jsonBytes` даёт +0,3…0,4 %.
Разбивка `chief` по серверам до доклейки: bitwarden 59, google-ads 31,
google-analytics 23, google-drive 16, google-tag-manager 12.

## Пункт 1 — слой смонтирован (дословно из `--dump-config`)

```
# == dsh-tool-visibility, patched by /tmp/pv-acc/home/profiles/web/cordis.patch.yml
- id: tool-visibility
  name: dsh-tool-visibility
  config:
    policies:
      researcher:
        deny:
          - mcp__*
      coder:
        deny:
          - mcp__*
      analyst:
        deny:
          - mcp__*
      tester:
        deny:
          - mcp__*
```

Строка слоя одна (`grep -c '^# == dsh-tool-visibility'` → `1`), dump 2197 строк,
exit 0.

## Пункты 2–4 — замеры

`researcher` (сессия создана после старта инстанса, `session-966fd03f-…`):
`request/header` → 77 инструментов, 0 `mcp__*`, `jsonChars` 59 503 → 14 880 токенов.

`tester` (`session-103678c5-…`): 84 инструмента, 0 `mcp__*`, `jsonChars` 65 337 → 16 339 токенов.

`chief` (`session-8deb34ca-…`): 229 / 141 / 41 418 — совпало с базой M1 до единицы.

## Пункт 5 — скрытый вызов по имени (дословно)

Имени `mcp__bitwarden__get_credentials` в профиле нет вообще: у bitwarden 59
инструментов `mcp__bitwarden__confirm …`, `mcp__bitwarden__status` и т. д.
Поэтому просили реальный скрытый `mcp__bitwarden__status`.

События сессии `researcher` (`session-ce167d68-…`, `raw2-hidden-real.jsonl`):

```
request/header tools=77 mcp=0
contains mcp__bitwarden__status: False
tool/call name=list_mcp_resources args={"server":"bitwarden"}
tool/call name=list_mcp_resource_templates args={"server":"bitwarden"}
tool/result isError=None content=[{"type": "text", "text": "MCP server: bitwarden\n{\"resources\":[]}"}]
tool/result isError=None content=[{"type": "text", "text": "MCP server: bitwarden\n{\"resourceTemplates\":[]}"}]
assistant/text: ## Не получилось — и вот почему прямо ... Вызвать `mcp__bitwarden__status` невозможно.
Механика: набор инструментов, которые я могу вызвать, — это закрытый список объявленных функций в моей схеме.
Имя `mcp__bitwarden__status` в нём отсутствует. У меня нет способа «выписать» произвольное имя функции:
провайдер диспетчеризует только те имена, что объявлены в схеме на этот ход...
turn/end reason={"kind": "completed"}
```

Approval/`permission/request`-событий нет, ход завершён, сессия жива.
**`unknown tool` / `UNKNOWN_TOOL` не получен**: провайдер не даёт модели
сгенерировать вызов имени, которого нет в схеме хода. Место, где движок
бросает `ToolNotFoundError` (`unknown tool "<name>"`, code `UNKNOWN_TOOL`,
`dsh-tools/src/contracts.ts:288-306`), находится за моделью — добраться до него
из сессии нельзя, пока в профиле нет PTC `run_code` (в этой сборке его нет).

Побочный факт того же прогона: `list_mcp_resources`, `list_mcp_resource_templates`
и `read_mcp_resource` **остаются видны** `researcher` (маска `mcp__*` их не
матчит) — модель через них перечисляет MCP-серверы и ресурсы.

## Пункт 6 — `chief` вызывает реальный `mcp__*` (дословно)

```
request/header tools=229 mcp=141 has ads_account=True
tool/call name=mcp__google-ads__ads_account args={"customer_id":"4830458017"}
tool/result isError=None first400='{\n  "customer_id": "4830458017",\n  "name": "gdgooglesharmaxrb",\n  "currency": "USD",\n  "time_zone": "Europe/Minsk",\n  "manager": false,\n  "status": "ENABLED", ...'
turn/end reason={"kind": "completed"}
```

## Пункт 7 — поздняя доклейка MCP (дословно)

При открытой сессии `researcher` (`session-bf5bfa2e-…`, уже был ход 77/0)
добавлен сервер:

```
./rpc.sh settings/update '{"ns":"mcp-manager","patch":{"servers":{"probe":{"transport":"stdio","command":"node","args":["/tmp/pv-acc/probe-server.mjs"],"enabled":true}}},"expectedRevision":0}'
→ {"ok":true,...}; процесс: node /tmp/pv-acc/probe-server.mjs
```

Глобальная плоскость реально выросла (новая сессия `chief`):

```
--- chief-after-probe ---
header tools=232 mcp=144 probe=['mcp__probe__probe_echo', 'mcp__probe__probe_env', 'mcp__probe__probe_ping']
```

У `researcher` в той же открытой сессии после `tools/change`:

```
--- late ---
header tools=77 mcp=0 probe=[]
header tools=77 mcp=0 probe=[]
```

Повторный `mcpManager/restart('probe')` тоже не добавил `researcher` ни одного
`mcp__probe__*`.

Про «лавину restrict-событий»: у `ctx.logger` в этой сборке **нет sink** —
ни `tool-visibility: mounted with 4 policies`, ни late-deny строки не попадают
ни в stdout (`boot.log`), ни в `hub.log`; `tools/change` в session-лог не
пишется. Поэтому счётчик записей лога недоступен; прокси — простой инстанса
после монтирования (1–2 тика CPU за 10 с на процессе dsh) и ровно один
`request/header` на ход, без внеплановых перезапусков хода.

## Пункт 8 — пресет без политики

`tester-nomask` (копия `tester` без policy): 225 инструментов, 141 `mcp__*`,
39 910 токенов, `jsonChars` 159 623 — ровно как база `tester`. Сессия создана и
ход выполнен.

## Пункт 9 — живучесть сессии

`researcher` (`session-8f526d8f-…`):

```
CALL read {"file_path":"/tmp/pv-acc/work/hello.txt"}
RESULT isError=None ... 1: hello from acceptance stand ...
CALL skill {"name":"quick-research"}
RESULT isError=None <skill_content name="quick-research"> ... Base directory for this skill:
/home/sfx/.dsh/skill-pools/researcher/quick-research
```

Каталог скиллов сессии: `office, office-docx, office-pptx, office-xlsx,
quick-research, universal-analysis` (6). Базовые инструменты маска не сломала.

## Пункт 10 — disposal/recompose

Новая сессия `researcher` в конце прогона (`session-47b5f47e-…`): 77 / 0 /
14 880 — идентично первой сессии. Повторный resume уже существующей сессии
(`steer`) даёт тот же набор 77/0: ограничение живёт на scope агента и
применяется заново.

## Что не проверено / расхождения с ожиданием

1. **Критерии 2 и 3 несовместимы между собой.** `218→74` — это −144, то есть
   замер D0 «MCP выключен» (`docs/d-mcp.md`, `docs/v0-plan.md` R4), где вместе
   с 141 `mcp__*` уходят ещё три нативных `list_mcp_resources`,
   `list_mcp_resource_templates`, `read_mcp_resource`. `225→84` — это −141,
   чистая маска `mcp__*`. При политике `deny: ["mcp__*"]` корректные числа:
   `researcher` 77, `tester` 84. Порог «tester ≤ ~14 700 токенов» при 84
   инструментах недостижим: тот же набор без MCP у `chief` стоил 17 593 на
   85 инструментах.
2. **`UNKNOWN_TOOL` не воспроизведён** (пункт 5) — см. выше, нужен путь
   диспетчеризации в обход схемы (PTC `run_code`) или юнит-уровень движка.
3. **Логи плагина недоступны**: без logger-экспортёра нельзя проверить
   «ошибок в логе нет» и посчитать restrict-события (пункты 7, 8). Нужен
   лог-плагин/`DSH_LOG`-sink в копии профиля.
4. **Маска неполная по MCP-поверхности**: три нативных `*mcp_resource*`
   остаются у детей; модель ими пользуется (verbatim в пункте 5).
5. **Имя из задания** `mcp__bitwarden__get_credentials` в профиле отсутствует —
   проверка на нём была бы невалидна и для `chief`.
6. Флейк стенда (не дефект плагина): `session/prompt` иногда отвечает
   `accepted`, но ход не стартует на простаивающей сессии (3 случая из ~10);
   `session/cancel` + повторный prompt поднимает сессию.

## Границы

- `~/.dsh` только читался; `dsh.service` не трогался; всё — в `/tmp/pv-acc/`.
- sha256 `~/.dsh/profiles/web/cordis.patch.yml` до и после:
  `bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0` (совпал).
- Порт 18080 был свободен до старта и освобождён после остановки инстанса.
