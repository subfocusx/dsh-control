# dsh-control

CLI для управления возможностями агентских пресетов **DeepSeek Harness (DSH)**: какие инструменты и скиллы видит каждый пресет, откуда они берутся, что из этого проверено, а что ещё нет — и безопасная правка профильного `cordis.patch.yml`.

**Статус: v0, пакеты A (диагностика), B (write-layer) и C1 (маски скиллов данными).** `check` собирает дерево профиля движком, разбирает пресеты, сканирует пулы скиллов и печатает стабильный отчёт в `table` и `json`. `plan` / `apply` / `diff` / `rollback` правят профильный патч точечно, с гейтом валидации, бэкапом и побайтовым откатом. Запись по умолчанию разрешена только в **копию** профиля.

## Зачем

DSH собирает конфигурацию слоями:

```
bundle-патчи → profiles/<p>/cordis.patch.yml → $DSH_HOME/cordis.patch.yml → --patch
```

Из-за послойного слияния понять «что на самом деле доступно пресету» по файлам трудно: часть инструментов приходит из глобальной плоскости, часть — из строк пресета, часть — из сторонних бандлов, а `tools.restrict` и маски скиллов меняют видимость. `dsh-control` отвечает на этот вопрос воспроизводимо, а затем — меняет конфигурацию предсказуемо (diff, бэкап, откат).

## Что показывает `check`

1. **Собранное дерево.** Запускает движок (`dsh --profile <p> --dump-config`) на *зеркале* профиля во временном каталоге, поэтому собранное дерево — то же, что увидит движок при загрузке, а живой `$DSH_HOME` не трогается: движок переписывает `<профиль>/cordis.yml` при каждой загрузке профиля, и это происходит внутри зеркала.
2. **Пресеты профиля.** Из дерева берутся строки `@deepseek-ai/dsh-agent-preset`. В отчёт попадают только те, которые объявляет профильный слой (в живом `web` — пять ролей: `researcher`, `coder`, `analyst`, `tester`, `chief`); поставленные бандлом `standard`/`ptc`/`minimal`/`cordis` перечисляются в `meta.notes`, а не выдаются за пресеты профиля.
3. **Скиллы.** `customSkillDirs` и `includeDefaultRoots` из строки `dsh-skill-filesystem`; сканирование каталогов по правилам движка (один уровень: подкаталог с `SKILL.md` либо `*.md` в корне; frontmatter `name`/`description`; `disable-model-invocation` и `user-invocable`) → `assigned`, `hiddenByPolicy`. `office*` не сканируются с диска: это Host-провайдер `@deepseek-ai/dsh-skill-office`, поэтому они попадают в `hostProvided`.
4. **Инструменты.** Перечень строк `@deepseek-ai/dsh-tool-*` в пресете, флаги `tool-fs` (`read`/`write`/`edit`), `tool-web.fetch`, строки `dsh-mcp-client`, наличие `restrict`.
5. **Модель.** `agentOptions` строк `@deepseek-ai/dsh-tool-subagent` (`agentPreset`, `allowedAgentPresets`) для пресета, которого спавнят; если пресет ничего не спавнит и он выбран по умолчанию — модель берётся из строки `agent-default-model` с пометкой `origin`.
6. **Изоляция.** Группы с `isolate`: ключи изоляции и строки внутри.
7. **MCP (факты, не вердикт).** `mcp.policy` — `deny` политики `tool-visibility` этого пресета (`denyAllMcp` = в списке есть `$mcp`); `mcp.servers` — серверы из `mcp-manager.config.servers.<name>` (`enabled` по умолчанию, `enabled: false` — в `disabled`). Подпись для интерфейса здесь не вычисляется: `check` отдаёт факты, решение о статусе принимает панель.
8. **Замер (`measured`).** Последний живой замер пресета из журнала: `{tools, mcp, tokens, skills, sections, generatedAt, source}` или `null`, если записи нет. Числа не считаются и не подставляются: без журнала — `measured: null`, а не нули. Путь журнала и его дата — в `meta.ledger`. Значения `tools.count` при этом остаются `null`: MCP-блок не превращается в число инструментов.

## Пример реального вывода

`node src/cli.ts check --profile web` (прогон на живом профиле, одна из проверок):

```
profile      web
source       composed
generatedAt  2026-11-30T08:28:57.133Z
readOnly     true

ID          ORDER  MODEL                                 SKILLS pool/host/hidden  TOOLS rows  web  mcp  fs r/w/e  tools
----------  -----  ------------------------------------  -----------------------  ----------  ---  ---  --------  --------
researcher  10     opencode-go/deepseek-v4.1-flash/low   2/4/0                    4           yes  0    r/-/-     declared
coder       11     opencode-go/deepseek-v4.1-flash/low   5/4/0                    5           no   0    r/w/e     declared
analyst     12     opencode-go/deepseek-v4.1-flash/low   3/4/0                    6           yes  0    r/-/-     declared
tester      13     opencode-go/deepseek-v4.1-flash/low   4/4/0                    6           yes  0    r/w/e     declared
chief       0      opencode-go/deepseek-v4.1-flash/high  3/4/0                    12          yes  0    r/-/-     declared

researcher (Researcher)
  model    opencode-go/deepseek-v4.1-flash/low  origin=tool-subagent row=tool-researcher
  pool     /home/sfx/.dsh/skill-pools/researcher
  skills   quick-research, universal-analysis
  host     office, office-docx, office-pptx, office-xlsx (host-provided)
  sources  custom=2 host:@deepseek-ai/dsh-skill-office=4
  tools    @deepseek-ai/dsh-tool-skill, @deepseek-ai/dsh-tool-fs, @deepseek-ai/dsh-tool-fs-search, @deepseek-ai/dsh-tool-web
  flags    fs=r/-/- web=yes mcp=— count=unknown
  isolate  compaction [compaction, toolResultPruner] → @deepseek-ai/dsh-compaction-basic, @deepseek-ai/dsh-compaction-tool-result-pruner
  note     includeDefaultRoots=false: ~/.dsh/skills и ~/.agents/skills не сканируются
  note     office-скиллы приходят от Host-провайдера @deepseek-ai/dsh-skill-office (package-assets), с диска не сканируются
  note     фактическое число инструментов из конфигурации не выводится: count=null, требуется runtime

meta
  source=composed: дерево получено из --dump-config движка на зеркале профиля; !!js не вычислялся
  tools.count=null: фактический набор инструментов не выводится из конфигурации, требуется runtime
  enforcement: declared/visible — из конфигурации; verified в этой версии не выставляется
  поставленные бандлом пресеты, которых не касается профильный слой, в отчёт не включены: standard, ptc, minimal, cordis
```

`node src/cli.ts check --profile web --format json` печатает ту же информацию чистой схемой; диагностика (`note:`, `warning:`) идёт в stderr, поэтому stdout парсится как JSON без вырезаний.

## Что помечено `unverified` и почему

| Поле | Значение | Почему |
|---|---|---|
| `tools.count` | всегда `null` | фактический набор инструментов рождается при монтировании плагинов в рантайме; из конфигурации выводимо только перечисление строк |
| `enforcement.tools` | `declared` | показаны объявленные строки, а не результат регистрации в `ctx.tools` |
| `enforcement.skills` | `visible` | видимость вычислена по каталогам и frontmatter-политике, но не подтверждена запуском |
| `origin=agent-default-model` | пометка | модель сессии по умолчанию, а не модель из строки `tool-subagent` |
| `restrict` | `null` / `unknown` | `null` — ни одна строка пресета не объявляет `restrict`; `unknown` — объявляет, но его эффект из конфигурации не вычисляется |
| `source: "profile-only"` | режим | движок не найден или упал: дерево собрано упрощённо (профильный слой + найденные bundle-патчи), и отчёт это прямо пишет |
| `customSkillDirs` c `!!js` | в `notes` | выражение вычисляется только при загрузке; путь не подставляется догадкой |

`verified` в этой версии не выставляется никогда: он требует замера в рантайме (пакет A1 из [docs/v0-plan.md](docs/v0-plan.md)).

## Write-layer: `plan` / `apply` / `diff` / `rollback`

Write-layer меняет **один слой** — `profiles/<p>/cordis.patch.yml` — и только в копии профиля. Живой профиль не трогается без явного `--i-know`; сервисы не перезапускаются, systemd не затрагивается.

### Интент

Интент — JSON-файл со списком операций. Схема проверяется целиком до правки: неизвестная операция, неизвестное поле, пустая строка или неверный тип — понятная ошибка и код 2, файл не изменяется.

```json
{
  "ops": [
    {"op": "setPresetSkillDirs", "preset": "researcher", "dirs": ["/a", "/b"]},
    {"op": "addPresetPluginRow", "preset": "coder",
     "row": {"id": "tool-todo", "name": "@deepseek-ai/dsh-tool-todo", "config": {"allowParallelInProgress": true}},
     "position": 3},
    {"op": "setPresetRowConfigField", "preset": "researcher", "row": "tool-web",
     "path": "searchMaxResults", "value": 10},
    {"op": "removePresetPluginRow", "preset": "researcher", "row": "tool-web"},
    {"op": "setSubagentAgentOption", "row": "tool-researcher",
     "provider": "opencode-go", "model": "deepseek-v4.1-flash", "reasoningEffort": "low"}
  ]
}
```

| Операция | Что делает | Идемпотентность |
|---|---|---|
| `setPresetSkillDirs` | заменяет `customSkillDirs` строки `skill-filesystem`; создаёт строку, если её нет | тот же список → пустой дифф |
| `addPresetPluginRow` | вставляет строку в `config.plugins` (по умолчанию в конец, `position` — индекс) | та же строка с тем же `id` и содержимым → пустой дифф; другая строка с тем же `id` — ошибка, а не перезапись |
| `setPresetRowConfigField` | меняет одно поле `config` строки по dot path | то же значение → пустой дифф |
| `removePresetPluginRow` | удаляет строку по `id` | отсутствует → пустой дифф |
| `setSubagentAgentOption` | меняет `agentOptions.provider/model/reasoningEffort` строки `tool-subagent` | те же значения → пустой дифф |

`!!js` в интенте можно задать как `{"__js": "ctx.some.value"}`: значение станет настоящим `!!js`-скаляром, а не строкой. Существующие `!!js`-выражения не вычисляются и не переписываются.

### Что печатает `plan`

`plan` **ничего не пишет**. Он печатает два диффа:

1. **файл** — обычный unified diff только по строкам целевого `cordis.patch.yml`;
2. **собранное дерево** — до/после: список пресетов и ключевые поля (`order`, `plugins`, `skillDirs`, маршрутизация `tool-subagent`).

```bash
cp -a ~/.dsh/profiles/web /tmp/wl-copy
node src/cli.ts plan --intent /tmp/intent.json --profile web --target-copy /tmp/wl-copy
```

Правка идёт через Document API `yaml`, поэтому комментарии, пустые строки и кавычки вне изменённого узла остаются побайтово теми же; `config` строки не пересобирается из объекта — меняется ровно целевое поле, остальные (включая неизвестные) сохраняются.

### Что гарантирует `apply`

Порядок: интент → операции над документом → дифф → **гейт валидации** → бэкап → атомарная запись.

- **Гейт.** Кандидат кладётся в одноразовое зеркало копии профиля и прогоняется движком: `--dump-config` (композиция всех слоёв) и `--dump-config-schema` (схема профиля). Любая ошибка → код 2, файл не изменён, дифф не применён, stderr движка печатается целиком.
  - Пре-существующие ошибки схемы (в живом профиле это, например, `unrecognized Loader tree carrier` на каждой строке пресета — схема движка не спускается в `config.plugins[]` пресета) не блокируют запись: baseline прогоняется тем же движком, и гейт сравнивает диагностики. Новые ошибки блокируют.
  - Дополнительно write-layer проверяет типы тех полей, которые сам умеет писать (`order` — число, флаги `tool-fs` — boolean, `customSkillDirs` — массив строк и т.д.). Это ловит `order: "не число"`, которое схема движка внутри пресета не видит.
- **Бэкап.** Перед записью файл копируется в `<каталог профиля>/backups/cordis.patch.yml.bak-dshcontrol-<timestamp>`; хранится не больше 20 бэкапов, старые удаляются.
- **Атомарность.** Временный файл рядом с целевым → `fsync` → `rename`. Падение до `rename` не меняет целевой файл и не оставляет temp-файла.
- **Отчёт.** `--format json` печатает `{applied, ops[], gate:{dumpConfig, dumpConfigSchema, treeRows}, backup, sha256Before, sha256After}` плюс `fileDiff`/`treeDiff`; в `table` те же факты строками.

Идемпотентный повтор: `applied: false`, `backup: null`, sha256 не меняется. Гейт при этом всё равно прогоняется — текущий файл обязан быть валидным.

### Почему по умолчанию только копия

Правка профильного патча через HMR применяется к живым сессиям: инцидент из [docs/v0-plan.md](docs/v0-plan.md) — после правки пресета из сессии исчез `bash`. Поэтому `apply` и `rollback` требуют явный `--target-copy <каталог>`; если этот каталог (в том числе через симлинк) совпадает с живым `~/.dsh/profiles/<p>`, команда отказывает с кодом 2. Осознанная запись в живой профиль — только с `--i-know`.

### `diff` и `rollback`

```bash
node src/cli.ts diff --last --profile web --target-copy /tmp/wl-copy
node src/cli.ts rollback --last --profile web --target-copy /tmp/wl-copy
node src/cli.ts rollback --to /tmp/wl-copy/backups/cordis.patch.yml.bak-dshcontrol-... --target-copy /tmp/wl-copy
```

`diff` сравнивает текущий файл с самым новым бэкапом. `rollback` восстанавливает бэкап побайтово (temp + `rename`) и проверяет, что sha256 результата совпадает с sha256 бэкапа; при расхождении — код 1. `--last` и `--to` взаимоисключающие.

## Маски скиллов: `mask skills`

Маска скилла — это **данные, без плагина**. Подтверждено исполнением (docs/v0-plan.md, R2): заглушка `SKILL.md` с `disable-model-invocation: true` и `user-invocable: false`, положенная каталогом **первым** в `customSkillDirs`, скрывает одноимённый скилл сразу везде — из каталога модели, из `skills/list` (бейджи и `/`-меню) и из инструмента `skill`; сама заглушка в каталог не попадает. Внутри одного провайдера порядок каталогов решает (`first-wins`), поэтому каталог заглушек обязан быть первым.

Команда сама считает `deny` из одного списка имён:

```
каталог-кандидат = пулы пресета (customSkillDirs) ∪ ~/.dsh/skills
                   ∪ ~/.agents/skills ∪ host-провайдер office*
deny             = каталог-кандидат \ allow
```

Состав `office*` берётся из `assets/` установленного пакета `@deepseek-ai/dsh-skill-office` — по `$DSH_HOME`, `$HOME`, дереву движка и `$DSH_INSTALL_DIR` (пробой `<root>/node_modules/...` и обычным резолвом модуля). Пакет ничего не импортирует, поэтому состав читается даже при неудовлетворённых peer-зависимостях; имена — каталоги `assets/*/SKILL.md` (имя из frontmatter, если он валиден). Такой источник отчёт печатает как `package`, а если набор отличается от известного `office, office-docx, office-pptx, office-xlsx` — использует пакетный и пишет предупреждение в `notes`. Если пакет не найден или у него нет `assets/`, берётся известный список, источник помечается `assumed`, а `notes` называют причину.

```bash
cp -a ~/.dsh/profiles/web /tmp/mask-copy
# план: что будет создано и как изменится customSkillDirs (ничего не пишется)
node src/cli.ts mask skills --preset researcher \
  --allow quick-research,universal-analysis \
  --profile web --target-copy /tmp/mask-copy
# запись: заглушки + правка customSkillDirs через write-layer, гейт и бэкап
node src/cli.ts mask skills --preset researcher \
  --allow quick-research,universal-analysis \
  --profile web --target-copy /tmp/mask-copy --apply
```

Опции: `--preset <id>` (обязателен), `--allow a,b,c` **или** `--allow-none` (скрыть всё целиком — только явным флагом), `--apply` (без него — план), `--dry-run` (план явно), `--format json`.

Что происходит при `--apply`:

1. **Заглушки.** Для каждого имени из `deny` создаётся `<копия профиля>/skill-masks/<preset>/<name>/SKILL.md`:

   ```yaml
   ---
   name: office
   description: "Masked by dsh-control: not assigned to this preset."
   disable-model-invocation: true
   user-invocable: false
   ---
   ```

2. **Порядок.** Через существующую операцию `setPresetSkillDirs` каталог `skill-masks/<preset>` ставится **первым** в `customSkillDirs` пресета; остальные каталоги пула сохраняются как есть. Если у пресета нет строки `skill-filesystem`, операция её создаёт; уже существующий каталог заглушек этого пресета не дублируется.
3. **Гейт.** Кандидат проверяется теми же двумя дампами движка, что и `apply` (новые ошибки схемы блокируют); проверка идёт **до** создания файлов, поэтому сломанный патч не оставляет ни заглушек, ни правок.
4. **Бэкап и атомарность.** Патч пишется через `commitPatch`: бэкап в `<профиль>/backups/`, temp + `rename`.
5. **Идемпотентность.** Повторный запуск с тем же `--allow` даёт `applied: false`, ноль изменённых файлов и никакого нового бэкапа: содержимое заглушек сравнивается побайтово, неизменившиеся файлы не перезаписываются.
6. **Устаревшие заглушки.** Имя, которое больше не в `deny`, теряет свой каталог — удаление ограничено `<профиль>/skill-masks/<preset>/`, за его пределы команда не выходит.

Запрет вместо тихого no-op: имя в `--allow`, которого нет в каталоге-кандидате, — ошибка с кодом 2 и списком неизвестных имён. Пустой `--allow` без `--allow-none` тоже ошибка.

**Заглушки живут в профиле, а не в пулах.** Это осознанно: пулы общие на несколько профилей и пересобираются, а профиль — тот слой, который принадлежит роли. При обновлении мастер-каталога скиллов маску нужно перегенерировать (повторный `mask skills ... --apply`): новые имена попадут в `deny` автоматически, ушедшие — удалятся. Это дешевле, чем держать 17 копий скиллов и `sync-skill-pools.sh`: копия не расходится с оригиналом, дифф пустой, а сама маска — это 6 строк на имя.

Маска меняет **видимость**, а не безопасность: она не мешает обойти ограничение через `bash` и не снимает `tool-office` (инструменты офиса монтируются отдельной строкой).

## Точечные ручки: `mcp set` и `skills …`

Три сценария, которые раньше требовали JSON-интента, стали командами. Схема у всех
одна: по умолчанию печатается план, запись — только с `--apply`, перед записью гейт
`--dump-config`/`--dump-config-schema`, после — бэкап и `sha256` до/после, повтор в том
же состоянии даёт «без изменений». Полная таблица «сценарий → команда → что меняется →
как откатить» и оговорки про гранулярность движка — в [docs/controls.md](docs/controls.md).

```bash
# закрыть MCP у пресета (политика tool-visibility: policies.<id>.deny += $mcp)
node src/cli.ts mcp set --preset chief --state hidden --target-copy /tmp/verify
node src/cli.ts mcp set --preset chief --state hidden --target-copy /tmp/verify --apply

# открыть MCP: ключ policies.<id> удаляется целиком, а не обнуляется
node src/cli.ts mcp set --preset researcher --state available --target-copy /tmp/verify --apply

# каталоги скиллов пресета
node src/cli.ts skills catalog --preset coder --add ~/my-skills --target-copy /tmp/verify --apply
node src/cli.ts skills catalog --preset coder --remove ~/old-skills --target-copy /tmp/verify --apply

# один скилл: выдать (копия или симлинк) и отобрать (маска, источники не двигаются)
node src/cli.ts skills grant  --preset coder --skill my-skill --from ~/my-skills --target-copy /tmp/verify --apply
node src/cli.ts skills revoke --preset coder --skill my-skill --target-copy /tmp/verify --apply

# откат файлов вместе с патчем: манифест, который пишет каждое применение
node src/cli.ts skills undo --profile web --target-copy /tmp/verify
```

`rollback` возвращает только патч; `skills undo` проигрывает манифест из
`<профиль>/.dsh-control/undo/` — удаляет созданные файлы и каталоги, возвращает снятые
заглушки, восстанавливает патч из бэкапа и печатает `sha256` до/после. Каждое
проигранное применение переименовывается в `*.done.json`, поэтому повторный
`skills undo --last` откатывает следующий шаг истории.

**Гранулярность движка директорная.** «Отобрать один скилл» — это маска: заглушка
`SKILL.md` с `disable-model-invocation: true` в каталоге, который объявлен первым в
`customSkillDirs`. Копия скилла в пуле остаётся на месте, источники не двигаются.

**Копия профиля пишется только внутри себя.** Если `customSkillDirs` указывает на живой
профиль или живой `$DSH_HOME/skill-pools`, команда на копии заменяет такой entry путём
внутри копии и пишет об этом `note`: правка не должна задевать живую установку.

## Полный деплой маски: `plan deploy` / `apply deploy`

`mask skills` — один пресет и только скиллы. Полный деплой ставит всё сразу:

* плагин `dsh-tool-visibility` в профиль (`dsh plugin add ./plugin`);
* **одну хост-строку** `id: tool-visibility` верхнего уровня патча с политиками
  `researcher` / `coder` / `analyst` / `tester` → `deny: ["$mcp"]` (`chief` — без
  политики, `stripMcpPromptSection` остаётся в авто-режиме);
* маски скиллов тем же четырём пресетам: заглушки в
  `<профиль>/skill-masks/<preset>/` и каталог **первым** в `customSkillDirs`;
  allow-список равен текущему содержимому пула, поэтому ничего своего роль не
  теряет.

```bash
# план: живой профиль по умолчанию, только чтение, --target-copy не нужен
node src/cli.ts plan deploy --profile web
node src/cli.ts plan deploy --profile web --format json

# применение: только копия профиля; живой — с --i-know.
# Копия вне $HOME требует pnpm-флагов, иначе pnpm возьмёт /tmp/.pnpm-store
# и упадёт с ERR_PNPM_UNEXPECTED_STORE (см. «Установка пакета и pnpm»).
mkdir -p /tmp/deploy-home/profiles && cp -a ~/.dsh/profiles/web /tmp/deploy-home/profiles/web
node src/cli.ts apply deploy --profile web --target-copy /tmp/deploy-home/profiles/web \
  --pnpm-flag=--store-dir=/home/sfx/.local/share/pnpm/store \
  --pnpm-flag=--package-import-method=copy
```

Что печатает план:

| Раздел | Что внутри |
|---|---|
| `steps` | что выполнит `apply`: установка пакета (помечено «меняет `package.json` и `node_modules`»), хост-строка, по шагу маски на каждый из четырёх пресетов, «чего не делаем» |
| `file diff` | unified diff `cordis.patch.yml`: только изменённые строки (4× `customSkillDirs` + хост-строка) |
| `stub files` | сводка «будет создано N файлов в `<профиль>/skill-masks/<preset>/`» — план файлов не создаёт |
| `tree diff` | собранное дерево до/после по пяти пресетам: строки инструментов, `dsh-mcp-client`, `customSkillDirs`, политика; у `chief` — «без изменений» |
| `expected effect` | инструменты и токены до/после |
| `risks`, `rollback` | риски и точные команды отката |

### Установка пакета и pnpm

`dsh plugin --profile <p> add <repo>/plugin` — это pnpm внутри профиля. pnpm v12
в этом режиме **не читает `.npmrc` и `npm_config_*`** (конфиг берётся из
`pnpm-workspace.yaml`), поэтому store нельзя задать окружением. Для копии
профиля вне `$HOME` pnpm выбирает store рядом с копией (`/tmp/.pnpm-store/v11`)
и падает с `ERR_PNPM_UNEXPECTED_STORE`, код 1. Править `pnpm-workspace.yaml`
живого профиля ради этого нельзя, поэтому `apply deploy` принимает
repeatable-флаг `--pnpm-flag`, который уходит в `dsh plugin` **после** пути
пакета:

```
dsh plugin --profile <p> add <pkg> --store-dir <path> --package-import-method=copy
```

Копия вне `$HOME` (другой диск — импорт копированием):

```bash
node src/cli.ts apply deploy --profile web --target-copy /tmp/deploy-home/profiles/web \
  --pnpm-flag=--store-dir=/home/sfx/.local/share/pnpm/store \
  --pnpm-flag=--package-import-method=copy
```

Если в выводе pnpm есть `operation-lock` или `/run/user` — тот же набор флагов
плюс доступный runtime-каталог:

```bash
XDG_RUNTIME_DIR=$HOME/.cache/xdg-runtime \
node src/cli.ts apply deploy --profile web --target-copy /tmp/deploy-home/profiles/web \
  --pnpm-flag=--store-dir=/home/sfx/.local/share/pnpm/store \
  --pnpm-flag=--package-import-method=copy
```

Без флагов pnpm берёт store по умолчанию (`~/.local/share/pnpm/store` для
профиля в `$HOME`); для копии вне `$HOME` это и есть падение. `plan deploy`
печатает строку `pnpm flags` и в шаге `install-package` — какие флаги уйдут в
установку (или что их нет). При падении установки `apply deploy` печатает код
возврата, код ошибки pnpm (`ERR_PNPM_…`), хвост stderr, команду для ручного
повтора и готовый рецепт с `--pnpm-flag`; при симптоме `operation-lock`/`/run/user` — ещё и подсказку про
`XDG_RUNTIME_DIR`. В сообщении сказано прямо: пакет **не установлен**, патч,
заглушки и бэкап **не изменены**.

Ожидаемый эффект (маска `$mcp`), **ожидаемые числа из приёмки на стенде
2026-11-30**, не замер этого прогона:

| Пресет | Инструментов | Токены |
|---|---:|---:|
| researcher | 218 → **74** | 38 452 → **14 626** |
| coder | 222 → **78** | 39 671 → **15 845** |
| analyst | 222 → **78** | 39 311 → **15 485** |
| tester | 225 → **81** | 39 910 → **16 085** |
| chief | 229 → **229** | 41 418 → **41 418** |

Маска скиллов меняет каталог скиллов и системный промпт, а не схемы
инструментов, поэтому в эти числа она не входит.

Гарантии:

* `plan deploy` ничего не пишет: ни патча, ни `package.json`, ни заглушек, ни
  `skill-masks`; sha256 патча до и после совпадает (это видно в последней строке
  `readOnly`), зеркала для сборки дерева удаляются;
* `apply deploy` пишет только после зелёного гейта, с бэкапом в
  `<профиль>/backups/`; повторный запуск идемпотентен (ни файла, ни бэкапа);
* при любой ошибке откатывается сделанное в этой команде; установленный пакет
  автоматически не удаляется, а печатается точная команда
  `dsh plugin --profile <p> remove dsh-tool-visibility`.

**Рестарт завершает сессии.** Политика и маска действуют на новых агентов;
живые сессии сохраняют прежний набор до перезапуска. Рестарт `dsh.service`
обрывает текущий ход (база сессий и история остаются), поэтому его делает
оператор после проверки `--dump-config`.

Подробно: [docs/deploy.md](docs/deploy.md) — целевое состояние, как читать план,
что именно меняется, процедура отката и риски.

## Требования

- Node.js **>= 22.6** (TypeScript-файлы запускаются напрямую, сборка не нужна). Проверено на Node 24.22.
- Одна runtime-зависимость: **`yaml@^2`** — разбор диалекта Cordis (`!!js` и прочие кастомные теги не ломают разбор, узел сохраняется сырым значением; ошибка разбора несёт номер строки).

## Запуск

```bash
node src/cli.ts --help
node src/cli.ts --version

# read-only диагностика профиля
node src/cli.ts check --profile web
node src/cli.ts check --profile web --format json

# write-layer: только копия профиля
cp -a ~/.dsh/profiles/web /tmp/wl-copy
node src/cli.ts plan   --intent /tmp/intent.json --profile web --target-copy /tmp/wl-copy
node src/cli.ts apply  --intent /tmp/intent.json --profile web --target-copy /tmp/wl-copy
node src/cli.ts diff   --last --profile web --target-copy /tmp/wl-copy
node src/cli.ts rollback --last --profile web --target-copy /tmp/wl-copy

# маски скиллов: план, затем запись в копию профиля
node src/cli.ts mask skills --preset researcher --allow quick-research,universal-analysis \
  --profile web --target-copy /tmp/mask-copy --apply

# полный деплой маски: read-only план по живому профилю, затем запись в копию
node src/cli.ts plan  deploy --profile web
node src/cli.ts apply deploy --profile web --target-copy /tmp/deploy-home/profiles/web \
  --pnpm-flag=--store-dir=$HOME/.local/share/pnpm/store \
  --pnpm-flag=--package-import-method=copy

# тесты (включая интеграционный прогон по живому профилю, если движок установлен)
node --test
# версия + check + тесты одной командой
npm run selfcheck
```

Опции:

| Опция | Значение |
|---|---|
| `--profile <name>` | имя профиля DSH, по умолчанию `web` |
| `--target-copy <dir>` | каталог копии профиля — единственная цель записи (`plan deploy` читает живой профиль и без него) |
| `--pnpm-flag <flag>` | `plan/apply deploy`: repeatable, каждый флаг добавляется после пути пакета в `dsh plugin add` (например `--pnpm-flag=--store-dir=/path/store --pnpm-flag=--package-import-method=copy`) |
| `--intent <file>` | JSON-интент для `plan` и `apply` |
| `--i-know` | разрешить запись в живой профиль (по умолчанию отказ) |
| `--last` | `rollback`: последний бэкап; `diff`: последний бэкап |
| `--to <file>` | `rollback`: конкретный файл бэкапа |
| `--preset <id>` | `check`: отчёт только по этому пресету (неизвестный id — код 2); `mask skills`: пресет, для которого строится маска |
| `--ledger <path>` | `check`: журнал замеров; по умолчанию `<repo>/evidence/measured-latest.json`, если файл есть. Отсутствие файла — не ошибка (`measured: null`), битый файл — предупреждение и `measured: null` |
| `--allow <a,b,c>` | `mask skills`: разрешённые имена скиллов, остальные скрываются |
| `--allow-none` | `mask skills`: скрыть всё (пустой allow) — требуется явно |
| `--apply` | `mask skills`: записать заглушки и правку `customSkillDirs` |
| `--dry-run` | только план (режим по умолчанию у всех команд записи) |
| `--state <s>` | `mcp set`: `hidden` (добавить `$mcp` в политику) или `available` (удалить ключ политики) |
| `--add <dir>` | `skills catalog`: каталог скиллов добавить (можно повторять) |
| `--remove <dir>` | `skills catalog`: каталог скиллов убрать (можно повторять) |
| `--skill <name>` | `skills grant`/`revoke`: имя одного скилла |
| `--from <dir>` | `skills grant`: где искать скилл (каталог скиллов или сам скилл) |
| `--mode <m>` | `skills grant`: `copy` (по умолчанию) или `link` (симлинк) |
| `--manifest <file>` | `skills undo`: конкретный манифест (по умолчанию последний) |
| `--format table\|json` | формат отчёта, по умолчанию `table` |
| `-h`, `--help` | справка |
| `-v`, `--version` | версия |

Переменные окружения:

| Переменная | Значение |
|---|---|
| `DSH_HOME` | корень DSH, по умолчанию `~/.dsh` |
| `DSH_AGENTS_HOME` | корень агентских скиллов, по умолчанию `~/.agents` |
| `DSH_CONTROL_ENGINE` | путь к `lib/bin.js` движка, если он не резолвится автоматически |

Движок ищется в порядке: `$DSH_CONTROL_ENGINE` → резолв `@deepseek-ai/dsh` из каталога профиля, `$DSH_HOME`, `$HOME`, текущего каталога и репозитория → `$HOME/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`. Если движок не найден, `check` не падает: отчёт выходит с `source: "profile-only"`.

Коды возврата:

| Код | Значение |
|---|---|
| `0` | успех |
| `1` | ошибка выполнения (I/O, профиль не найден, откат не совпал побайтово) |
| `2` | ошибка использования, интента, цели или гейта: ничего не записано |

## Схема отчёта

```json
{
  "profile": "web",
  "generatedAt": "2026-11-30T08:28:14.579Z",
  "source": "composed",
  "presets": [
    {
      "id": "researcher",
      "name": "Researcher",
      "order": 10,
      "model": {
        "provider": "opencode-go",
        "model": "deepseek-v4.1-flash",
        "reasoningEffort": "low",
        "origin": "tool-subagent",
        "declaredBy": "tool-researcher",
        "agentPreset": "researcher",
        "allowedAgentPresets": null,
        "spawns": []
      },
      "skills": {
        "assigned": ["quick-research", "universal-analysis"],
        "pool": ["/home/sfx/.dsh/skill-pools/researcher"],
        "hostProvided": ["office", "office-docx", "office-pptx", "office-xlsx"],
        "hiddenByPolicy": [],
        "sourceCounts": { "custom": 2, "host:@deepseek-ai/dsh-skill-office": 4 }
      },
      "tools": {
        "rows": ["@deepseek-ai/dsh-tool-skill", "@deepseek-ai/dsh-tool-fs"],
        "fsFlags": { "read": true, "write": false, "edit": false },
        "web": true,
        "mcpClients": [],
        "restrict": null,
        "count": null
      },
      "mcp": {
        "policy": { "denyAllMcp": true, "raw": ["$mcp"] },
        "servers": {
          "enabled": ["bitwarden", "google-ads", "google-analytics", "google-drive", "google-tag-manager"],
          "disabled": ["cloudflare"]
        }
      },
      "measured": {
        "tools": 74,
        "mcp": 0,
        "tokens": 14626,
        "skills": 2,
        "sections": { "mcpResourceServers": false },
        "generatedAt": "2026-11-30T14:41:34.806Z",
        "source": { "kind": "session-header", "method": "первый request/header в session.v4.jsonl.zstd", "host": "live dsh.service" }
      },
      "isolation": [],
      "enforcement": { "tools": "declared", "skills": "visible" },
      "notes": []
    }
  ],
  "meta": {
    "readOnly": true,
    "ledger": {
      "path": "/home/sfx/work/code/dsh-control-b/evidence/measured-latest.json",
      "generatedAt": "2026-11-30T14:41:34.806Z"
    },
    "notes": ["source=composed: дерево получено из --dump-config движка на зеркале профиля; !!js не вычислялся"]
  }
}
```

## Панель `Capabilities` (пакет `panel/`)

Первый срез панели живёт в `panel/` — отдельный пакет `dsh-control-panel`, который
ставится в профиль отдельным шагом. Он ничего не пишет: единственный путь данных —
`node src/cli.ts check --format json` через мост панели, поэтому единственным
писателем конфигурации остаётся CLI.

Раздел регистрируется из клиентского бандла: `settings.section`, `id: capabilities`,
`order: 30` (сразу после `Agent presets` с `order: 20`), подпись `Capabilities` /
`Возможности`. Показывается обзор: `Пресет | Инструменты | Скиллы | MCP`, где
измеренное число всегда подписано `Измерено` и датой (или `Нет замера`), а
объявленное из конфига стоит рядом с пометкой `Конфигурация`. Модель пресета в
обзор не выводится: в движке модель не поле пресета, она живёт в `agentOptions`
строк `tool-subagent`. Кнопки «План изменений» в первом срезе нет.

## Read-only гарантия

- Живой `$DSH_HOME` не изменяется: движок работает на зеркале во временном каталоге (`node_modules` профиля подключается симлинком, `cordis.patch.yml` копируется), зеркало удаляется после прогона.
- `!!js` не вычисляется: выражения сохраняются как сырые значения и упоминаются в отчёте.
- Ничего не пишется и не перезапускается: `dsh.service` не трогается, сессия не затрагивается.
- `check` считает sha256 профильного `cordis.patch.yml` до и после прогона и печатает его в stderr; при расхождении возвращает код 1.
- `plan deploy` работает с живым профилем без `--target-copy` и так же сверяет sha256 патча до/после (строка `readOnly`), не создавая ни заглушек, ни зеркал.
- Тест `composition never modifies the live DSH home` сверяет хеши всего дерева `$DSH_HOME` до и после; тесты `plan deploy` дополнительно сверяют `cordis.patch.yml`, `package.json` и всё дерево профиля.

## План и границы

Архитектура, разбивка на пакеты A–D и критерии приёмки v0 — в [docs/v0-plan.md](docs/v0-plan.md). Кратко: команды `check` → `plan` → `apply` → `diff` → `rollback`, плюс точечные ручки `mcp set`, `skills catalog|grant|revoke|undo`, `mask skills` и полный деплой `plan deploy` / `apply deploy`; целевой слой записи — только профильный `cordis.patch.yml` (плюс пакет плагина и заглушки, которые деплой ставит отдельными шагами); живой профиль и home-слой вне v0; рестарт сервиса — только вручную оператором.

## Лицензия

MIT, см. [LICENSE](LICENSE).
