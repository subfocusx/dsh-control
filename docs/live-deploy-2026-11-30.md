# Живой деплой маски и пострестартовая проверка (2026-11-30)

Что проверялось: после применения маски инструментов и скиллов (`apply deploy`, см.
[deploy.md](deploy.md)) на **живом** профиле `web` и рестарта `dsh.service` — поднимается
ли сервис, и выдают ли новые сессии пяти пресетов те же наборы инструментов, токенов и
скиллов, что были получены на стенде ([deploy-boot.md](deploy-boot.md)).

| Что | Значение |
|---|---|
| Дата | 2026-11-30 |
| Применение патча | 17:11:55 MSK (`~/.dsh/profiles/web/cordis.patch.yml`, mtime 17:11:55) |
| Бэкап перед применением | `~/.dsh/profiles/web/backups/cordis.patch.yml.bak-dshcontrol-20261130T140201230Z` (17:02:01 MSK, 29 771 байт) |
| Рестарт | 17:34:18 → active 17:34:23, порт ответил `401` через 31 с (17:34:54) |
| Пострестартовая проверка | 17:41:05 → 17:41:34 (по UTC `14:41:05.917Z` → `14:41:34.806Z`) |
| Инстанс | `http://127.0.0.1:3080` (публичный `https://maus.tail3af525.ts.net:8443/`) |
| Машиночитаемые данные | `evidence/live-deploy-2026-11-30.json` |
| Токены | `ceil(len(JSON.stringify(tools))/4) + 4`, `len` = UTF-16 code units; источник — первый `request/header` в `session.v4.jsonl.zstd` (через `zstdcat`) |

В отчёте нет launch-token, cookie и содержимого `~/.dsh/.credentials.yaml`: токены из
логов вырезаны, в таблицах только числа.

## Что было применено

Патч `~/.dsh/profiles/web/cordis.patch.yml`:

1. Строка верхнего уровня `id: tool-visibility` / `name: dsh-tool-visibility` с политикой
   `deny: ["$mcp"]` для `researcher`, `coder`, `analyst`, `tester`. `chief` — без политики.
2. Маска скиллов: каталог `~/.dsh/profiles/web/skill-masks/<preset>/` добавлен **первым**
   в `customSkillDirs` у тех же четырёх пресетов (строка 611+ патча).
3. Заглушки: **86 файлов** `SKILL.md` — researcher 23, coder 20, analyst 22, tester 21.
   У `chief` маски нет (0 файлов). Каждая заглушка:

   ```yaml
   ---
   name: <skill>
   description: "Masked by dsh-control: not assigned to this preset."
   disable-model-invocation: true
   user-invocable: false
   ---
   ```

4. Пакет плагина: `package.json` профиля — `dependencies["dsh-tool-visibility"] =
   "link:/home/sfx/work/code/dsh-control-b/plugin"` и строка в `dsh.profile.bundles`;
   в `node_modules` профиля лежит каталог `dsh-tool-visibility`.

### sha256 патча

| Когда | sha256 `cordis.patch.yml` | Источник значения |
|---|---|---|
| До применения (17:02:01, бэкап) | `bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0` | `sha256sum` по бэкапу — **проверяемо на диске** |
| Сразу после `apply deploy` (17:02 → 17:11:55) | `db37600de1726c21976d62803d707b4cd6cccb46196c33c47e69e9cf612798c2` | вывод шага `apply deploy`; **на диске не сохранился** |
| На рестарте 17:34:18 и сейчас | `86c2be83ad5e9a49f0af844b8a013f44c33886f636e465ffe0f114e3983eca46` | `sha256sum` по живому файлу — **проверяемо на диске** |

sha `db37600d…` снят из вывода шага apply; на диске он не сохранился, потому что через
~9 минут (в 17:11:55) патч переписал плагин `openrouter-free` (поле
`state.openrouter-free.lastSyncAt`: `2026-11-30T07:41:55.154Z` → `2026-11-30T14:11:55.195Z`).
Проверяемые на диске значения — `bf869a6f…` (бэкап и исходное состояние) и `86c2be83…`
(текущее, включает наш применённый слой плюс `lastSyncAt`). То есть сверять применение надо
**по диффу и по смонтированному слою** (`--dump-config`: `gate.mounted yes`, строка
`id: tool-visibility` в собранном дереве), а не по хешу — хеш дрейфует.

### Дифф бэкап ↔ текущий патч (доказательство применения)

Полный `diff -u backups/cordis.patch.yml.bak-dshcontrol-20261130T140201230Z cordis.patch.yml`:
21 добавленная строка, 1 изменённая, удалений нет. Только ожидаемые изменения — одна строка
`lastSyncAt` от плагина, четыре строки `customSkillDirs` с `skill-masks/<preset>` первыми и
блок `tool-visibility` с четырьмя политиками `deny: $mcp`:

```diff
--- backups/cordis.patch.yml.bak-dshcontrol-20261130T140201230Z	2026-11-30 17:02:01.263016685 +0300
+++ cordis.patch.yml	2026-11-30 17:11:55.582513995 +0300
@@ -134,7 +134,7 @@
           intervalHours: 6
       state:
         openrouter-free:
-          lastSyncAt: 2026-11-30T07:41:55.154Z
+          lastSyncAt: 2026-11-30T14:11:55.195Z
           error: provider "openrouter-free" is not configured
 
 # Роли команды. Глобальный ~/.dsh/AGENTS.md делает шефом корневого агента и
@@ -166,6 +166,7 @@
             config:
               includeDefaultRoots: false
               customSkillDirs:
+                - /home/sfx/.dsh/profiles/web/skill-masks/researcher
                 - /home/sfx/.dsh/skill-pools/researcher
           - id: tool-skill
             name: '@deepseek-ai/dsh-tool-skill'
@@ -240,6 +241,7 @@
             config:
               includeDefaultRoots: false
               customSkillDirs:
+                - /home/sfx/.dsh/profiles/web/skill-masks/coder
                 - /home/sfx/.dsh/skill-pools/coder
           - id: tool-skill
             name: '@deepseek-ai/dsh-tool-skill'
@@ -318,6 +320,7 @@
             config:
               includeDefaultRoots: false
               customSkillDirs:
+                - /home/sfx/.dsh/profiles/web/skill-masks/analyst
                 - /home/sfx/.dsh/skill-pools/analyst
           - id: tool-skill
             name: '@deepseek-ai/dsh-tool-skill'
@@ -409,6 +412,7 @@
             config:
               includeDefaultRoots: false
               customSkillDirs:
+                - /home/sfx/.dsh/profiles/web/skill-masks/tester
                 - /home/sfx/.dsh/skill-pools/tester
           - id: tool-skill
             name: '@deepseek-ai/dsh-tool-skill'
@@ -607,3 +611,19 @@
   config:
     default: chief
     selectedDefault: chief
+- id: tool-visibility
+  name: dsh-tool-visibility
+  config:
+    policies:
+      researcher:
+        deny:
+          - $mcp
+      coder:
+        deny:
+          - $mcp
+      analyst:
+        deny:
+          - $mcp
+      tester:
+        deny:
+          - $mcp
```

Строк про пресеты, `default` и `selectedDefault` дифф не содержит — это важно для
раздела «что не наше» ниже.

## Рестарт

| Событие | Время | Детали |
|---|---|---|
| Старт обёртки рестарта | 17:34:18 | до рестарта: `MainPID=1350423`, `ActiveEnterTimestamp` 2026-11-30 01:11:44, offset boot-лога 5264 байта |
| `systemctl --user restart dsh.service` | 17:34:18 → 17:34:23 | exit=0; старый процесс `Consumed 2h 14min CPU time, 1.3G memory peak, 143.2M memory swap peak` |
| Сервис активен | 17:34:23 | `ActiveState=active`, `MainPID=1536110`, `NRestarts=0` |
| Порт ответил | 17:34:54 | HTTP `401` — поднялся за **31 с** после рестарта |
| Автооткат | не потребовался | порт поднялся в пределах 90 с, ветка автооткатa обёртки не сработала |
| Watchdog | 17:37:47 | «сервис уже перезапущен (Mon 2026-11-30 17:34:23 MSK, MainPID=1536110) — ничего не делаю» |

Журнал systemd:

```
2026-11-30T17:34:18+03:00 sfx systemd[846587]: Stopping dsh.service - DeepSeek Harness Web (dsh web)...
2026-11-30T17:34:23+03:00 sfx systemd[846587]: Stopped dsh.service - DeepSeek Harness Web (dsh web).
2026-11-30T17:34:23+03:00 sfx systemd[846587]: Started dsh.service - DeepSeek Harness Web (dsh web).
```

Бэкап после рестарта не восстанавливался; на момент отчёта сервис живёт на патче
(`ActiveEnterTimestamp` 17:34:23, `NRestarts=0`).

## Замеры на живом сервисе

Все сессии созданы **после** рестарта, новые, по одному короткому ходу на пресет.

| Пресет | Инструментов | `mcp__*` | Токены | Скиллов | `## MCP resource servers` | `## mcp:<server>` | `turn/end` | Совпало с ожиданием |
|---|---:|---:|---:|---:|---|---|---|---|
| researcher | 74 | 0 | 14 626 | 2 | нет | 0 | `completed` | да |
| tester | 81 | 0 | 16 085 | 4 | нет | 0 | `completed` | да |
| coder | 78 | 0 | 15 845 | 5 | нет | 0 | `completed` | да |
| analyst | 78 | 0 | 15 485 | 3 | нет | 0 | `completed` | да |
| chief | 229 | 141 | 41 418 | 7 | **есть** | 0 | `completed` | да |

Числа совпали с приёмкой на копии профиля (`docs/deploy-boot.md`) и с ожиданием
по каждому полю; ошибок хода и событий с `error` в журналах сессий нет.

- Скиллы по пресетам (каталог модели = `skills/list`):
  - researcher — `quick-research`, `universal-analysis` (2)
  - tester — `frontend-backend-link-check`, `responsive-visual-qa`, `systematic-debugging`, `universal-testing` (4)
  - coder — `frontend-backend-link-check`, `frontend-design`, `plan-mod`, `stitch-mcp`, `systematic-debugging` (5)
  - analyst — `google-ads-audit`, `marketing-agentic-search-optimizer`, `universal-analysis` (3)
  - chief — `dispatching-parallel-agents`, `office-docx`, `office-pptx`, `office-xlsx`, `office`, `plan-mod`, `quick-research` (7)
- Секция `## MCP resource servers` у `chief` перечисляет `bitwarden`, `google-ads`,
  `google-analytics`, `google-drive`, `google-tag-manager`; у остальных четырёх пресетов
  секции нет (ожидаемо — `deny: ["$mcp"]` снимает и MCP-инструменты, и секцию промпта).
- Длительность сессии: researcher 4 387 мс, tester 6 454 мс, coder 8 568 мс,
  analyst 5 739 мс, chief 3 656 мс.

### `skills/list` (GUI-поверхность каталога скиллов)

`POST /api/skills/list`, args `{request:{sessionId}}`:

| Пресет | `skills/list` | Имена | Каталог модели |
|---|---:|---|---|
| researcher | 2 | quick-research, universal-analysis | совпадает (2) |
| chief | 7 | dispatching-parallel-agents, office, office-docx, office-pptx, office-xlsx, plan-mod, quick-research | совпадает (7) |

## Что не наше

Найдено в логах при прогоне, но к применённому патчу отношения не имеет:

1. **Ошибки `dsh-kanban` при старте.** `dsh-kanban: Startup check <id>: check failed cannot
   read "<путь>/.dsh-kanban.json": not found` для рабочих каталогов без доски
   (`/home/sfx/work/deepseek/main`, `sharmax`, `sharmax-quad-quiz`, `sharmax-quiz-kz`,
   `dsh-recovery`, `dsh-control-b`) и такие же строки `Failed to read board …`. Это состояние
   досок kanban у сторонних проектов; маска инструментов и скиллов на них не влияет.
2. **`[dsh-mnemon] idle review failed: Unknown agent preset: chief`** (5 вхождений).
   - все 5 — в сегменте загрузки с прежним launch-баннером, то есть **до** старта сервиса
     01:11:44 и **до** патча 14:02/17:11;
   - процесс, живший с патчем с 17:11 до 17:34, не записал ни одной такой строки;
   - дифф бэкап↔патч не содержит строк про пресеты, `default` и `selectedDefault`;
     `default: chief` и `selectedDefault: chief` есть уже в бэкапе до патча (строки 608/609);
   - пресет `chief` резолвится: сессия создана, 229 инструментов / 141 `mcp__*`, `skills/list` = 7.
   - **Гипотеза (не доказана):** гонка при старте — idle review резолвит пресет по умолчанию
     (`chief`) раньше, чем `preset-chief` регистрируется в реестре этого контекста; либо
     реестр в контексте review-агента не содержит `chief`. Чтобы закрыть, нужно воспроизвести
     idle review сразу после старта и снять `error.details.available` (список доступных id) —
     тогда видно, пустой реестр или срез.
3. **Гонка токена на первом пострестартовом прогоне (17:34:54).** Порт уже отдавал `401`,
   а баннер `dsh web: …?token=` ещё не был напечатан: проверка прочитала лог на 5354 байтах,
   баннер появился на байте 5355. Это дефект метода проверки, а не сервиса; исправлено
   ожиданием баннера до 120 с и фолбэком на последний баннер файла. Отчёт выше — результат
   повторного прогона на уже поднявшемся сервисе (MainPID 1536110).

## Откат

```bash
# 1. вернуть патч побайтово из бэкапа этого деплоя
node src/cli.ts rollback --last --profile web --target-copy ~/.dsh/profiles/web --i-know
#    либо конкретный бэкап:
#    node src/cli.ts rollback --to ~/.dsh/profiles/web/backups/cordis.patch.yml.bak-dshcontrol-20261130T140201230Z \
#      --profile web --target-copy ~/.dsh/profiles/web --i-know

# 2. снять пакет (зависимость, бандл-слой, node_modules)
dsh plugin --profile web remove dsh-tool-visibility

# 3. удалить заглушки
rm -rf ~/.dsh/profiles/web/skill-masks

# 4. перезапустить сервис, чтобы живые агенты пересобрались
systemctl --user restart dsh.service
```

Оговорки:

- `rollback` сверяет sha256 и вернёт код 1 при расхождении. Бэкап
  `…bak-dshcontrol-20261130T140201230Z` имеет sha256
  `bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0` — откат на него
  снимет и маску, и хост-строку, но **не** удалит пакет и заглушки (шаги 2–3 отдельно).
- После отката ожидаемые числа возвращаются к состоянию приёмки без маски:
  у `researcher`/`coder`/`analyst`/`tester` — видимый MCP и полный пул скиллов.
- Шаг 4 обязателен: без рестарта уже созданные агенты остаются с прежним деревом.

## Что не покрыто

- **Реальные ходы инструментами.** Проверялись только каталог инструментов и скиллов на
  новом агенте плюс один короткий ход до `turn/end`; вызовы MCP-инструментов живым агентом
  и поведение `deny` на исполнении не проверялись.
- **Долгий soak.** Наблюдение после рестарта — минуты (uptime на момент отчёта ~13 минут),
  а не сутки: утечки/деградация не измерялись.
- **Старые сессии и уже созданные агенты** не пересобирались; маска проверена только на
  новых сессиях.
- **`chief` на маске не проверялся** — маски у него нет по проекту; проверено лишь, что он
  не потерял MCP (229/141) и весь свой пул (7).
- **Маска скиллов — видимость, а не безопасность.** `bash` и чтение файлов её обходят;
  скрытый `SKILL.md` остаётся на диске.
- **Инцидент idle review не воспроизведён** — вердикт «не наше» опирается на корреляцию
  по времени и диффу, гипотеза о гонке при старте не доказана.
- **GUI проверен частично** — только `skills/list`; остальные поверхности (страницы
  настроек, каталог плагинов) не сверялись.
- **Первая (упавшая) попытка проверки** сохранена как факт: она говорит о хрупкости метода
  добычи токена, а не о состоянии сервиса.
