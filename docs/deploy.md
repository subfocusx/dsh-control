# Деплой маски: `plan deploy` / `apply deploy`

Документ описывает **что именно** делает полный деплой маски инструментов и
скиллов, как читать план, как его применить и как откатить. Числа эффекта здесь
помечены как ожидаемые: они взяты из приёмки на стенде 2026-11-30
([plugin-acceptance.md](plugin-acceptance.md),
[plugin-acceptance-mcp-full.md](plugin-acceptance-mcp-full.md),
`evidence/plugin-acceptance*-2026-11-30.json`), а не измерены `plan deploy`.

## Целевое состояние

| Что | Значение |
|---|---|
| Плагин | `dsh-tool-visibility` установлен в профиль (`dsh plugin add ./plugin`) |
| Хост-строка | одна строка верхнего уровня `id: tool-visibility`, `name: dsh-tool-visibility` |
| Политика | `researcher`, `coder`, `analyst`, `tester` → `deny: ["$mcp"]`; `chief` — без политики |
| `stripMcpPromptSection` | не задан → авто-режим: секции про MCP-ресурсы убираются тем же `deny` |
| Маска скиллов | те же четыре пресета: заглушки `<профиль>/skill-masks/<preset>/` + каталог **первым** в `customSkillDirs` |
| Allow-списки | ровно текущее содержимое пулов (см. `src/lib/deploy.ts`, `DEPLOY_ALLOW`) |
| `chief` | без политики и без маски: координатор видит MCP и весь свой пул |
| Глобальный `mcp-manager` и env серверов | не меняются |

Allow-списки на момент написания (совпадают с пулами `~/.dsh/skill-pools/*`):

```
researcher  quick-research, universal-analysis
coder       systematic-debugging, stitch-mcp, frontend-backend-link-check, frontend-design, plan-mod
analyst     universal-analysis, marketing-agentic-search-optimizer, google-ads-audit
tester      systematic-debugging, universal-testing, frontend-backend-link-check, responsive-visual-qa
chief       — (маски нет)
```

План сверяет allow-список с **фактическим** содержимым пула. Если в пуле
появилось имя, которого нет в allow-списке, план печатает
`внимание: пул пресета "<p>" содержит имена вне allow-списка (...): маска их скроет`
— это сигнал обновить `DEPLOY_ALLOW`, а не молчаливая потеря скилла.

## Что печатает план

```bash
node src/cli.ts plan deploy --profile web            # живой профиль, только чтение
node src/cli.ts plan deploy --profile web --format json
```

`--target-copy` для плана **не нужен**: план читает живой профиль и ничего не
пишет. Для `apply` защита прежняя: только копия профиля, живой профиль — с
`--i-know`.

Разделы вывода:

1. **Шапка** — профиль, путь к патчу (`LIVE` или копия), sha256 патча до плана.
2. **steps** — что выполнит `apply deploy`, по шагам: установка пакета,
   хост-строка, по одному шагу маски на пресет, «чего не делаем».
3. **ops** — операции write-layer, которые построили кандидата патча
   (`applied`/`unchanged` на каждую).
4. **file diff** — unified diff `cordis.patch.yml`: только изменённые строки.
   Пять добавленных строк `customSkillDirs` и хост-строка с политиками.
5. **stub files** — сводка по заглушкам: `будет создано N файлов в <профиль>/skill-masks/<preset>/`
   плюс список имён. Файлы план не создаёт.
6. **tree diff** — собранное дерево движка до/после, по пяти пресетам: число
   строк инструментов, наличие `dsh-mcp-client`, `customSkillDirs`, политика.
   У `chief` — строка «без изменений».
7. **expected effect** — ожидаемые инструменты/токены до и после.
8. **risks** и **rollback** — чем рискуем и как откатиться.
9. **readOnly** — подтверждение, что sha256 патча после плана совпал с исходным.

### Пример (живой профиль `web`, 2026-11-30)

```
profile      web
target       /home/sfx/.dsh/profiles/web/cordis.patch.yml (LIVE, только чтение)
mode         plan (ничего не записано; запись только через apply deploy)
policy row   id: tool-visibility, name: dsh-tool-visibility
sha256       bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0 (до и после плана должен совпасть)

steps
1. install-package  установка пакета плагина dsh-tool-visibility
   изменяет package.json (dependencies + dsh.profile.bundles) и node_modules профиля
   команда: dsh plugin --profile web add /home/sfx/work/code/dsh-control-b/plugin
2. host-row  вставка хост-строки tool-visibility верхнего уровня
   policies: researcher, coder, analyst, tester → deny ["$mcp"]; chief — без политики
...
file diff
@@ -166,6 +166,7 @@
               customSkillDirs:
+                - /home/sfx/.dsh/profiles/web/skill-masks/researcher
                 - /home/sfx/.dsh/skill-pools/researcher
...
+- id: tool-visibility
+  name: dsh-tool-visibility
+  config:
+    policies:
+      researcher:
+        deny:
+          - $mcp
...
tree diff (собранное дерево движка, до/после)
global      dsh-mcp-client rows 0 → 0; mcp-manager: mcp-manager (глобальная строка, не меняется)
researcher
  tool rows        4 → 4
  dsh-mcp-client   0 → 0 (в пресетах строк нет: MCP даёт глобальная строка)
  customSkillDirs   /home/sfx/.dsh/skill-pools/researcher
                  + /home/sfx/.dsh/profiles/web/skill-masks/researcher (первым)
  policy           — → deny ["$mcp"]
chief
  без изменений (tool rows 12 → 12, policy —, customSkillDirs прежний)
```

### Почему в дереве «до/после» не появляется хост-строка

Лоадер применяет не-`insert` строку к **существующей** записи: `patch: entry
"tool-visibility" not found` — если пакет ещё не установлен, его бандл-слой не
вставлен. Поэтому в плане (пакет не ставится) хост-строка видна в **file diff**,
но не в собранном дереве, и план печатает об этом отдельный `note`. `apply
deploy` устанавливает пакет **до** гейта и проверяет монтаж: строка
`tool-visibility` обязана появиться в `--dump-config`, иначе гейт считается
непройденным.

### Почему числа эффекта «ожидаемые»

| Пресет | Инструментов | Токены | Δ токенов |
|---|---:|---:|---:|
| researcher | 218 → **74** | 38 452 → **14 626** | −23 826 |
| coder | 222 → **78** | 39 671 → **15 845** | −23 826 |
| analyst | 222 → **78** | 39 311 → **15 485** | −23 826 |
| tester | 225 → **81** | 39 910 → **16 085** | −23 825 |
| chief | 229 → **229** | 41 418 → **41 418** | 0 |

Это замеры стенда с `deny: ["$mcp"]` (совпадают с D0 — все MCP-серверы
выключены: тот же массив схем побайтово). Маска скиллов в эти числа **не
входит**: она меняет каталог скиллов и системный промпт, а не схемы
инструментов. `plan deploy` не измеряет токены: для этого нужен запущенный
инстанс и живая сессия.

## Что именно изменится

| Файл/каталог | Изменение | Откат |
|---|---|---|
| `<профиль>/package.json` | `dependencies.dsh-tool-visibility = link:<repo>/plugin`, `dsh.profile.bundles += dsh-tool-visibility` | `dsh plugin remove` |
| `<профиль>/node_modules/` | пакет `dsh-tool-visibility` (pnpm) | `dsh plugin remove` |
| `<профиль>/cordis.patch.yml` | 4× `customSkillDirs` (+1 строка каждый), хост-строка `tool-visibility` в конце | бэкап + `rollback` |
| `<профиль>/skill-masks/<preset>/<name>/SKILL.md` | 23 / 20 / 22 / 21 файл для researcher / coder / analyst / tester | удалить каталоги |
| `<профиль>/backups/` | один бэкап патча `cordis.patch.yml.bak-dshcontrol-<stamp>` | — |

`chief`, глобальная строка `mcp-manager`, env MCP-серверов, другие профили,
юнит `dsh.service` — **не меняются**.

## Выполнено на живом профиле 2026-11-30

Полный деплой прогнан на живом профиле `web` и проверен пострестартовой проверкой:
патч применён, бэкап
`~/.dsh/profiles/web/backups/cordis.patch.yml.bak-dshcontrol-20261130T140201230Z`,
86 заглушек (researcher 23, coder 20, analyst 22, tester 21), `dsh.service` перезапущен
17:34:18 → active 17:34:23 (MainPID 1536110, порт ответил через 31 с), автооткат не
потребовался. На новых сессиях цифры совпали с ожидаемыми: researcher 74/0/14 626/2,
tester 81/0/16 085/4, coder 78/0/15 845/5, analyst 78/0/15 485/3,
chief 229/141/41 418/7 с секцией `## MCP resource servers`.

Подробности, таблицы замеров, разбор чужих ошибок в логах и границы проверенного —
[docs/live-deploy-2026-11-30.md](live-deploy-2026-11-30.md); машиночитаемо —
`evidence/live-deploy-2026-11-30.json`.

**sha256 живого патча после деплоя не сверять по хешу.** sha `db37600d…` снят из вывода
шага `apply deploy`; на диске он не сохранился, потому что через ~9 минут патч переписал
плагин `openrouter-free` (поле `state.openrouter-free.lastSyncAt`). Проверяемые на диске
значения — `bf869a6f…e5b0` (бэкап и исходное состояние) и `86c2be83…3eca46` (текущее:
наш применённый слой плюс `lastSyncAt`). Сверять применение надо **по диффу и по
смонтированному слою** (`--dump-config`), а не по хешу — хеш дрейфует. Ожидаемый дифф:
ровно 4 строки `customSkillDirs` (каталог `skill-masks/<preset>` первым), блок
`id: tool-visibility` с четырьмя политиками `deny: $mcp` в конце патча и одна строка
`lastSyncAt`, которую пишет плагин; полный diff бэкап↔живой файл —
[docs/live-deploy-2026-11-30.md](live-deploy-2026-11-30.md).

## Применение

```bash
# 1. прочитать план (живой профиль, ничего не пишется)
node src/cli.ts plan deploy --profile web

# 2. прогнать на копии профиля (копия должна лежать как <root>/profiles/web:
#    `dsh plugin --profile web` ищет профиль по $DSH_HOME, иначе пакет встанет не туда).
#    Копия вне $HOME: pnpm-флаги обязательны (см. «Установка пакета и pnpm»).
mkdir -p /tmp/deploy-home/profiles
cp -a ~/.dsh/profiles/web /tmp/deploy-home/profiles/web
node src/cli.ts apply deploy --profile web --target-copy /tmp/deploy-home/profiles/web \
  --pnpm-flag=--store-dir=/home/sfx/.local/share/pnpm/store \
  --pnpm-flag=--package-import-method=copy

# 3. живой профиль — только осознанно, с --i-know
node src/cli.ts apply deploy --profile web --target-copy ~/.dsh/profiles/web --i-know
```

Порядок внутри `apply deploy`:

1. **Установка пакета** — `dsh plugin --profile <p> add <repo>/plugin`, если
   `dsh-tool-visibility` ещё нет в зависимостях и `node_modules` (иначе шаг
   пропускается). `$DSH_HOME` для этого шага выводится из цели: каталог цели
   обязан иметь форму `<root>/profiles/<profile>`, иначе команда отказывается
   ставить пакет (иначе `dsh plugin` поставил бы его в живой профиль). Это
   единственный шаг, который меняет не патч; он не атомарен относительно записи
   патча.
2. **Гейт** — кандидат патча ставится в зеркало профиля и прогоняется
   `--dump-config` + `--dump-config-schema`. Блокируют только **новые** ошибки
   схемы (пре-существующие печатаются как baseline). Дополнительно проверяется,
   что строка `tool-visibility` реально смонтирована.
3. **Запись патча** — `commitPatch`: бэкап → temp + fsync + `rename`.
4. **Заглушки** — `skill-masks/<preset>/<name>/SKILL.md` (побайтово стабильные),
   устаревшие имена удаляются только внутри `skill-masks/<preset>/`.

Идемпотентность: повтор с теми же allow-списками даёт `applied: no`, ноль
изменённых заглушек и **нового бэкапа не создаёт**.

## Установка пакета и pnpm

`dsh plugin --profile <p> add <repo>/plugin` — это pnpm внутри профиля: пакет
`dsh-tool-visibility` попадает в `dependencies`, в `dsh.profile.bundles` и в
`node_modules` профиля. pnpm запускается обычным `pnpm add`, поэтому все его
проблемы наследуются деплоем.

**Почему нужны флаги.** pnpm v12 в режиме `dsh plugin` **не читает `.npmrc` и
`npm_config_*`**: конфиг он берёт из `pnpm-workspace.yaml`. Для копии профиля
вне `$HOME` (например `/tmp/deploy-home/profiles/web`) pnpm выбирает store рядом
с копией — `/tmp/.pnpm-store/v11` — и падает:

```
ERR_PNPM_UNEXPECTED_STORE  Unexpected store location
код возврата 1
```

Править `pnpm-workspace.yaml` копии (или живого профиля) — не наш путь: этот
файл не является слоем деплоя, а живой профиль менять нельзя. Единственный
рабочий обход — **флаги CLI**, которые `apply deploy` передаёт в `dsh plugin`
как есть:

```bash
dsh plugin --profile <p> add <pkg> --store-dir <path> --package-import-method=copy
```

Порядок важен только для читаемости: `--pnpm-flag` добавляются **после** пути
пакета, `<pkg>` остаётся единственным позиционным аргументом, а pnpm принимает
опции и после него.

**Готовые рецепты.**

Копия профиля вне `$HOME` (`/tmp`, другой диск) — store берём из домашнего
каталога, импорт копированием (cross-device):

```bash
node src/cli.ts apply deploy --profile web \
  --target-copy /tmp/deploy-home/profiles/web \
  --pnpm-flag=--store-dir=/home/sfx/.local/share/pnpm/store \
  --pnpm-flag=--package-import-method=copy
```

То же, если в выводе pnpm есть `operation-lock` или `/run/user` (pnpm не смог
взять runtime-каталог пользователя):

```bash
XDG_RUNTIME_DIR=$HOME/.cache/xdg-runtime \
node src/cli.ts apply deploy --profile web \
  --target-copy /tmp/deploy-home/profiles/web \
  --pnpm-flag=--store-dir=/home/sfx/.local/share/pnpm/store \
  --pnpm-flag=--package-import-method=copy
```

Без `--pnpm-flag` pnpm возьмёт store по умолчанию: для профиля в `$HOME` это
`~/.local/share/pnpm/store` и всё работает, для копии вне `$HOME` — падение
`ERR_PNPM_UNEXPECTED_STORE`. `plan deploy` показывает, какие флаги будут
переданы (строка `pnpm flags`, шаг `install-package`), и честно пишет
«pnpm-флаги не заданы», если их нет.

При падении установки `apply deploy` печатает код возврата, код ошибки pnpm
(`ERR_PNPM_…` — отдельной строкой, чтобы его не срезал хвост), **хвост** stderr
pnpm (последние строки, не весь вывод), готовую команду для ручного повтора и
подсказку с рецептом выше; при симптоме `operation-lock`/`/run/user`
добавляется строка про `XDG_RUNTIME_DIR`. Сообщение явно говорит, что пакет
**не установлен**, а патч, заглушки и бэкап **не изменены**.

### Ошибки и откат внутри команды

- установка не удалась → пакет не установлен, патч/заглушки/бэкап не тронуты,
  код 1; команда печатает код возврата, хвост stderr pnpm, точную строку для
  ручного повтора и подсказку с `--pnpm-flag` (см. «Установка пакета и pnpm»);
- гейт не прошёл → патч не тронут, заглушки не созданы, код 2; пакет
  **не удаляется автоматически**, команда печатает
  `dsh plugin --profile <p> remove dsh-tool-visibility`;
- запись заглушек сорвалась после записи патча → патч возвращается из бэкапа
  (`restoreBackup` + сверка sha256), код 1.

### После применения нужен рестарт

Политика и маска применяются к **новым** агентам. Уже открытые сессии
сохраняют свой набор инструментов и каталог скиллов до перезапуска или новой
сессии. Рестарт `dsh.service` **завершает текущие сессии**: база сессий и
история остаются, но незавершённый ход и запущенные в нём команды обрываются.
Поэтому рестарт делает оператор, а не `apply`.

Проверить, что слой смонтирован, можно без рестарта:

```bash
dsh --profile web --dump-config | grep -n -A12 '^# == dsh-tool-visibility'
```

Ожидается ровно одна строка слоя `# == dsh-tool-visibility, patched by
<профиль>/cordis.patch.yml` и четыре политики (`chief` в `policies` нет).

## Откат

```bash
# 1. вернуть патч побайтово
node src/cli.ts rollback --last --profile web --target-copy ~/.dsh/profiles/web --i-know

# 2. снять пакет (зависимость, бандл-слой, node_modules)
dsh plugin --profile web remove dsh-tool-visibility

# 3. удалить заглушки (если они больше не нужны)
rm -rf ~/.dsh/profiles/web/skill-masks

# 4. перезапустить сервис, чтобы живые агенты пересобрались
```

`rollback` восстанавливает именно бэкап, сделанный `apply deploy`; при
расхождении sha256 откат сообщает об ошибке и возвращает код 1. Если бэкап
нужен конкретный — `--to <file>`.

## Риски

- **Пакет — не атомарен.** `package.json`/`node_modules` меняются до записи
  патча; откат файла патча пакет не удаляет.
- **Маска инструментов — рантайм.** Она не удаляет строки плагинов из дерева:
  число строк инструментов в собранном дереве остаётся прежним (см. tree diff),
  ограничение накладывается на агента при его создании.
- **Маска скиллов — видимость, не безопасность.** `bash` и чтение файлов её не
  заменяют; инструменты офиса монтируются отдельной строкой и маской не
  снимаются.
- **Заглушки надо перегенерировать** при изменении мастер-каталога скиллов:
  повторный `apply deploy` создаст новые и удалит устаревшие.
- **Установка зависит от pnpm.** `dsh plugin` — это pnpm внутри профиля; нужен
  шим (`~/.dsh/bin/pnpm`) в `PATH`, иначе код 127. Если pnpm жалуется на
  store/`ERR_PNPM_UNEXPECTED_STORE` (бывает при копии профиля в `/tmp`),
  передайте `--pnpm-flag=--store-dir=<store> --pnpm-flag=--package-import-method=copy`
  (подробно — «Установка пакета и pnpm»).
- **`--dump-config-schema`** на живом профиле уже даёт диагностики
  (например, строки `agent-preset` как «unrecognized Loader tree carrier»);
  гейт их не блокирует, блокируют только новые.
