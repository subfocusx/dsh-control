# dsh-control-panel

`Capabilities` section for the DSH Web GUI: one editor that changes one preset
at a time, and one read-only table that shows, for every preset, what the
configuration declares and what the last real measurement saw.

The section is registered from the client bundle at `settings.section`, id
`capabilities`, order `30` — right after `Agent presets` (`order: 20`). The label
is `Capabilities` in English and `Возможности` in Russian.

## What the screen shows

| Preset | Tools | Skills | MCP |
| --- | --- | --- | --- |
| `researcher` | measured number, "Измерено · date", plus the declared tool rows | measured skill count plus the declared pool | one of the four agreed states, plus a compact `Настроить` link into the editor |

Rules the screen keeps:

- **declared and measured never mix.** A measured number is always labelled
  `Измерено` / `Measured` and always carries the date of the measurement; without
  a measurement the cell says `Нет замера` / `No measurement`, and the declared
  value sits beside it under `Конфигурация` / `Configuration`;
- **no model column.** A preset's model is not a preset field in the engine — it
  lives in `agentOptions` of `tool-subagent` rows — so it is not part of this
  overview;
- **MCP states** are `Скрыт политикой пресета` (only when the preset's
  `tool-visibility` policy denies `$mcp`), `Выключен глобально` (every declared
  server is switched off), `Доступен` (a measurement actually saw MCP tools) and
  `Не проверено` (anything else). Long lists are one tap away in `<details>`, and
  the state word is never truncated;
- **a row stays a row.** The only per-row action is a compact `Настроить` link
  (~89 px per row at 700 px) that opens the editor on that preset; the table
  carries no selectors, no plan and no diff;
- **the table never writes.** `Обзор` runs `dsh-control check --format json` and
  renders the answer; the only write path is the editor, and it is one endpoint
  behind a confirmation (`dshControl/applyEdit`).

## Data path

```
client/client.js  ──POST /api/dshControl/overview──▶  src/remote.ts
                                                          │ src/cli-bridge.ts
                                                          ▼
                                            node <repo>/src/cli.ts check --format json
                                                          │
                                            src/view.ts  ──▶ screen model
```

- `src/cli-bridge.ts` spawns the CLI with an argv array (no shell), enforces a
  30 s timeout, and allows exactly one command: `check`. A non-zero exit, a
  timeout or unparsable JSON is an error carrying the code, the CLI's stderr and
  the command that ran — never an empty success;
- the CLI path comes from `DSH_CONTROL_CLI`, else `<repo>/src/cli.ts` next to
  this package; a missing CLI is a named error, not an empty table;
- `src/view.ts` is a pure mapper from the report to the screen model, including
  the only verdict the panel draws (`mcpAvailability`);
- the journal is `evidence/measured-latest.json` by default; a preset the journal
  does not mention is `Нет замера`, never `0`.

### Почему клиент не зовёт `ctx.remote.dshControl`

Типизированный клиентский namespace существует только у пакетов, чья сборка
сгенерировала typert-артефакт (`lib/typert.remote-client.js` с
`createTypertRemoteInfo(...)`), — его собирает бандл `api-remotes` и монтирует
через `ctx.remote.$mount(contribution)`. У этого пакета сборки нет (и новых
зависимостей быть не должно: артефакт тянет `zod` в браузерный бандл), поэтому
`ctx.remote.dshControl` не существует вовсе.

Вместо него клиент использует сам примитив Connection —
`ctx.get('connection').rpc.call(channel, endpoint, payload)`: тот же конверт, что шлют
смонтированные namespace'ы, на тот же канал `/api`. Транспорт берётся лениво (а не
через `inject`), чтобы отсутствующий `connection` давал видимую ошибку, а не
исчезнувший раздел:

```js
ctx.get('connection').rpc.call('/api', 'dshControl/overview', { args: {} })
// -> { ok: true, value: { ok: true, value: <screen model> } }
```

Вызов обёрнут в бюджет: 10 с без ответа дают состояние ошибки с кодом
`remote-timeout` («Хост не ответил…»), отсутствие транспорта — `remote-unavailable`,
исключение транспорта — `remote-failed`, ошибка самого endpoint'а сохраняет свой
код (`cli-exit`, `cli-not-found`, `invalid-report`, …). Раздел никогда не остаётся
на «Загрузка…»: это проверяет `test/client-state.test.ts` на промис, который
не резолвится.

## `dshControl/plan`: endpoint without a screen

The host still answers `dshControl/plan` (a read-only plan document for one
`(preset, action, value)`), because it is the same narrow CLI path the editor
describes a batch with, and because its refusal rules are worth keeping tested:
the action whitelist lives in `src/cli-bridge.ts` (`PLAN_ACTIONS`), and any write
flag (`--apply`, `--i-know`, `--force`, `--write`, `--commit`, `--yes`) in any of
the three fields is refused with `write-forbidden` **before** a process starts.

The page does not call it any more: the plan a reader needs is the editor's own
diff (`dshControl/edit`), next to the switches that produce it, not a second
textual plan with its own selectors. Nothing in the UI renders a plan document
now — `panel/test/editor.test.ts` pins that absence, so the old block cannot
creep back.

## Редактор пресета: `dshControl/edit` и `dshControl/applyEdit`

Раздел умеет два вида. **`Настроить` — вид по умолчанию**: открыв раздел, читатель
попадает в редактор, а не в справку. `Обзор` — таблица «что доступно и что замерено»,
и только она: ни селекторов, ни плана, ни диффа в ней нет. Переключатель вида —
`[data-action=view-overview|view-edit]`; выбранный вид и выбранный пресет живут в
состоянии секции (`chief` по умолчанию) и переживают переход между видами, а после
перезагрузки страницы снова открывается редактор.

Ссылка `Настроить` в строке таблицы — дверь в редактор: она переключает вид,
подставляет пресет этой строки, сбрасывает пачку (новый пресет — новые факты) и
прокручивает редактор в вид. Ничего не пишется: пачка пуста, `dshControl/edit`
не зовётся вовсе.

Экран — форма над одной пачкой, а не набор отдельных действий:

* **MCP**: мастер-тумблер «MCP доступен» и, поскольку политика умеет маскировать один
  сервер по префиксу имени инструмента (`mcp__<server>__*`, проверено в
  `plugin/test/per-server.test.ts`), раскрывающийся список серверов с отдельными
  тумблерами. Семантика одна: тумблер означает «сервер доходит до модели». Мастер
  включён — все серверы, которых нет в `deny`, стоят включёнными, и выключение пишет
  `mcp__<server>__*`; мастер выключен — серверные тумблеры неактивны с подписью-причиной
  «сначала включи MCP целиком». Подписи строк — по факту: `доступен`, `скрыт вами`
  (только этот сервер), `выключен в mcp-manager` (сервер выключен глобально, тумблер
  заблокирован).
* **Скиллы**: весь каталог пресета из `check` (`skills.catalog`, состояние `enabled` /
  `masked` / `unavailable`). Сортировка: включённые, затем изменённые, затем скрытые
  маской, затем недоступные (внутри — по имени). В заголовке счётчик
  `Скиллы · включено 2 из 25`, чипы `Включённые | Все | Скрытые` с числами (по умолчанию
  «Включённые») и поиск по всему каталогу: поиск — вопрос ко всему списку, поэтому он
  игнорирует чип. Включённый тумблер зелёный, выключенный нейтральный, недоступный
  приглушён с подписью причины — так же, как мастер-тумблер MCP.
* Изменённые строки подсвечены (`[data-changed=true]`), сводка «будет включено / будет
  выключено» и `Применить изменения` (неактивная, пока разницы нет) живут в
  **закреплённой** нижней панели (`[data-edit-footer=summary]`, `position: sticky`) —
  после первого же переключения их видно, не прокручивая длинный список.
* Каждое переключение тумблера пересчитывает план (`dshControl/edit`, только чтение,
  с дебаунсом и токеном против устаревших ответов), поэтому раскрывашка «что запишется»
  показывает ту пачку, которая собрана сейчас; поиск и чипы план не пересчитывают.
* Бейдж раздела честный: в `Обзор` — `Read-only`, в `Настроить` — `Запись в профиль`,
  и у каждого вида свой подзаголовок.
* Применение: подтверждение с перечнем и предупреждением о резервной копии, затем
  `applyEdit`, затем результат (`changed`, путь бэкапа, sha до/после, кнопка
  «Скопировать команду отката»). Ошибка рисуется тем же блоком диагностики, а тумблеры
  возвращаются к фактическому состоянию, а не остаются «как хотелось».
* Текстовый дифф — раскрывашка «показать, что запишется» под тумблерами.

Оба метода принимают строки (`preset`, `mcp`, `servers`, `skills`), потому что шлюз
typert не принимает объектные параметры; `servers`/`skills` — это `name=on,name2=off`.
`edit` строит argv без `--apply` вообще; `applyEdit` добавляет `--apply` и `--i-know`,
потому что живой профиль защищён копийным гейтом именно от таких вызывающих.

## Раскладка

Режим раскладки зависит от ширины **самого раздела**, а не окна: модалка Settings
узкая даже на широком десктопе, поэтому оконный брейкпоинт включал карточки там,
где места хватало.

- обёртка `.dcp-body` объявляет `container-type: inline-size`, и карточные правила
  лежат в `@container (max-width: 520px)`;
- тот же набор правил повторён под атрибутом `[data-layout="cards"]`: ширина
  обёртки измеряется `ResizeObserver` (или `resize` окна как запасной путь) и
  пишется в `data-layout="table|cards"`, так что карточки включаются и в браузере
  без контейнерных запросов, и в тестах без DOM;
- в табличном режиме `thead` на месте, числовые колонки с `tabular-nums`,
  вторичные строки — мелким шрифтом под числом; обрезки нет вообще (`text-overflow`
  в стилях не осталось): тексты сокращены до `Измерено 30.11 14:41 UTC`,
  `4 строк · 14 626 токенов`, `видно 2 · пул 2 · хост 0`, полная дата лежит в
  `title`. Колонки 20/30/26/24, все строки одной высоты (89 px), пять пресетов
  занимают 471 px по высоте. `Policy entries` и `Servers switched off` остаются
  свёрнутыми `<details>`, в свёрнутом виде показывают количество, а полный список
  — в раскрывашке и в `title`;
- в карточном режиме каждая строка таблицы становится карточкой: рамка, скругление,
  заголовок (имя пресета, под ним id мелким), затем ровно три строки
  «подпись — значение» (`Tools`, `Skills`, `MCP`), подписи берутся из явных
  элементов `.dcp-label` (и дублируются в `data-label`), `thead` скрыт;
  вторичные строки в карточках переносятся (`white-space: normal`), фиксированная
  высота строк снята (`height: auto`), поэтому карточка растёт по содержимому.

Как проверить, что страница несёт текущий клиент (в консоли GUI): номер ревизии
берётся из URL бандла — `performance.getEntriesByType('resource').filter(r =>
r.name.includes('control-panel')).map(r => r.name.match(/rev=([0-9a-f]+)/)[1])`;
должен совпасть с `rev` строки `dsh-control-panel` в boot-графе (`__DSH_BOOT__.entries`).
Ревизия считается не по содержимому, а по метаданным файла
(`sha1(mtimeMs|ctimeMs|size)`, `artifactRevision` в `@deepseek-ai/dsh-client-modules`),
поэтому «файл изменился, а `rev` тот же» невозможно при обычной записи, а вот старую
страницу с закешированным `&rev=` браузер может держать неограниченно: бандлы отдаются с
`cache-control: public, max-age=31536000, immutable`, а HTML оболочки — вообще без
`cache-control`. Отсюда правило: если после правки панели интерфейс выглядит прежним,
сначала жёсткое обновление (`Ctrl+Shift+R`), и только потом искать причину в сервисе.

Живой GUI (headless Chromium, чистая страница, настоящий cookie и настоящие клики):

- редактор по умолчанию, локаль профиля `en` — `screenshots/live-editor-en-700.png`
  (тумблеры, чипы, закреплённая панель, `EDITS THE PROFILE`) и
  `screenshots/live-editor-en-390.png` (390 px, горизонтальной прокрутки нет);
- тот же редактор после клика `Configure` в строке `researcher` —
  `screenshots/live-editor-en-from-row-700.png`: вид переключился, пресет подставился,
  редактор прокручен в вид;
- `Обзор` — `screenshots/live-overview-en-700.png` и `live-overview-en-390.png`:
  таблица без блока плана, в каждой строке одна дверь `Configure`;
- локаль `ru` — `screenshots/live-editor-ru-700.png`, `live-editor-ru-390.png`,
  `live-overview-ru-700.png`: `Обзор | Настроить`, `ЗАПИСЬ В ПРОФИЛЬ`,
  `Скиллы · включено 3 из 21` (снято обвязкой — тот же бандл, тот же CSS, словарь `ru`;
  профиль живёт в `en`, и менять его ради снимка нельзя).

Применение в работе — `screenshots/applying-write-{ru,en}-{700,390}.png`,
`applying-gate-{ru,en}-{700,390}.png` и `busy-footer-{ru,en}-{700,390}.png`:
в закреплённой панели строка этапа («Записываю патч…», затем «Проверяю схему
(попытка 2 из 3)») со **своими** секундами этапа («этот этап: 4 с») и общим
временем, сводка двумя строками («будет включено: MCP» / «будет выключено: —»),
все тумблеры `disabled` (10 из 10), горизонтальной прокрутки нет. В нижней
панели ровно одна кнопка — «Записываю…», неактивная: `Отмена` в состоянии
записи отсутствует, потому что отменять нечего (процесс уже пошёл), а неактивная
кнопка «Отмена» читалась бы как «я всё ещё могу это остановить». Слова этапа — из
настоящего прогона на копии профиля (`ApplyRegistry` поверх stderr CLI:
`starting` → `gate-config 1/3` → `gate-schema 1/3…3/3` дважды → `verify`, 58 с).
Снято обвязкой с подставленным транспортом.

После отказа `screenshots/refused-batch-kept-{ru,en}-700.png`: блок ошибки,
пачка цела (`MCP` в «будет включено», `aria-checked=true`, `data-changed=true`),
кнопка применения снова активна, `Отмена` вернулась.

`Отмена` в спокойном состоянии оставлена: она сбрасывает **невыполненную** пачку
(вернуть тумблеры к фактам) и не может отменить идущую запись — во время записи её
просто нет. Проверено в живом GUI: `screenshots/live-footer-staged-en-700.png`
(пачка набрана: «Apply changes» активна, «Cancel» есть) и замер после нажатия
«Cancel»: кнопок снова одна, `cancel: false`, профиль не тронут.

Края — `screenshots/unknown-result-{ru,en}-700.png` (процесс убит по таймауту:
«Результат неизвестен: timeout», `Повторить` нет, есть «Прочитать профиль заново»
и команда для терминала) и `unverified-{ru,en}-700.png` («Записано, но не
подтверждено», причина от `verifyWritten`, команда отката, `Повторить` нет).

Неудачное применение — `screenshots/failed-apply-ru-700.png`,
`failed-apply-ru-390.png`, `failed-apply-en-700.png`, `failed-apply-en-390.png`:
выбран `analyst`, MCP включён, нажато «Применить изменения», транспорт ответил
отказом гейта. Тумблеры и сводка остались как были (`MCP` в списке «будет включено»),
блок ошибки показывает код `gate-engine-quiet`, причину от движка, ту же команду для
терминала, `Повторить`, `Скопировать команду` и `Скрыть`; блок целиком в виде на
обеих ширинах. Снято обвязкой (тот же бандл, тот же CSS, словарь `ru`/`en`,
подставленный ответ транспорта), профиль в снимке не участвует.

Шов закреплённой панели — `screenshots/footer-seam-en-700.png` и
`footer-seam-en-390.png` (живой GUI): список скиллов прокручен в конец, последняя
строка видна полностью, панель непрозрачна (`rgb(255,255,255)`), с линией сверху и
внутренними отступами; замеры в README-разделе «Проверки».

Скриншоты одной и той же модели при ширине контейнера ~700 px и ~380 px:
`panel/screenshots/capabilities-700.png`, `panel/screenshots/capabilities-380.png`
(сняты headless Chromium из обвязки, которая поднимает `client/client.js` с мини-React
и фейковым транспортом; страница-обвязка не входит в пакет).

## Применение в работе: этапы вместо крутилки

Применение — это не мгновенная операция: гейт запускает движок дважды, каждый
вызов может повторяться, и только потом идёт запись и перечитывание. На живом
профиле это 20–60 с (замер: 110 с, когда схема ответила только с третьей попытки).

- CLI называет этапы в stderr: `stage: writing`, `stage: gate-config k/n`,
  `stage: gate-schema k/n`, `stage: verify`.
- Мост панели отдаёт каждую строку stderr как есть (`onStderrLine`), хост хранит
  её в `ApplyRegistry` (`panel/src/apply-job.ts`), клиент опрашивает
  `dshControl/applyProgress` раз в 0,7 с и рисует строку этапа в закреплённой
  панели: «Записываю патч…», «Проверяю схему (попытка 2 из 3)», «Проверяю, что
  записалось…» плюс прошедшие секунды.
- Пока идёт запись, кнопка неактивна (`data-busy=true`), все тумблеры `disabled`,
  сводка остаётся на месте, `Отмена` исчезает совсем. Второе нажатие невозможно: клиент не отправляет
  запрос, а хост всё равно отказывает второму применению (`apply-busy`) — слот
  один, потому что писатель у профиля один.
- Процесс, убитый по таймауту (300 с), — отдельное состояние «результат
  неизвестен»: ни `Повторить`, ни откат вслепую, только «Прочитать профиль
  заново» и команда для терминала.
- `DSH_CONTROL_TARGET_COPY=<dir>` в окружении хоста направляет применение в копию
  профиля: репетиция на копии не касается живого профиля.

Перезагрузка хостовой половины без рестарта сервиса: `pluginManager/setBundleEnabled`
(выключить и включить бандл). Хост читает исходники плагина при перезагрузке, так
что правка `panel/src/*.ts` подхватывается этим же вызовом. Ошибка в исходнике
(например, импорт несуществующего имени) снимает весь endpoint `dshControl/*` и
выглядит в GUI как `transport failure … HTTP 404` — поэтому есть тест
`panel/test/remote-imports.test.ts`, который сверяет импорты `remote.ts` с
экспортами соседних модулей.

## Files

| Path | Role |
| --- | --- |
| `src/remote.ts` | host half: `DshControlService` (`@Remote('overview')`, `@Remote('plan')`) |
| `src/cli-bridge.ts` | the only process the panel starts |
| `src/view.ts` | report → screen model mapper |
| `client/client.js` | browser bundle: settings section, locales, markup |
| `client/index.js` | Node-side entry re-exporting the same markup functions |
| `cordis.patch.yml` | one loader row (`dsh-control-panel`) |

`@Remote('overview')` is applied programmatically in `src/remote.ts`
(`markRemoteEndpoint`) instead of by decorator syntax: the package has no build
step and Node strips types but does not implement decorators. The call is the
protocol's own decorator with a standard method-decorator context, so the marker
is identical to the one the shipped packages produce.

## Как проверять после установки

Установка и активация в профиль — отдельный шаг; этот раздел описывает, что
смотреть, когда пакет уже стоит в профиле и сервис поднят.

1. **Раздел на месте.** Откройте Settings (шестерёнка у аккаунта в сайдбаре).
   В списке разделов `Capabilities` / «Возможности» стоит **сразу после
   `Agent presets`**, не в конце списка: это `order: 30` против `order: 20` у
   пресетов. При активной русской локали подпись в навигации — «Возможности»,
   заголовок раздела — тоже «Возможности», под ним строка «Обзор конфигурации и
   последних замеров» и бейдж `Read-only`.
2. **Таблица.** Четыре колонки: `Пресет | Инструменты | Скиллы | MCP`, пять
   строк (`researcher`, `coder`, `analyst`, `tester`, `chief`). У каждого
   измеренного числа — пометка «Измерено» и дата замера; рядом строка
   «Конфигурация: …» с объявленным значением из конфига.
3. **Адаптив.** Сузьте окно (или панель DevTools) до ширины меньше 560 px:
   заголовок таблицы исчезает, каждая строка превращается в вертикальную
   карточку, а подписи колонок (`Пресет`, `Инструменты`, `Скиллы`, `MCP`)
   встают слева от значений. Горизонтального скролла и обрезанных подписей
   состояний быть не должно: длинные списки (политика, выключенные серверы)
   раскрываются в `<details>`, а слово состояния целиком видно всегда.
4. **Состояние «нет замера».** Уберите журнал (`mv evidence/measured-latest.json
   /tmp/`) и перезагрузите раздел кнопкой «Повторить» или перезаходом в Settings:
   в ячейках инструментов и скиллов появится «Нет замера» (по два на строку), а
   не нули; в MCP — «Не проверено». Верните файл на место — числа вернутся.
5. **Состояние «ошибка».** Сломайте путь к CLI: запустите хост с
   `DSH_CONTROL_CLI=/nonexistent/cli.ts` (или уберите `src/cli.ts` из
   репозитория). Вместо таблицы должен появиться блок диагностики: `Проверка не
   удалась: cli-not-found`, текст ошибки, `Команда: …` и кнопка «Повторить».
   Пустой таблицы при ошибке быть не должно.
6. **HMR.** Поменяйте любой видимый текст в `client/client.js` (например,
   строку `subtitle` в `UI_ru`) и дождитесь перезагрузки бандла: раздел
   обновляется **без перезагрузки страницы** — за это отвечает поллинг
   артефакта (500 мс) плюс SSE. Если текст не обновился, перезагрузите страницу
   один раз и проверьте снова; если и после этого старое — скажите об этом в
   отчёте: значит, HMR не подхватил бандл, и нужна перезагрузка страницы.

## Как применять изменения host-части без рестарта сервиса

`dsh-hmr` в профиле включён базовым бандлом с `root: []`, то есть **правка файлов
пакета сама по себе ничего не перезагружает**: `touch panel/src/remote.ts` не меняет
ни `rev` клиентского графа, ни ответ Remote. Но README `@deepseek-ai/dsh-hmr`
фиксирует рабочее правило: *«Profile recompositions run by HMR's profile watches
and by Plugin Manager also replace plugins whose loaded files below the profile
directory changed on disk. This covers installed packages below `node_modules` and
the targets of linked packages»*. Значит нужен не файловый сторож, а
**перекомпозиция профиля**, и её даёт Plugin Manager.

Проверенный цикл (сервис не перезапускается, `MainPID` не меняется):

1. внести правку в `panel/src/**`;
2. через RPC Plugin Manager пересобрать слой бандла: `pluginManager/setBundleEnabled`
   с `{name: "dsh-control-panel", enabled: false}`, затем `{..., enabled: true}`.
   Оба вызова отвечают `application: "applied"`. `dependencies` и
   `dsh.profile.bundles` в профиле после пары возвращаются к прежнему содержимому
   (тот же sha `package.json`), `cordis.patch.yml` не меняется вовсе;
3. проверить результат вызовом Remote: `POST /api/dshControl/overview` с
   `{"type":"client-request","rpcId":"<uuid>","method":"dshControl/overview","payload":{"args":{}}}`,
   а для плана — `POST /api/dshControl/plan` с
   `{"args":{"preset":"chief","action":"mcp-hidden","value":""}}`.

Точечная альтернатива — `pluginManager/setPluginEnabled` с `entryId` из
`pluginManager/listPlugins` (для этого пакета `include:dsh-control-panel`): она
перезагружает ровно одну запись (`reload([patchId])`), но оставляет в живом
`cordis.patch.yml` строку `- id: dsh-control-panel` с `disabled: false`.

Чего этот цикл **не** исправляет: сигнатуру `@Remote`. Её читает сам typert-шлюз из
JS-функции, поэтому объектный параметр, дефолт или rest дают
`gateway/signature-invalid` уже после монтирования. От этого есть офлайн-тест
`test/remote-signature.test.ts`: он разбирает исходник так же, как шлюз разбирает
runtime-функцию, и падает в обычном `node --test`, не доходя до живого Host.

## Tests

```
node --test            # from this directory
```
