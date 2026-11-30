# dsh-control

CLI для управления возможностями агентских пресетов **DeepSeek Harness (DSH)**: какие инструменты и скиллы видит каждый пресет, откуда они берутся, что из этого проверено, а что ещё нет — и, начиная со следующей версии, безопасная правка профильного `cordis.patch.yml`.

**Статус: v0, пакет A (диагностика), первая половина.** `check` собирает дерево профиля движком, разбирает пресеты, сканирует пулы скиллов и печатает стабильный отчёт в `table` и `json`. Записи на диск по-прежнему нет.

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

# тесты (включая интеграционный прогон по живому профилю, если движок установлен)
node --test
# версия + check + тесты одной командой
npm run selfcheck
```

Опции:

| Опция | Значение |
|---|---|
| `--profile <name>` | имя профиля DSH, по умолчанию `web` |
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
| `1` | ошибка выполнения (профиль не найден, патч изменился во время прогона) |
| `2` | ошибка использования (неизвестная команда, опция или формат) |
| `3` | команда ещё не реализована (`plan`, `apply`, `diff`, `rollback`) |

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
      "isolation": [],
      "enforcement": { "tools": "declared", "skills": "visible" },
      "notes": []
    }
  ],
  "meta": {
    "readOnly": true,
    "notes": ["source=composed: дерево получено из --dump-config движка на зеркале профиля; !!js не вычислялся"]
  }
}
```

## Read-only гарантия

- Живой `$DSH_HOME` не изменяется: движок работает на зеркале во временном каталоге (`node_modules` профиля подключается симлинком, `cordis.patch.yml` копируется), зеркало удаляется после прогона.
- `!!js` не вычисляется: выражения сохраняются как сырые значения и упоминаются в отчёте.
- Ничего не пишется и не перезапускается: `dsh.service` не трогается, сессия не затрагивается.
- `check` считает sha256 профильного `cordis.patch.yml` до и после прогона и печатает его в stderr; при расхождении возвращает код 1. Тест `composition never modifies the live DSH home` сверяет хеши всего дерева `$DSH_HOME` до и после.

## План и границы

Архитектура, разбивка на пакеты A–D и критерии приёмки v0 — в [docs/v0-plan.md](docs/v0-plan.md). Кратко: команды `check` → `plan` → `apply` → `diff` → `rollback`; целевой слой записи — только профильный `cordis.patch.yml`; живой профиль и home-слой вне v0.

## Лицензия

MIT, см. [LICENSE](LICENSE).
