# Ручки управления: MCP и скиллы

Три сценария, которые раньше делались руками через `plan`/`apply` с JSON-интентом,
стали командами. Все три работают по одной схеме:

1. по умолчанию команда **только печатает план** (что изменится в патче и на диске);
2. запись — только с `--apply`;
3. перед записью — гейт валидации (`--dump-config` и `--dump-config-schema` на зеркале
   целевого профиля), после — атомарная запись с ротацией бэкапа и `sha256` до/после;
4. повторный запуск в том же состоянии печатает «без изменений» и ничего не пишет;
5. живой профиль по-прежнему не цель записи: для него нужен `--i-know`, для проверок —
   копия (`--target-copy`).

| Сценарий | Команда | Что меняется в конфиге | Что меняется на диске | Как откатить |
|---|---|---|---|---|
| Закрыть MCP у пресета | `dsh-control mcp set --preset <id> --state hidden [--apply]` | `tool-visibility`.config.policies.`<id>`.deny пополняется `$mcp` (прочие записи сохраняются) | ничего | `dsh-control rollback --last` |
| Открыть MCP у пресета | `dsh-control mcp set --preset <id> --state available [--apply]` | ключ `policies.<id>` удаляется целиком (не пишется пустой `deny`); пустой `policies` и сама строка остаются | ничего | `dsh-control rollback --last` |
| Добавить каталог скиллов | `dsh-control skills catalog --preset <id> --add <dir> [--apply]` | `skill-filesystem`.config.customSkillDirs += `<dir>` (в конец, каталог масок остаётся первым) | ничего (каталог должен уже существовать и содержать хотя бы один `SKILL.md`) | `dsh-control skills undo --last` (или `rollback --last`) |
| Убрать каталог скиллов | `dsh-control skills catalog --preset <id> --remove <dir> [--apply]` | `customSkillDirs` -= `<dir>` | ничего | `skills undo --last` |
| Выдать один скилл | `dsh-control skills grant --preset <id> --skill <name> [--from <dir>] [--mode copy\|link] [--apply]` | при необходимости `customSkillDirs` += пул пресета | появляется `<пул>/<name>/` (копия по умолчанию, симлинк с `--mode link`); если скилл был замаскирован — заглушка `skill-masks/<id>/<name>/` удаляется | `dsh-control skills undo --last` |
| Отобрать один скилл | `dsh-control skills revoke --preset <id> --skill <name> [--apply]` | при необходимости каталог масок добавляется/переставляется **первым** в `customSkillDirs` | появляется `skill-masks/<id>/<name>/SKILL.md` с `disable-model-invocation: true` и `user-invocable: false` | `dsh-control skills undo --last` |

## Гранулярность движка директорная

Скиллы движка адресуются **каталогами**, а не отдельными записями: пресет видит то, что
лежит в каталогах из `customSkillDirs` (плюс пул по умолчанию, если `includeDefaultRoots`),
и внутри одного провайдера побеждает первый каталог, где имя встретилось. Поэтому:

- «выдать один скилл» — это положить каталог скилла туда, где пресет его увидит
  (`skill-pools/<id>/<name>`), а не добавить строку в список;
- «отобрать один скилл» — это **маска**: каталог `skill-masks/<id>/<name>/` с заглушкой
  `SKILL.md`, который объявлен первым в `customSkillDirs`. Источники при этом не двигаются
  и не удаляются, копия скилла в пуле остаётся на месте — она просто перекрыта заглушкой;
- «убрать каталог» и «отобрать скилл» — разные операции: первая убирает из
  `customSkillDirs` весь каталог, вторая перекрывает одно имя.

## Что именно считается ошибкой

| Ситуация | Ответ команды |
|---|---|
| неизвестный пресет | `error: пресет "<id>" не найден в профильном патче (есть: …)` |
| неизвестный скилл при `grant` | `error: скилл "<name>" не найден; просмотрены: …; укажите каталог явно через --from <dir>` |
| `--add` каталога нет | `error: каталога нет: <abs>` |
| в `--add` каталоге нет ни одного `SKILL.md` | `error: в каталоге <abs> нет ни одного SKILL.md …` |
| каталог масок не первый в `customSkillDirs` | `error: каталог масок (<abs>) не первый … правка остановлена` |
| попытка убрать последний каталог | `error: нельзя убрать последний каталог скиллов …` |
| попытка убрать каталог масок | `error: каталог масок <abs> удалять нельзя …` |
| `!!js` в `customSkillDirs` | `error: … содержит !!js (…): список нельзя переписать, не вычислив выражение` |
| нет строки `tool-visibility` | `error: … политика MCP не действует, менять нечего` |
| строка `tool-visibility` объявлена дважды | `error: строка tool-visibility объявлена N раза: политика неоднозначна` |

## Машинный план: `--format json`

Панель не разбирает человеческий вывод: она просит JSON и рисует его. Форма одна для
всех трёх ручек:

```json
{
  "command": "mcp set",
  "readOnly": true,
  "profile": "web",
  "patchPath": "/…/cordis.patch.yml",
  "live": true,
  "target": { "preset": "chief", "action": "mcp-hidden", "state": "hidden", "denyBefore": null, "denyAfter": ["$mcp"] },
  "changes": [{ "kind": "patch", "summary": "появится политика пресета: deny: ["$mcp"]" }],
  "diff": "--- … (current)\n+++ … (planned)\n@@ …",
  "notes": [],
  "warnings": [],
  "ops": [{ "op": "setTopLevelRowConfigField", "status": "applied" }],
  "wouldWrite": { "files": [], "dirs": [], "patchLines": 3, "added": 3, "removed": 0 },
  "idempotent": false,
  "sha256Before": "…",
  "sha256After": "…"
}
```

`readOnly: true` означает «этот вывод ничего не записал»: `false` бывает только в ответе
`--apply`, где рядом стоят `applied`, `backup` и `gate`. `idempotent: true` вместе с
пустым `diff` — «изменений нет». `warnings` — то, что надо взвесить до применения
(заглушка снимается, entry пула заменяется, `policies` останется пустым); `notes` —
пояснения.

План **читает живой профиль** и без `--target-copy`: он ничего не пишет, и это ровно то,
что нужно панели. Копийный запрет остаётся на пути записи (`--apply` без `--i-know` в
живой профиль по-прежнему отказ).

## Пакетная правка: `edit`

Экран «Настроить» — это сетка тумблеров, поэтому под ним одна команда на весь набор
переключателей, а не серия одиночных действий:

```bash
dsh-control plan  edit --preset researcher --mcp on --server bitwarden=off --skill copywriting=on
dsh-control apply edit --preset researcher --mcp on --server bitwarden=off --skill copywriting=on
```

* `--mcp on|off` — весь MCP-доступ пресета: `off` пишет `deny: ["$mcp"]`, `on` убирает
  `$mcp` (и пустой `deny` удаляет ключ, а не оставляет `[]`);
* `--server <name>=on|off` (можно `--server <name> <on|off>`) — один сервер: политика
  получает `mcp__<name>__*`, а плагин матчит его как glob по именам инструментов
  (`plugin/src/glob.ts`), поэтому можно открыть MCP и оставить один сервер скрытым;
  при `--mcp off` построчные шаблоны снимаются — `$mcp` их и так покрывает;
* `--skill <name>=on|off` — `off` пишет заглушку маски, `on` **снимает заглушку именно
  этого скилла** (маска per-skill, порядок каталогов ни при чём) и только если скилла нет
  ни в одном пуле — добавляет его каталог в `customSkillDirs`; в манифест пишется текст
  заглушки, поэтому `skills undo --last --apply` возвращает её побайтово;
* `--mcp` в пачке может отсутствовать: тогда `deny` не переписывается вообще (правка
  только скиллов не трогает MCP-политику), а серверные переключатели под масштабным
  `$mcp` ничего не пишут — они были бы no-op;
* всё это **один** план: один дифф патча, один список файловых операций, одна резервная
  копия, один манифест отката. Повтор с теми же значениями печатает «изменений нет»
  (`idempotent: true`) и не создаёт бэкап.

JSON того же вида, что у остальных планов, плюс четыре блока, которые читает экран:

```json
{
  "readOnly": true,
  "idempotent": false,
  "mcp": { "before": "hidden", "after": "available", "denyBefore": ["$mcp"], "denyAfter": ["mcp__bitwarden__*"] },
  "servers": [{ "name": "bitwarden", "before": false, "after": false }],
  "skills": [{ "name": "copywriting", "before": false, "after": true }],
  "diff": "--- … (current)\n+++ … (planned)\n@@ …",
  "wouldWrite": { "files": ["…/skill-masks/chief/alpha/SKILL.md"], "dirs": [], "patchLines": 2, "added": 1, "removed": 1 }
}
```

`apply edit --format json` добавляет `applied`, `backup`, `manifest`, `sha256Before`,
`sha256After` и `gate`; ошибка гейта печатается как обычно и ничего не записывает.

## Откат: патч и диск

`rollback` возвращает **файл** патча побайтово, но не созданные каталоги и файлы. Поэтому
каждое применение `skills …` пишет манифест:

```
<профиль>/.dsh-control/undo/<штамп>-<команда>.json
```

В нём: путь бэкапа патча, `sha256` до/после, список созданных каталогов и файлов, список
удалённых файлов вместе с их содержимым и корни, внутри которых отказу разрешено работать.
`dsh-control skills undo --last` (или `--manifest <file>`) проигрывает манифест назад:

1. удаляет созданные файлы и каталоги (сначала файлы, потом каталоги от глубоких к
   родительским; непустой каталог не сносится, а остаётся — чужое не удаляем);
2. возвращает удалённые файлы (например снятую заглушку) с их содержимым;
3. восстанавливает патч из зафиксированного бэкапа;
4. печатает `sha256` до/после и признак совпадения.

`rollback --last` берёт **самый свежий бэкап профиля**, а бэкап пишет и `skills …`;
поэтому откатывать MCP-правку лучше сразу после её применения, а если после неё были
ещё записи — указать нужный бэкап явно: `rollback --to <профиль>/backups/<файл>`.

Манифест после проигрывания переименовывается в `*.done.json`, поэтому следующий
`skills undo --last` откатывает следующий шаг истории, а не повторяет предыдущий.

> Оговорка про гейт. `--dump-config-schema` иногда сообщает
> `unrecognized Loader tree carrier` на неизменённом профиле (гонка загрузки бандлов):
> тогда гейт отказывает, ничего не записав, а повторный запуск той же команды проходит.
> Команда печатает об этом подсказку в списке ошибок гейта.

> Оговорка про копию профиля. Копия, снятая через `cp -a`, наследует относительные
> симлинки `node_modules` (`../../../../work/...`), которые после переноса указывают в
> пустоту; из-за этого `--dump-config` теряет профильные бандлы и `check` показывает
> пустую политику. Перед проверками на копии перелинкуйте их абсолютно (см. пример в
> README) — к правкам это отношения не имеет, но иначе гейт и `check` врут.

Кроме того, на копии пути `customSkillDirs` по-прежнему указывают на живой профиль и живой
`$DSH_HOME/skill-pools`. Команды `skills …` **не пишут за пределы цели**: если пул или
каталог масок объявлены вне копии, план заменяет такой entry путём внутри копии и пишет об
этом строкой `note`. На живом профиле (`--i-know`) общие пулы `$DSH_HOME/skill-pools`
считаются своим местом и не переписываются.

## Примеры

```bash
# 1. Закрыть MCP шефу и показать, что остальные политики не тронуты
dsh-control mcp set --preset chief --state hidden --target-copy /tmp/verify

# 2. Применить и проверить фактом из движка
dsh-control mcp set --preset chief --state hidden --target-copy /tmp/verify --apply
DSH_HOME=/tmp/verify-home dsh-control check --profile web --format json --preset chief \
  | jq '.presets[0].mcp.policy'          # {"denyAllMcp": true, "raw": ["$mcp"]}

# 3. Открыть MCP researcher'у: ключ удаляется, а не обнуляется
dsh-control mcp set --preset researcher --state available --target-copy /tmp/verify --apply

# 4. Выдать coder'у один скилл копией и откатить файлы вместе с патчем
dsh-control skills grant --preset coder --skill my-skill --from ~/my-skills --target-copy /tmp/verify --apply
dsh-control skills undo --profile web --target-copy /tmp/verify

# 5. Отобрать скилл маской (источники не двигаются)
dsh-control skills revoke --preset coder --skill my-skill --target-copy /tmp/verify --apply
```
