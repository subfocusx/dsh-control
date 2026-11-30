# Boot-проверка копии профиля после `apply deploy` (2026-11-30)

Страховка перед рестартом живого сервиса: проверялось не «патч валиден на бумаге»,
а что **копия профиля после `apply deploy` реально поднимается** и выдаёт ожидаемые
наборы инструментов и скиллов у ролей — на новых сессиях живого инстанса.

| Что | Значение |
|---|---|
| Изолированный `DSH_HOME` | `/tmp/deploy-boot/home` |
| Копия профиля | `/tmp/deploy-boot/home/profiles/web` (`cp -a` живого) |
| Инстанс | `http://127.0.0.1:18086/` (движок `/home/sfx/dsh`, dsh 0.2.2-rc.5, node v24.22.3) |
| Рабочий каталог сессий | `/tmp/deploy-boot/work` |
| Живой `~/.dsh` | только чтение; `dsh.service` не трогался |
| Замер | первый `request/header` в `sessions/<slug>/<sid>/session.v4.jsonl.zstd` (через `zstdcat`) |
| Токены | `ceil(len(JSON.stringify(tools))/4) + 4`, `len` = UTF-16 code units |
| Машиночитаемые данные | `evidence/deploy-boot-2026-11-30.json` |

## sha256 живого профиля: до и после

```
bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0  ~/.dsh/profiles/web/cordis.patch.yml   (до и после)
0f87763e227de4b49db7b81846ba68bc6d8b322e7940624817764b21093dada3  ~/.dsh/profiles/web/package.json        (до и после)
```

mtime не менялись (`cordis.patch.yml` 2026-11-30 10:41:55, `package.json` 09:48:05),
`~/.dsh/profiles/web/skill-masks` в живом профиле отсутствует.

## Результат `apply deploy` на копии

```
profile      web
target       /tmp/deploy-boot/home/profiles/web/cordis.patch.yml (копия)
gate.dumpConfig        ok
gate.dumpConfigSchema  ok
gate.treeRows          217
gate.mounted           yes (строка tool-visibility в --dump-config)
stub files             created 86 (researcher 23, coder 20, analyst 22, tester 21)
applied                yes
sha256Before  bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0
sha256After   8666d8b0aab695487be2c38fd79647bff4e04017bf43a99dc7cecde77a3d1ed8
```

Монтирование слоя в собранном дереве:

```
# == dsh-tool-visibility, patched by /tmp/deploy-boot/home/profiles/web/cordis.patch.yml
- id: tool-visibility
  name: dsh-tool-visibility
```

Оговорка по шагу `install` (см. «Расхождения» D1): `apply deploy` не смог сам поставить
пакет в копию вне `$HOME` из-за `ERR_PNPM_UNEXPECTED_STORE`; пакет поставлен документированной
строкой повтора с флагами pnpm, после чего `apply deploy` отработал с `install пропущен`
и кодом 0.

## Таблица: пресет → инструменты / mcp__ / токены / скиллы / секции промпта

Все сессии созданы **после** деплоя, новые.

| Пресет | Инструментов | `mcp__*` | Токены | Скиллов | Скиллы (каталог) | `## MCP resource servers` | `## mcp:<server>` |
|---|---:|---:|---:|---:|---|---|---|
| researcher | 74 | 0 | 14 626 | 2 | quick-research, universal-analysis | нет | нет |
| tester | 81 | 0 | 16 085 | 4 | frontend-backend-link-check, responsive-visual-qa, systematic-debugging, universal-testing | нет | нет |
| coder | 78 | 0 | 15 845 | 5 | frontend-backend-link-check, frontend-design, plan-mod, stitch-mcp, systematic-debugging | нет | нет |
| analyst | 78 | 0 | 15 485 | 3 | google-ads-audit, marketing-agentic-search-optimizer, universal-analysis | нет | нет |
| chief | 229 | 141 | 41 418 | 7 | dispatching-parallel-agents, plan-mod, quick-research, office, office-docx, office-pptx, office-xlsx | **есть** | нет |

Разбивка `mcp__*` у `chief` по серверам: bitwarden 59, google-ads 31, google-analytics 23,
google-drive 16, google-tag-manager 12.

Сверка с ожиданием: числа инструментов и токенов совпали у всех пяти пресетов; расхождение
только по скиллам `tester` — факт 4, в постановке ожидалось 2 (D3).

## Субагент и неполитические пресеты

**Субагент из `chief`.** `chief` вызвал `subagent(name="researcher", agentPreset="researcher")`,
родилась отдельная сессия `db103619-cafa-41e9-b9cf-1c29d0acdbc5`:

| Сессия | Пресет | Инструментов | `mcp__*` | Токены | Скиллов |
|---|---|---:|---:|---:|---:|
| родитель (`chief`) | chief | 229 | 141 | 41 418 | 7 |
| субагент | researcher | 74 | 0 | 14 626 | 2 |

Субагент получил **свою** маску по своему пресету (74/0/14 626/2), а не родительскую
(229/141/41 418/7); `turn/end` у обоих — `completed`.

**Пресеты вне политики.** В профиле `web` всего пять пресетов
(`researcher`, `coder`, `analyst`, `tester`, `chief`) — `standard`/`ptc`/`minimal` в нём нет,
поэтому «чужой пресет» проверить напрямую нельзя. Замена проверки:

* `chief` политикой не покрыт (`policies` перечисляет ровно четыре id) и получил полный набор — 229/141;
* сессия, созданная **без** `agentPreset` (дефолт профиля → `chief`), тоже получила полный
  набор 229/141 и секцию `## MCP resource servers` — глобальный дефолт не урезан.

## Дословные доказательства

`chief`, системный промпт (начало секции):

```
## MCP resource servers

Use list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names as the server argument: ["bitwarden","google-ads","google-analytics","google-drive","google-tag-manager"].
```

Заголовки секций системного промпта:

* `chief`: `## Web search (free-search)`, `## MCP resource servers` — 2 секции;
* `researcher`: `## Web search (free-search)` — единственная секция, `## MCP resource servers`
  и `## mcp:<server>` отсутствуют.

Единственное упоминание MCP в промпте `researcher` — текст плагина поиска (пре-существующий,
не секция):

```
For GitHub repositories, issues, PRs, or code, prefer the GitHub MCP tools (mcp__github__*) first; the github engine of domain_search is a lightweight fallback.
```

Первый MCP-вызов `chief` (реальный, не мок):

```
CALL mcp__google-ads__ads_account {"customer_id":"by"}
RES  isError=false
     {"customer_id":"4830458017","name":"gdgooglesharmaxrb","currency":"USD",
      "time_zone":"Europe/Minsk","manager":false,"status":"ENABLED", ...}
```

Типовая задача `researcher` — три успешных результата (`isError=false` у всех):

```
read   /tmp/deploy-boot/work/sample.txt → "1: deploy-boot sample\n2: line2"
skill  quick-research → "<skill_content name=\"quick-research\"> ... base directory: /home/sfx/.dsh/skill-pools/researcher/quick-research"
glob   sample.txt
```

## Создание агента не сломано

* `turn/end` во всех пяти сессиях — `reason: completed` (у `researcher` первый ход упал
  на `MISSING_CREDENTIAL` — артефакт изолированного `DSH_HOME`, см. D4; после копирования
  `.credentials.yaml` ход завершился `completed`).
* В логах сессий нет событий ошибок плагина, нет падений `agent/created`; `boot.log` чистый
  (`grep -i "error|fail|cannot|crash"` — пусто).
* Субагент `chief → researcher` создан и завершился `completed`.

## Расхождения

**D1 — `apply deploy` не может сам поставить пакет в копию вне `$HOME` (medium).**
`dsh plugin add` внутри `apply deploy` падает:

```
[WARN] The store at /home/sfx/.local/share/pnpm/store/v11 is not used because packages cannot be hard linked from it into this project. Using the store at /tmp/.pnpm-store/v11 instead.
Error: ERR_PNPM_UNEXPECTED_STORE
  × adding a new package
  ╰─▶ Unexpected store location
```

Первый запуск без записываемого `XDG_RUNTIME_DIR` падал ещё раньше:
`Failed to open the store operation lock at "/run/user/1000/pnpm-store-operation-locks-1000/all-stores.lock": Permission denied`.
`XDG_RUNTIME_DIR=/tmp/deploy-boot/xdg` снял только ошибку lock. `.npmrc`
(`store-dir` + `package-import-method=copy`) и `npm_config_store_dir`/`NPM_CONFIG_STORE_DIR`
pnpm 12 в этом профиле игнорирует (конфиг берётся из `pnpm-workspace.yaml`); работает только
CLI-флаг. Обход в этом прогоне:

```
dsh plugin --profile web add /home/sfx/work/code/dsh-control-b/plugin \
  --store-dir /home/sfx/.local/share/pnpm/store/v11 --package-import-method=copy
```

После него `apply deploy` прошёл с `install пропущен` и кодом 0.

**D2 — `--pnpm-flag` обещан, но парсером не принят; дерево сейчас не парсится (low).**
Справка/подсказки рабочего дерева предлагают `--pnpm-flag=--store-dir=... --pnpm-flag=--package-import-method=copy`,
но `src/cli.ts` такой опции не разбирает, а на момент проверки файл вообще не загружается:

```
SyntaxError [ERR_INVALID_TYPESCRIPT_SYNTAX]: Expected a semicolon
    at ... (file:///home/sfx/work/code/dsh-control-b/src/cli.ts:63)
```

Это чужие незакоммиченные правки (`git status`: `M src/cli.ts`, `M src/commands/deploy.ts`,
`M src/lib/deploy.ts`, mtime 16:30–16:31) — они шли параллельно прогону. Путь через
`--pnpm-flag` не проверен.

**D3 — ожидание по скиллам `tester` не совпало (info).** Факт: 4 скилла
(`systematic-debugging`, `universal-testing`, `frontend-backend-link-check`, `responsive-visual-qa`),
в постановке ожидалось 2. Факт совпадает с закоммиченным `DEPLOY_ALLOW` (`src/lib/deploy.ts`, HEAD b82e870)
и с таблицей `docs/deploy.md`; 21 заглушка = 25 кандидатов − 4 разрешённых. Тест не подгонялся.

**D4 — `MISSING_CREDENTIAL` на первом ходе `researcher` (info, тест-окружение).**
Изолированный `DSH_HOME` не содержал `.credentials.yaml`; скопирован из живого (только чтение),
повторный ход — `completed`. К плагину и маске отношения не имеет, секреты в артефакты не попали.

## Что не проверено

* Живой профиль не деплоился и сервис не рестартовался (по условию) — проверка только на копии.
* Долгий аптайм, нагрузка, повторный рестарт инстанса на уже развёрнутой копии.
* Пресеты вне политики (`standard`/`ptc`/`minimal`) — их в профиле нет; проверены `chief`
  и сессия без `agentPreset`.
* Поведение плагина при политике на несуществующий пресет (`onUnknown`, ошибка в лог) —
  воспроизвести нечем: такого пресета в профиле нет.
* `--pnpm-flag` (D2) — путь не проверен, дерево в момент проверки не парсилось.

## Воспроизведение

```bash
mkdir -p /tmp/deploy-boot/home/profiles /tmp/deploy-boot/work /tmp/deploy-boot/xdg
cp -a ~/.dsh/profiles/web /tmp/deploy-boot/home/profiles/web
cp -p ~/.dsh/.credentials.yaml ~/.dsh/.anonymous-user-id /tmp/deploy-boot/home/   # для живых ходов

cd /home/sfx/work/code/dsh-control-b
env -u DSH_HOME PATH=/home/sfx/.dsh/bin:$PATH XDG_RUNTIME_DIR=/tmp/deploy-boot/xdg \
  DSH_HOME=/tmp/deploy-boot/home dsh plugin --profile web add ./plugin \
  --store-dir /home/sfx/.local/share/pnpm/store/v11 --package-import-method=copy
env -u DSH_HOME PATH=/home/sfx/.dsh/bin:$PATH XDG_RUNTIME_DIR=/tmp/deploy-boot/xdg \
  node src/cli.ts apply deploy --profile web --target-copy /tmp/deploy-boot/home/profiles/web

cd /tmp/deploy-boot/work
DSH_HOME=/tmp/deploy-boot/home /home/sfx/dsh/node_modules/.bin/dsh web --host 127.0.0.1 --port 18086 --no-open
# токен из лога, затем:
# curl -c cookies.txt "http://127.0.0.1:18086/?token=<token>"
# session/create {"request":{"cwd":"/tmp/deploy-boot/work","agentPreset":"researcher"}}
```

Инстанс этого прогона оставлен запущенным на `127.0.0.1:18086` (изолированный `DSH_HOME`),
чтобы результат можно было перепроверить.
