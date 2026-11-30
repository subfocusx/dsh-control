# Остаток маски: секция `## MCP resource servers` в системном промпте

Шов есть: это waterfall-событие `system-prompt/assemble` —
`@deepseek-ai/dsh-system-prompt/src/index.ts:31` (`this: Scoped<SystemPrompt>, assembly: PromptPresentation, context: AssembleContext, next: () => Promise<PromptPresentation>`),
диспатчится через `ctx.waterfall(scopeTarget(this, scope), …)` там же на `:684`
аргументами приходят `assembly.sections[].name` и `context: { scope?: ScopeKey, signal?: AbortSignal }` (`:42–50`).
Слушатель, зарегистрированный через `agent.ctx.on()`, несёт тег скоупа агента, а `scopeTarget`
(`@deepseek-ai/dsh-scope/src/index.ts:170`) допускает его только к сборке своего скоупа и потомков —
поэтому фильтр включается ровно у маскированных агентов (и их субагентов), глобальная сборка не задета.

Что именно фильтруется: секция MCP-**ресурсов** (`dsh-mcp-resources/src/index.ts:63`, текст `:68–70`, имя
`mcp-resource-servers`) и литеральные инструкции серверов (`dsh-mcp-client/src/server-context.ts:35`,
имя `mcp:<server>`); отбор только по имени секции — чужая секция, где просто упомянут MCP, остаётся.
Свойства «инструменты скрыты, а текст приглашает их вызвать» у маскированного агента больше нет.

Риск: waterfall — кооперативный (cookbook `extension-cookbook.md:102` предупреждает, что возвращённая
сборка авторитетна). Мы не подменяем сборку, а копируем её без MCP-секций: `tools`, `contexts`,
`variables` и PTC/structured-output вклад не трогаются, `complete`-секция восстанавливается после
waterfall самим `assemble`. Отказ фильтра логируется и возвращает сборку как есть. Хрупкость только
одна: переименование секции в апстриме превращает фильтр в no-op (текст вернётся), а не в поломку.

Проверено: `plugin/test/prompt.test.ts` (моки) и прогон на настоящих `SystemPrompt` + `createScope`
из `/home/sfx/dsh/node_modules/@deepseek-ai/`: у маскированного скоупа секции нет, у соседнего и у
глобальной сборки — есть, у субагентского скоупа — наследуется отсутствие, повторная сборка идемпотентна.
Цифра: в живую приёмку секция стоила +231 символ; в локальном воспроизведении (5 серверов + инструкции
одного сервера) удаляется 253 символа.

Альтернатива, которую отклонили: теневой `ctx.systemPrompt.section()` со скоупной тенью (cookbook `:112`)
работает для `mcp-resource-servers`, но не закрывает `mcp:<server>` — имена серверов заранее неизвестны.
