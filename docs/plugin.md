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
        deny: ["mcp__*"]
      tester:
        deny: ["mcp__*"]
      analyst:
        deny: ["mcp__*"]
      coder:
        deny: ["mcp__*"]
      # chief — без политики: координатор видит всё, включая MCP
```

Проверка на сохранённом дампе имён (в репозитории —
`plugin/test/fixtures/names-dump.json`, снят из `request/header` реальных
сессий):

```sh
node plugin/bin/verify.mjs \
  --names plugin/test/fixtures/names-dump.json \
  --dump-config /tmp/pv-home/composed.yml
```

Реальный результат этой политики: у `researcher`/`coder`/`analyst`/`tester`
`deny: ["mcp__*"]` разворачивается ровно в **141** имя, `chief` остаётся
`policy=no`, суммарно `deny=564`.

## Что проверить на живом стенде

Интеграционный прогон (создать агента каждого пресета и убедиться, что в
`request/header.tools` нет `mcp__*`, а `chief` не затронут) в этом пакете не
выполнялся: он требует запуска harness и MCP-серверов. Автономная проверка
покрывает разворот глобов, деградацию при `throw` от `restrict`, доклейку
поздних имён и отсутствие утечки исключения из `agent/created` — на моках
реестра. Живой агент — за тестировщиком.
