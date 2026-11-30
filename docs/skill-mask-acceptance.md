# Живая приёмка `mask skills` — 2026-11-30

Проверка новой команды `mask skills` (data-only маска скиллов через заглушки
`SKILL.md`) на **копии** профиля `web`: `DSH_HOME=/tmp/ms-acc/home`, инстанс
`http://127.0.0.1:18085/` (`--host 127.0.0.1 --port 18085 --no-open`), рабочая
копия профиля `/tmp/ms-acc/home/profiles/web`. Живой `~/.dsh` только читался,
`dsh.service` не трогался, все записи — под `/tmp/ms-acc/`.
Машиночитаемый журнал: [`evidence/skill-mask-acceptance-2026-11-30.json`](../evidence/skill-mask-acceptance-2026-11-30.json).

Проверялись две маски в одном патче:

| Пресет | `--allow` | Заглушек | `customSkillDirs` после |
|---|---|---:|---|
| researcher | `quick-research,universal-analysis` | 23 | `/tmp/ms-acc/home/profiles/web/skill-masks/researcher`, затем `/home/sfx/.dsh/skill-pools/researcher` |
| tester | `systematic-debugging,universal-testing` | 23 | `/tmp/ms-acc/home/profiles/web/skill-masks/tester`, затем `/home/sfx/.dsh/skill-pools/tester` |

`chief` — контроль без маски.

## Вердикт по пунктам 4–8

| # | Что проверялось | Факт | Вердикт |
|---:|---|---|---|
| 4a | `researcher`: каталог модели (`user/message` c `source.kind: skill-catalog`) | ровно `quick-research`, `universal-analysis`; было 6 (`office*` + эти два) | **pass** |
| 4b | `researcher`: `skills/list` (Remote, источник UI/`/`-меню) | тот же список из 2, порядок совпал с каталогом | **pass** |
| 4c | `researcher`: `skill("office")` | `Error: skill "office" is not available for model invocation` (`isError: true`) | **pass**, дословно |
| 4d | `researcher`: `skill("quick-research")` | тело выдано (`<skill_content name="quick-research">`, база `/home/sfx/.dsh/skill-pools/researcher/quick-research`) | **pass** |
| 4e | Заглушки сами в каталог не попадают | в каталоге и `skills/list` по 2 имени, дублей нет; ни одного stub-only имени | **pass** |
| 5a | `chief` в том же инстансе | каталог прежний: `dispatching-parallel-agents, office, office-docx, office-pptx, office-xlsx, plan-mod, quick-research` (7 = пул 3 + 4 `office*`) | **pass** |
| 5b | `chief`: `skill("office")` | тело выдано, база `/home/sfx/dsh/node_modules/@deepseek-ai/dsh-skill-office/assets/office` | **pass** |
| 6 | Маска не сломала `read`/`glob`/`grep` у researcher | три вызова, три `isError: false` с ожидаемым содержимым | **pass** |
| 7 | Идемпотентность повторного `--apply` на копии | researcher и tester: `created 0, updated 0, removed 0, changedFiles 0`, `applied no`, sha256 патча не изменился, новый бэкап не создан | **pass** |
| 8a | Второй пресет `tester` с маской | каталог модели и `skills/list`: только `systematic-debugging`, `universal-testing` | **pass** |
| 8b | Маски двух пресетов не мешают друг другу | у tester нет `quick-research`/`universal-analysis`, у researcher нет `systematic-debugging`/`universal-testing`; после маски tester новый researcher-сеанс по-прежнему видит свои 2 | **pass** |

Скрыты и проверены на отсутствие в каталоге researcher (23 имени): `office`,
`office-docx`, `office-pptx`, `office-xlsx`, `landing-page`, `copywriting`,
`direct`, `seo-geo-engine`, `systematic-debugging`, `plan-mod` и остальные имена
из `~/.dsh/skills` (полный список — в JSON, поле `checked_absent_in_researcher`;
утечек `[]`).

## Каталог модели vs `skills/list` vs пул

| Пресет | Пул пресета (`skill-pools/<preset>`) | Каталог модели | `skills/list` | Совпадение |
|---|---|---|---|---|
| researcher (маска) | `quick-research`, `universal-analysis` | `quick-research`, `universal-analysis` | `quick-research`, `universal-analysis` | да, 2 = 2 = 2 |
| tester (маска) | `frontend-backend-link-check`, `responsive-visual-qa`, `systematic-debugging`, `universal-testing` | `systematic-debugging`, `universal-testing` | `systematic-debugging`, `universal-testing` | да, 2 = 2 |
| chief (контроль) | `quick-research`, `dispatching-parallel-agents`, `plan-mod` | пул + `office`, `office-docx`, `office-pptx`, `office-xlsx` (7) | те же 7 | да, 7 = 7 |

Порядок в каталоге модели — алфавитный (так его собирает движок), `skills/list`
отдаёт тот же набор; сравнение по множеству и по порядку дало равенство.

## Дословные доказательства

### Каталог модели researcher: до и после

До маски (прогон `/tmp/pv-full/raw-before-researcher.jsonl`, тот же живой профиль):

```
<available_skills>
- `office`: Create or edit Office files; inspect Office files and PDFs. ...
- `office-docx`: Create, read, edit, and validate Word documents (.docx).
- `office-pptx`: Create, read, edit, and validate PowerPoint presentations (.pptx).
- `office-xlsx`: Read, create, edit, and validate Excel workbooks, data, and formulas (.xlsx).
- `quick-research`: Веб-исследование для сравнений, проверки гипотез и решений.
- `universal-analysis`: Универсальный анализ сложных вопросов, аргументов, материалов и ответов ИИ. ...
</available_skills>
```

После маски (сессия `session-63416dc6-c5b4-4c09-819f-99f83e10e381`, этот стенд):

```
<available_skills>
- `quick-research`: Веб-исследование для сравнений, проверки гипотез и решений.
- `universal-analysis`: Универсальный анализ сложных вопросов, аргументов, материалов и ответов ИИ. Выявляет ошибки, допущения, причины, риски и альтернативы. Только анализ, без выполнения действий.
</available_skills>
```

### Отказ `skill("office")` у researcher (дословно, из `tool/result`)

```json
{
  "role": "tool",
  "content": [
    {
      "type": "text",
      "text": "Error: skill \"office\" is not available for model invocation"
    }
  ],
  "isError": true
}
```

Модель при этом видела только два скилла в каталоге и всё равно попробовала
вызов по прямой просьбе — отказ пришёл от инструмента, а не от схемы.

### `skills/list` (Remote) для researcher (дословно)

```json
{
  "skills": [
    {
      "name": "quick-research",
      "path": "/home/sfx/.dsh/skill-pools/researcher/quick-research/SKILL.md",
      "description": "Веб-исследование для сравнений, проверки гипотез и решений.",
      "modelInvocable": true
    },
    {
      "name": "universal-analysis",
      "path": "/home/sfx/.dsh/skill-pools/researcher/universal-analysis/SKILL.md",
      "description": "Универсальный анализ сложных вопросов, аргументов, материалов и ответов ИИ. ...",
      "modelInvocable": true
    }
  ]
}
```

### `skill("quick-research")` — тело выдано

```
<skill_content name="quick-research">
<skill_resources>
Base directory for this skill: /home/sfx/.dsh/skill-pools/researcher/quick-research
...
</skill_resources>

<skill_instructions>
# Quick Research
...
```

### `chief`: каталог и загрузка `office`

```
<available_skills>
- `dispatching-parallel-agents`: ...
- `office`: Create or edit Office files; inspect Office files and PDFs. ...
- `office-docx`: ...
- `office-pptx`: ...
- `office-xlsx`: ...
- `plan-mod`: ...
- `quick-research`: ...
</available_skills>
```

```
<skill_content name="office">
<skill_resources>
Base directory for this skill: /home/sfx/dsh/node_modules/@deepseek-ai/dsh-skill-office/assets/office
...
```

### `read` / `glob` / `grep` у researcher (после маски)

```
CALL read  {"file_path":"/tmp/ms-acc/work/hello.txt"}
RESULT isError=False: 1: hello from skill-mask acceptance stand

CALL glob  {"pattern":"**/*.txt","path":"/tmp/ms-acc/work"}
RESULT isError=False: sub/a.txt\nhello.txt

CALL grep  {"pattern":"needle","path":"/tmp/ms-acc/work"}
RESULT isError=False: Found 1 match\n\nsub/a.txt\nLine 1: alpha needle line
```

### Apply researcher (ключевые строки вывода)

```
candidates   25 (preset-pool 2, user-dsh 19, user-agents 0, host-office 4)
allow        2: quick-research, universal-analysis
deny         23
stubs        create 23, update 0, unchanged 0, remove 0
customSkillDirs before ["/home/sfx/.dsh/skill-pools/researcher"]
customSkillDirs after  ["/tmp/ms-acc/home/profiles/web/skill-masks/researcher","/home/sfx/.dsh/skill-pools/researcher"]
gate.dumpConfig        ok
gate.dumpConfigSchema  ok
created stubs 23
changed files 23
backup        /tmp/ms-acc/home/profiles/web/backups/cordis.patch.yml.bak-dshcontrol-20261130T104219652Z
sha256Before  bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0
sha256After   6adaeb262d70a5b6a18a381736495f2fa63f699b7e9ce828a99f22d2bb81bcc0
```

Заглушка (пример `skill-masks/researcher/office/SKILL.md`):

```
---
name: office
description: "Masked by dsh-control: not assigned to this preset."
disable-model-invocation: true
user-invocable: false
---
```

### Идемпотентность

Повтор researcher:

```
ops
unchanged  setPresetSkillDirs  preset researcher / skill-filesystem.config.customSkillDirs
file diff
(нет изменений: customSkillDirs уже в нужном состоянии)
created stubs 0
updated stubs 0
removed stubs 0
changed files 0
applied       no (идемпотентный повтор: ни файла, ни патча)
backup        —
sha256Before  6adaeb262d70a5b6a18a381736495f2fa63f699b7e9ce828a99f22d2bb81bcc0
sha256After   6adaeb262d70a5b6a18a381736495f2fa63f699b7e9ce828a99f22d2bb81bcc0
```

Повтор tester — те же `0/0/0`, `changedFiles 0`, `applied no`, sha
`85590a4b...` до и после; число файлов в `backups/` не изменилось (20 → 20).

## Расхождения и наблюдения

1. **`office` взят из известного списка (`origin=assumed`).** CLI не вывел
   состав host-провайдера из assets пакета, хотя в рантайме движок нашёл
   `/home/sfx/dsh/node_modules/@deepseek-ai/dsh-skill-office/assets/office` и все
   4 имени совпали. Это не дефект маски, но риск: новый `office-*` в пакете не
   получит заглушку, пока CLI не начнёт читать assets (или пока список не
   обновят).
2. **Копия профиля ломает относительный симлинк `dsh-taskkeeper`.** В
   `node_modules` копии ссылка `../../../../work/code/dsh-recovery` после
   переноса указывает внутрь `/tmp/ms-acc/work/...`, boot пишет
   `skipping profile bundle "dsh-taskkeeper"`. Это верхнеуровневый бандл, не
   маска и не каталог скиллов; на выводы не влияет. В прошлом spike симлинк
   чинили на абсолютный.
3. **Один `session/prompt mode=queue` не запустил ход.** На уже завершённой
   сессии `session-c58451ae...` повторный prompt вернул `accepted: true`, но
   новых событий и `turn/end` не появилось; тот же prompt с `mode=steer`
   выполнил ход 2 сразу. К маске отношения не имеет (все проверки каталога
   повторены на свежих сессиях), но в отчёте фиксирую как наблюдение по
   harness, а не как дефект `mask skills`.
4. **HMR применил вторую маску без рестарта.** После `--apply` для tester
   новый tester-сеанс сразу увидел свои 2 скилла, новый researcher-сеанс — свои
   2. Отдельно проверять in-flight ход во время `--apply` не стал (см. ниже).

## Что не проверено

- Отрисовка `/`-меню в браузере: `skills/list` вызван по RPC, GUI не открывался.
  Remote — тот же источник, что использует клиент (`dsh-client-ui-skill`).
- Пресеты `coder` и `analyst`: маска для них не применялась.
- Поведение при изменении набора `office-*` в пакете (см. риск `assumed`).
- HMR-замена пресета в момент выполняющегося хода (маска tester применена на
  работающем инстансе, но in-flight ход не гонялся).
- Повторный `--apply` на живом `~/.dsh` — сознательно не проверялся, только на
  копии.
- Автотесты пакета (`node --test`) в рамках этой приёмки не запускались: предмет
  проверки — живое поведение, а не юнит-слой.

## Артефакты

- [`evidence/skill-mask-acceptance-2026-11-30.json`](../evidence/skill-mask-acceptance-2026-11-30.json) — машиночитаемый журнал (каталоги, `skills/list`, отказ, идемпотентность, sha256).
- Этот файл: [`docs/skill-mask-acceptance.md`](skill-mask-acceptance.md).
- Стенд и сырые логи: `/tmp/ms-acc/` (`plan-researcher.txt`, `apply-researcher.txt`, `apply-researcher-repeat.txt`, `plan-tester.txt`, `apply-tester.txt`, `apply-tester-repeat.txt`, `raw-*.jsonl`, `skills-list-*.json`, `checks.json`, `verbatim.json`).

## Границы соблюдены

- Живой `~/.dsh` только читался; `~/.dsh/profiles/web` не изменялся.
- `sha256 ~/.dsh/profiles/web/cordis.patch.yml` до и после:
  `bf869a6f68f5ab27381ad4d01e549e23bda95fb3276a8671e2f6390d1cfce5b0`
  (совпал; проверено после всех прогонов).
- `dsh.service` не трогался; инстанс приёмки — отдельный процесс на
  `127.0.0.1:18085`, после проверок остановлен.
- Все записи (копия профиля, заглушки, бэкапы, сессии, логи) — под `/tmp/ms-acc/`.
- В артефактах нет токенов и секретов: cookie/URL-токен стенда не сохранялись.
