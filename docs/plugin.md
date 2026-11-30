# `dsh-tool-visibility`: маска инструментов по пресетам

Пакет `dsh-tool-visibility` лежит в [`plugin/`](../plugin/) этого репозитория
и ставится в профиль как обычный плагин-бандл: свой `package.json`, свой
`cordis.patch.yml`, `dsh.bundle.patch` в манифесте. Корневой CLI-пакет
(`dsh-control`) при этом не пересобирается — это отдельный пакет в
подкаталоге, без workspace-связи.

## Установка

На **копии** профиля (живой `~/.dsh` не трогаем):

```sh
mkdir -p /tmp/pv-home/profiles /tmp/xdg-runtime && chmod 700 /tmp/xdg-runtime
cp -a ~/.dsh/profiles/web /tmp/pv-home/profiles/web   # DSH_HOME-корень копии
PATH=/home/sfx/.dsh/bin:$PATH \
XDG_RUNTIME_DIR=/tmp/xdg-runtime \
DSH_HOME=/tmp/pv-home dsh plugin --profile web add \
  /home/sfx/work/code/dsh-control-b/plugin \
  --store-dir /home/sfx/.local/share/pnpm/store --package-import-method=copy
```

Почему именно так:

* `dsh plugin` — это `pnpm` внутри профиля; системного `pnpm` нет, поэтому
  нужен шим `~/.dsh/bin/pnpm` (corepack) в `PATH`;
* pnpm берёт operation-lock в `$XDG_RUNTIME_DIR`, а в песочнице `/run/user`
  недоступен — `XDG_RUNTIME_DIR` уводится в `/tmp`;
* `node_modules` копии слинкован с home-store, а `pnpm` в `/tmp` не может
  делать из него hardlink, поэтому `--package-import-method=copy`; без явного
  `--store-dir` pnpm уходит в `/tmp/.pnpm-store` и падает с
  `ERR_PNPM_UNEXPECTED_STORE`.

`pnpm add` кладёт пакет в `node_modules` и прописывает зависимость; бандл
подхватывается по `dsh.bundle.patch`, поэтому отдельная строка в
`dsh.profile.bundles` не нужна.

## Проверка, что строка смонтировалась

```sh
DSH_HOME=/tmp/pv-home dsh --profile web --dump-config > /tmp/pv-home/composed.yml
grep -n -A6 '^# == dsh-tool-visibility' /tmp/pv-home/composed.yml
```

Ожидаемый вид (реальный вывод проверки):

```
1545:# == dsh-tool-visibility
1546:- id: tool-visibility
1547:  name: dsh-tool-visibility
1548:  config:
1549:    policies: {}
```

После перекрывающей строки в `profiles/<p>/cordis.patch.yml` слой помечается
как пропатченный:

```
# == dsh-tool-visibility, patched by /tmp/pv-home/profiles/web/cordis.patch.yml
```

## Политика для пяти ролей

В `profiles/<p>/cordis.patch.yml` (перекрывает `config` вставленной строки
целиком):

```yaml
- id: tool-visibility
  config:
    onUnknown: match
    policies:
      researcher:
        deny: ["$mcp"]
      tester:
        deny: ["$mcp"]
      analyst:
        deny: ["$mcp"]
      coder:
        deny: ["$mcp"]
      # chief — без политики: координатор видит всё, включая MCP
```

`$mcp` — служебный алиас, а не глоб: он разворачивается в четыре шаблона
(`mcp__*`, `list_mcp_resources`, `list_mcp_resource_templates`,
`read_mcp_resource`) до разворота глобов, поэтому `restrict()` по-прежнему
получает точные имена. Работает и в `deny`, и в `allow`, сочетается с обычными
шаблонами; неизвестный `$…`-токен отклоняется валидацией с перечнем известных
алиасов.

### Почему одного `mcp__*` мало

`mcp__*` закрывает инструменты MCP-**серверов**, но не три нативных инструмента
MCP-**ресурсов**: `list_mcp_resources`, `list_mcp_resource_templates`,
`read_mcp_resource`. Они видны любому агенту и шаблоном `mcp__*` не матчатся.
В приёмке 2026-11-30 у `researcher` после маски оставалось 77 инструментов, и
модель через `list_mcp_resources` перечислила MCP-серверы и получила ответ
сервера bitwarden — то есть «у роли нет MCP» одним `mcp__*` не достигается.
Разница ровно в эти три инструмента и 254 токена.

Числа на одном и том же дампе имён и тех же сессиях (`request/header.tools`,
формула `ceil(len(JSON)/4)+4`):

| Политика `researcher` | Инструментов | Токенов |
|---|---:|---:|
| без маски | 218 | 38 452 |
| `deny: ["mcp__*"]` | 77 | 14 880 |
| `deny: ["$mcp"]` | **74** | **14 626** |

`$mcp` воспроизводит потолок D0 (MCP-серверы выключены полностью). У `tester`
`deny: ["mcp__*"]` даёт 84 инструмента и 16 339 токенов, у `coder` — 81 и
16 099, у `analyst` — 81 и 15 739; `chief` без политики остаётся 229 / 141
`mcp__*` / 41 418 токенов.

Проверка на сохранённом дампе имён (в репозитории —
`plugin/test/fixtures/names-dump.json`, снят из `request/header` реальных
сессий):

```sh
node plugin/bin/verify.mjs \
  --names plugin/test/fixtures/names-dump.json \
  --dump-config /tmp/pv-home/composed.yml
```

Реальный результат этой политики: у `researcher`/`coder`/`analyst`/`tester`
`deny: ["$mcp"]` разворачивается ровно в **144** имени, `chief` остаётся
`policy=no`, суммарно `deny=576`; отчёт печатает отдельным блоком, во что
развернулся алиас:

```
researcher     218  yes      144      0          0  deny $mcp
chief          229  no         0      0          0  —

totals: presets=5 policies=4 deny=576 allow=0 unmatched=0

aliases (expanded to patterns before matching):
  researcher: $mcp -> mcp__*, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource
```

## Что проверить на живом стенде

Интеграционный прогон (создать агента каждого пресета и убедиться, что в
`request/header.tools` нет `mcp__*`, а `chief` не затронут) в этом пакете не
выполнялся: он требует запуска harness и MCP-серверов. Автономная проверка
покрывает разворот глобов, деградацию при `throw` от `restrict`, доклейку
поздних имён и отсутствие утечки исключения из `agent/created` — на моках
реестра. Живой агент — за тестировщиком.
