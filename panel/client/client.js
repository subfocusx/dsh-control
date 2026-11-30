// dsh-control-panel — browser half (client plugin bundle).
//
// Loaded by dsh-client-modules and executed through the shell's lazy-CJS module
// table (`window.__ModuleLoader__.load`). The factory body is plain CJS with
// `require()` resolved against that table; `react` is a platform seed, so
// `require("react")` returns the shell's own instance.
//
// Why everything sits in this one file: the module table has no relative
// specifiers (`require("./x.js")` is not a seed word and not a graph row, so it
// throws), and the HMR path reloads exactly this artifact. A sibling module
// therefore cannot be required by the browser bundle; `client/index.js` is the
// Node-side entry that re-exports the same functions for the markup test.
//
// The section is read-only by construction: it renders a model the Host built
// from `dsh-control check`, and it has no write path at all.
;(function (root) {
  'use strict';

  /** Locale namespace owned by this plugin. */
  var NS = 'dsh-control-panel';
  var API_CHANNEL = '/api';
  var OVERVIEW_ENDPOINT = 'dshControl/overview';
  var PLAN_ENDPOINT = 'dshControl/plan';
  var OVERVIEW_TIMEOUT_MS = 10000;
  /** Container width (px) below which the table becomes cards. */
  var CARD_BREAKPOINT_PX = 520;
  /** Settings section id; the Host sorts sections by `order`. */
  var SECTION_ID = 'capabilities';
  /** Right after "Agent presets" (order 20). */
  var SECTION_ORDER = 30;

  var UI_en = {
    nav: 'Capabilities',
    title: 'Capabilities',
    subtitle: 'Configuration overview and the latest measurements',
    readOnly: 'Read-only',
    colPreset: 'Preset',
    colTools: 'Tools',
    colSkills: 'Skills',
    colMcp: 'MCP',
    measured: 'Measured',
    notMeasured: 'No measurement',
    declared: 'Configuration',
    declaredToolRows: '{n} rows',
    declaredSkills: 'visible {assigned} · pool {pool} · host {host}',
    policyHidden: 'Hidden by policy',
    policyHiddenFull: 'Hidden by the preset policy',
    disabledGlobally: 'Disabled globally',
    available: 'Available',
    unverified: 'Unverified',
    policyRaw: 'Policy entries: {raw}',
    policyRawCount: 'Policy entries: {n}',
    serversOff: 'Servers switched off: {names}',
    serversOffCount: 'Servers off: {n}',
    loading: 'Loading…',
    empty: 'No presets reported.',
    errorTitle: 'The check failed',
    errorCommand: 'Command',
    errorStderr: 'Diagnostics',
    retry: 'Retry',
    measuredOn: 'Measured {date}',
    tokens: '{n} tokens',
    source: 'Source: {kind} on {host}',
    actions: 'Plan',
    planOpen: 'Plan…',
    planOpenHint: 'Plan: {action} for {preset}',
    planPresetLabel: 'preset',
    planActionLabel: 'action',
    planValueLabel: 'value',
    planValueDir: 'directory with skills',
    planBuild: 'Build the plan',
    planIdleTitle: 'Plan of changes',
    planIdleHint: 'pick a preset and an action — the plan shows the diff and writes nothing',
    planMcpHide: 'Plan: close access',
    planMcpShow: 'Plan: open access',
    planCatalog: 'Plan: catalogue',
    planGrant: 'Plan: give',
    planRevoke: 'Plan: take away',
    skillName: 'skill name',
    planTitle: 'Plan: {action} for {preset}',
    planNoChanges: 'No changes',
    planLoading: 'Building the plan…',
    planDiff: 'Patch diff',
    planNotes: 'Notes',
    planWarnings: 'Warnings',
    planChanges: 'What changes',
    planDisk: 'Will appear on disk',
    planDiskNone: 'nothing — only the patch changes',
    planDiskPatch: 'patch lines: {n} (+{add} \u2212{del})',
    planApply: 'Apply',
    planApplyOff: 'applying arrives on the next step',
    planCopy: 'Copy command',
    planCopied: 'Command copied',
    planExpand: 'expand',
    planCollapse: 'collapse',
    planValueRequired: 'Enter a skill name first',
    planReadOnly: 'Plan only',
    planActionMcpHidden: 'close MCP',
    planActionMcpAvailable: 'open MCP',
    planActionSkillGrant: 'give a skill',
    planActionSkillRevoke: 'take a skill away',
    planActionSkillCatalog: 'add a catalogue'
  };

  var UI_ru = {
    nav: 'Возможности',
    title: 'Возможности',
    subtitle: 'Обзор конфигурации и последних замеров',
    readOnly: 'Read-only',
    colPreset: 'Пресет',
    colTools: 'Инструменты',
    colSkills: 'Скиллы',
    colMcp: 'MCP',
    measured: 'Измерено',
    notMeasured: 'Нет замера',
    declared: 'Конфигурация',
    declaredToolRows: '{n} строк',
    declaredSkills: 'видно {assigned} · пул {pool} · хост {host}',
    policyHidden: 'Скрыт политикой',
    policyHiddenFull: 'Скрыт политикой пресета',
    disabledGlobally: 'Выключен глобально',
    available: 'Доступен',
    unverified: 'Не проверено',
    policyRaw: 'Записи политики: {raw}',
    policyRawCount: 'Записи политики: {n}',
    serversOff: 'Выключенные серверы: {names}',
    serversOffCount: 'Выключено серверов: {n}',
    loading: 'Загрузка…',
    empty: 'Пресеты не найдены.',
    errorTitle: 'Проверка не удалась',
    errorCommand: 'Команда',
    errorStderr: 'Диагностика',
    retry: 'Повторить',
    measuredOn: 'Измерено {date}',
    tokens: '{n} токенов',
    source: 'Источник: {kind} на {host}',
    actions: 'План',
    planOpen: 'План…',
    planOpenHint: 'План: {action} для {preset}',
    planPresetLabel: 'пресет',
    planActionLabel: 'действие',
    planValueLabel: 'значение',
    planValueDir: 'каталог со скиллами',
    planBuild: 'Построить план',
    planIdleTitle: 'План изменений',
    planIdleHint: 'выбери пресет и действие — план покажет дифф, ничего не записывая',
    planMcpHide: 'План: закрыть доступ',
    planMcpShow: 'План: открыть доступ',
    planCatalog: 'План: каталог',
    planGrant: 'План: дать',
    planRevoke: 'План: отобрать',
    skillName: 'имя скилла',
    planTitle: 'План: {action} для {preset}',
    planNoChanges: 'Изменений нет',
    planLoading: 'Строю план…',
    planDiff: 'Дифф патча',
    planNotes: 'Примечания',
    planWarnings: 'Предупреждения',
    planChanges: 'Что изменится',
    planDisk: 'На диске появится',
    planDiskNone: 'ничего — меняется только патч',
    planDiskPatch: 'строк патча: {n} (+{add} \u2212{del})',
    planApply: 'Применить',
    planApplyOff: 'применение появится на следующем шаге',
    planCopy: 'Скопировать команду',
    planCopied: 'Команда скопирована',
    planExpand: 'раскрыть',
    planCollapse: 'свернуть',
    planValueRequired: 'Сначала введите имя скилла',
    planReadOnly: 'Только план',
    planActionMcpHidden: 'закрыть MCP',
    planActionMcpAvailable: 'открыть MCP',
    planActionSkillGrant: 'дать скилл',
    planActionSkillRevoke: 'отобрать скилл',
    planActionSkillCatalog: 'добавить каталог'
  };

  /** Dictionary for one active locale id; anything non-Russian reads English. */
  function textsFor(localeId) {
    var id = typeof localeId === 'string' ? localeId.toLowerCase() : '';
    return id.indexOf('ru') === 0 ? UI_ru : UI_en;
  }

  /** Tiny `{name}` template fill, so dictionaries stay plain data. */
  function fill(template, values) {
    return String(template).replace(/\{(\w+)\}/g, function (match, key) {
      var value = values[key];
      return value === undefined || value === null ? match : String(value);
    });
  }

  /** ISO timestamp → `YYYY-MM-DD HH:MM UTC`; an unparsable value is shown as it is. */
  function formatDate(iso) {
    if (typeof iso !== 'string' || iso.length === 0) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return iso;
    var text = date.toISOString().slice(0, 16).replace('T', ' ');
    return text + ' UTC';
  }

  /** ISO timestamp → `DD.MM HH:MM UTC`, the short form the dense table uses. */
  function formatDateShort(iso) {
    if (typeof iso !== 'string' || iso.length === 0) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return iso;
    var text = date.toISOString();
    return text.slice(8, 10) + '.' + text.slice(5, 7) + ' ' + text.slice(11, 16) + ' UTC';
  }

  /** `14626` → `14 626`, so a five-digit token count stays readable in one line. */
  function groupDigits(value) {
    return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  /**
   * Which state word the MCP cell may show.
   *
   * Precedence: a policy that the configuration confirms hides the whole surface
   * first (that is a fact about the preset), then the Host's availability verdict.
   * The function is pure and returns a dictionary key, so both locales and the
   * markup test read the same decision.
   */
  function mcpStateKey(preset) {
    var declared = preset && preset.declared ? preset.declared : {};
    var policy = declared.mcpPolicy || {};
    if (policy.label === 'hidden') return 'policyHidden';
    if (preset && preset.mcpAvailability === 'disabled-globally') return 'disabledGlobally';
    if (preset && preset.mcpAvailability === 'available') return 'available';
    return 'unverified';
  }

/**
 * Card-layout rules for one scope: empty inside the container query, and
 * prefixed with the measured `data-layout` attribute when the browser has no
 * container queries. The two copies therefore never disagree about the shape.
 * @param prefix - selector prefix, '' for the container query body.
 * @returns rule strings, each complete with its braces.
 */
function cardRules(prefix) {
  var p = prefix || '';
  var label = p + '.dcp-label';
  return [
    p + '.dcp-table, ' + p + '.dcp-table tbody { display: block; width: 100%; }',
    p + '.dcp-table thead { display: none; }',
    p + '.dcp-table tbody tr { display: flex; flex-direction: column; gap: 3px; border: 1px solid var(--dsw-alias-border-tertiary, rgba(140,140,140,.28)); border-radius: 10px; padding: 8px 10px; margin: 0 0 8px; }',
    p + '.dcp-table tbody td { height: auto; }',
    p + '.dcp-table tbody tr:last-child { margin-bottom: 0; }',
    p + '.dcp-table tbody td { display: grid; grid-template-columns: minmax(72px, 36%) 1fr; gap: 10px; align-items: start; border: 0; padding: 0; }',
    p + '.dcp-note, ' + p + '.dcp-details>summary { white-space: normal; overflow-wrap: anywhere; }',
    p + '.dcp-table tbody td.dcp-cardHead { display: flex; flex-direction: column; gap: 1px; padding-bottom: 2px; border-bottom: 0; }',
    label + ' { display: block; }',
    p + '.dcp-table tbody td.dcp-cardHead .dcp-label { display: none; }',
    p + '.dcp-table tbody td.dcp-cardHead .dcp-fact { font-size: 14px; }'
  ];
}

/**
 * The injected stylesheet: a container-scoped card layout plus the table layout.
 * @returns CSS text for one `<style>` element.
 */
function buildCss() {
  return [
  '.dcp{display:flex;flex-direction:column;gap:10px;font-size:13px;line-height:1.4;max-width:100%;}',
  '.dcp-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;}',
  '.dcp-title{font-size:16px;font-weight:600;margin:0;}',
  '.dcp-sub{color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));margin:0;}',
  '.dcp-badge{border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));border-radius:999px;padding:1px 8px;font-size:11px;text-transform:uppercase;letter-spacing:.04em;}',
  /* The measured container: layouts key off its inline size, never off the window. */
  '.dcp-body{container-type:inline-size;width:100%;min-width:0;}',
  '.dcp-tableWrap{width:100%;min-width:0;}',
  '.dcp-table{width:100%;border-collapse:collapse;table-layout:fixed;}',
  '.dcp-table th,.dcp-table td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-tertiary,rgba(140,140,140,.25));overflow-wrap:anywhere;}',
  '.dcp-table tbody td{height:76px;vertical-align:top;}',
  '.dcp-table th{font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));padding-bottom:4px;}',
  '.dcp-table th.dcp-num,.dcp-table td.dcp-num{font-variant-numeric:tabular-nums;}',
  '.dcp-table td.dcp-num .dcp-fact{white-space:nowrap;}',
  '.dcp-cell{min-width:0;}',
  '.dcp-value{display:flex;flex-direction:column;gap:1px;min-width:0;}',
  '.dcp-fact{font-weight:600;}',
  '.dcp-note{font-size:11px;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));white-space:normal;overflow-wrap:anywhere;}',
  '.dcp-label{display:none;font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
  '.dcp-presetId{font-size:11px;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
  '.dcp-missing{font-weight:600;}',
  '.dcp-details{margin:0;}',
  '.dcp-details>summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));white-space:normal;overflow-wrap:anywhere;}',
  '.dcp-error{border:1px solid var(--dsw-alias-border-danger,rgba(200,60,60,.6));border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;}',
  '.dcp-errorTitle{font-weight:600;}',
  '.dcp-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;white-space:pre-wrap;word-break:break-word;}',
  '.dcp-btn{align-self:flex-start;border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));background:transparent;border-radius:6px;padding:3px 10px;cursor:pointer;font:inherit;}',
  '.dcp-btn:disabled,.dcp-btnDisabled{cursor:not-allowed;opacity:.55;}',
  '.dcp-actions{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px;min-width:0;}',
  '.dcp-actions .dcp-btn{font-size:11px;padding:2px 8px;}',
  '.dcp-skillInput{width:100%;min-width:0;max-width:150px;font:inherit;font-size:11px;padding:2px 6px;border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));border-radius:6px;background:transparent;color:inherit;}',
  // The row carries one compact link, so a row stays a row.
  '.dcp-planLink{align-self:flex-start;margin-top:3px;padding:0;border:0;background:none;color:inherit;font:inherit;font-size:11px;text-decoration:underline;text-underline-offset:2px;cursor:pointer;opacity:.8;}',
  '.dcp-planLink:hover,.dcp-planLink:focus-visible{opacity:1;}',
  // The control strip of the plan block: preset, action, value, build.
  '.dcp-planCtl{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;margin:0 0 10px;}',
  '.dcp-planCtlItem{display:flex;flex-direction:column;gap:2px;min-width:0;}',
  '.dcp-planCtlWide{flex:1 1 160px;}',
  '.dcp-planCtlLabel{font-size:10px;text-transform:uppercase;letter-spacing:.05em;opacity:.6;}',
  '.dcp-select,.dcp-input{font:inherit;font-size:12px;padding:3px 6px;border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));border-radius:6px;background:transparent;color:inherit;min-width:0;}',
  '.dcp-planBuild{align-self:flex-end;}',
  '.dcp-plan{border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;min-width:0;}',
  '.dcp-planHead{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;}',
  '.dcp-planTitle{font-size:14px;font-weight:600;margin:0;}',
  '.dcp-planSection{display:flex;flex-direction:column;gap:3px;min-width:0;}',
  '.dcp-planSectionTitle{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
  '.dcp-planLine{font-size:12px;overflow-wrap:anywhere;}',
  '.dcp-warn{font-size:12px;color:var(--dsw-alias-label-warning,#b26a00);overflow-wrap:anywhere;}',
  '.dcp-warnItem::before{content:"! ";font-weight:600;}',
  '.dcp-diffBox{margin:0;border-radius:8px;background:var(--dsw-alias-surface-secondary,rgba(140,140,140,.08));padding:6px 8px;overflow:auto;max-height:210px;}',
  '.dcp-diffBox.dcp-diffOpen{max-height:none;}',
  '.dcp-diff{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.35;white-space:pre;tab-size:2;}',
  '.dcp-diffAdd{color:var(--dsw-alias-label-success,#1a7f37);}',
  '.dcp-diffDel{color:var(--dsw-alias-label-danger,#b42318);}',
  '.dcp-diffHunk{color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
  '.dcp-diffHead{font-weight:600;}',
  '.dcp-planFoot{display:flex;flex-wrap:wrap;align-items:center;gap:8px;}',
  '.dcp-empty{color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
  '@container (max-width:520px){',
  cardRules('').join(''),
  '}',
    cardRules('[data-layout="cards"] ').join('')
  ].join('');
}

/** The one stylesheet this plugin injects. */
var CSS = buildCss();

var CSS_TAG_ID = 'dsh-control-panel/capabilities';
function injectStyle() {
  try {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    if (document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_TAG_ID) + ']')) return;
    var style = document.createElement('style');
    style.dataset.plugin = 'dsh-control-panel';
    style.dataset.pluginCss = CSS_TAG_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  } catch (error) {
    /* A missing DOM must never break the section. */
  }
}


  /** Which plan actions the section may request; mirrors the Host whitelist. */
  var PLAN_ACTION_KEYS = {
    'mcp-hidden': 'planActionMcpHidden',
    'mcp-available': 'planActionMcpAvailable',
    'skill-grant': 'planActionSkillGrant',
    'skill-revoke': 'planActionSkillRevoke',
    'skill-catalog': 'planActionSkillCatalog'
  };

  /** The MCP plan action a preset needs, read from the state the table already shows. */
  function mcpPlanAction(preset) {
    return mcpStateKey(preset) === 'policyHidden' ? 'mcp-available' : 'mcp-hidden';
  }

  /**
   * The CLI command that reproduces a plan by hand.
   *
   * Shown by the copy button and nothing else: the page itself never builds an
   * argv, it sends `(preset, action, value)` to the Host.
   * @param plan - the plan document.
   * @returns a single-line command, or an empty string when the plan is unknown.
   */
  function planCommand(plan) {
    if (!plan || typeof plan !== 'object') return '';
    var target = plan.target || {};
    var preset = target.preset || '';
    var value = target.skill || (Array.isArray(target.add) ? target.add[0] : '') || '';
    var action = target.action || '';
    if (action === 'mcp-hidden') return 'dsh-control mcp set --preset ' + preset + ' --state hidden';
    if (action === 'mcp-available') return 'dsh-control mcp set --preset ' + preset + ' --state available';
    if (action === 'skill-catalog') return 'dsh-control skills catalog --preset ' + preset + ' --add ' + value;
    if (action === 'skill-grant') return 'dsh-control skills grant --preset ' + preset + ' --skill ' + value;
    if (action === 'skill-revoke') return 'dsh-control skills revoke --preset ' + preset + ' --skill ' + value;
    return '';
  }

  /**
   * Split a unified diff into display lines.
   *
   * Classification is by the first character only, so the page never re-diffs
   * anything: added, removed, hunk header, file header or context.
   * @param diff - unified diff text.
   * @returns `[{kind, text}]`, kinds `add`, `del`, `hunk`, `head`, `context`.
   */
  function diffLines(diff) {
    if (typeof diff !== 'string' || diff.length === 0) return [];
    return diff.replace(/\n$/, '').split('\n').map(function (line) {
      if (line.indexOf('+++') === 0 || line.indexOf('---') === 0) return { kind: 'head', text: line };
      if (line.indexOf('@@') === 0) return { kind: 'hunk', text: line };
      if (line.charAt(0) === '+') return { kind: 'add', text: line };
      if (line.charAt(0) === '-') return { kind: 'del', text: line };
      return { kind: 'context', text: line };
    });
  }

  /**
   * What a plan claims will appear on disk, as plain strings for the page.
   * @param plan - the plan document.
   * @returns `{files, dirs, patchLines, added, removed}`; empty lists when absent.
   */
  function wouldWriteOf(plan) {
    var would = (plan && plan.wouldWrite) || {};
    return {
      files: Array.isArray(would.files) ? would.files : [],
      dirs: Array.isArray(would.dirs) ? would.dirs : [],
      patchLines: typeof would.patchLines === 'number' ? would.patchLines : 0,
      added: typeof would.added === 'number' ? would.added : 0,
      removed: typeof would.removed === 'number' ? would.removed : 0
    };
  }

  /** True when a plan document says nothing will change. */
  function isIdempotentPlan(plan) {
    if (!plan || typeof plan !== 'object') return false;
    return plan.idempotent === true || (!plan.diff && plan.idempotent !== false);
  }

  /**
   * Build the section component against one React instance.
   * @param React - the shell's React (createElement/useState/useEffect only).
   * @param options - optional `overviewTimeoutMs` override (tests use a short budget).
   * @returns `{CapabilitiesSection, content}` — the component the slot renders.
   */
  function createCapabilities(React, options) {
    var overviewTimeoutMs = options && typeof options.overviewTimeoutMs === 'number'
      ? options.overviewTimeoutMs
      : OVERVIEW_TIMEOUT_MS;
    if (!React || typeof React.createElement !== 'function') {
      throw new Error('dsh-control-panel: React.createElement недоступен');
    }
    function h(type, props) {
      var children = Array.prototype.slice.call(arguments, 2);
      var merged = props ? Object.assign({}, props) : {};
      merged.children = children.length === 1 ? children[0] : children;
      if (children.length === 0) delete merged.children;
      return React.createElement(type, merged);
    }

    /**
     * Unwrap one endpoint answer. The Host answers a Remote method with
     * `{ok, value}` and the method itself returns `{ok, value}`, so the model can
     * sit behind one or two envelopes; anything else is an error value.
     * @param answer - the decoded endpoint result.
     * @returns `{model}` for a successful answer, `{error}` otherwise.
     */
    function unwrap(answer) {
      var current = answer;
      for (var depth = 0; depth < 3; depth += 1) {
        if (!current || typeof current !== 'object' || !('ok' in current)) return { model: current };
        if (current.ok !== true) {
          return { error: current.error || { code: 'remote-failed', message: 'пустой ответ overview' } };
        }
        current = current.value;
      }
      return { model: current };
    }

    /**
     * Read the overview from the Host over the Connection RPC channel.
     *
     * `ctx.remote.dshControl` only exists for packages whose build emitted a
     * typert client contribution (`lib/typert.remote-client.js`, collected and
     * mounted by the api-remotes bundle). This package has no build step, so it
     * uses the documented Connection primitive instead: the same envelope the
     * mounted namespaces send, to the same `/api` channel. Without a timeout a
     * silent transport would leave the section on `Loading…` forever.
     * @param ctx - client context carrying `connection`.
     * @param timeoutMs - budget before the read reports `remote-timeout`.
     * @returns a promise of the endpoint result; never rejects.
     */
    function callOverview(ctx, timeoutMs) {
      // Resolved lazily rather than through `inject`: a missing transport must
      // render the diagnostic block, not park the whole section.
      var connection = undefined;
      if (ctx && typeof ctx.get === 'function') {
        connection = ctx.get('connection');
      }
      if (!connection && ctx) connection = ctx.connection;
      var rpc = connection && connection.rpc;
      if (!rpc || typeof rpc.call !== 'function') {
        return Promise.resolve({
          ok: false,
          error: { code: 'remote-unavailable', message: 'Транспорт Connection недоступен на этом хосте' }
        });
      }
      var timer = null;
      var timeout = new Promise(function (resolve) {
        timer = setTimeout(function () {
          resolve({
            ok: false,
            error: {
              code: 'remote-timeout',
              message: 'Хост не ответил на dshControl/overview за ' + String(Math.round(timeoutMs / 100) / 10) + ' с'
            }
          });
        }, timeoutMs);
      });
      var request = Promise.resolve()
        .then(function () { return rpc.call(API_CHANNEL, OVERVIEW_ENDPOINT, { args: {} }); })
        .then(
          function (result) { return result; },
          function (error) {
            return { ok: false, error: { code: 'remote-failed', message: error && error.message ? error.message : String(error) } };
          }
        );
      return Promise.race([request, timeout]).then(function (result) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        return result;
      });
    }

    /**
     * Ask the Host for one plan.
     *
     * Only `(preset, action, value)` crosses the wire: the Host owns the argv, and
     * it refuses any write flag. A missing transport or a silent one answers a
     * diagnostic, never an empty success.
     * @param ctx - client context carrying `connection`.
     * @param request - `{preset, action, value}`.
     * @param timeoutMs - budget before the call reports `remote-timeout`.
     * @returns a promise of the endpoint result; never rejects.
     */
    function callPlan(ctx, request, timeoutMs) {
      var connection = undefined;
      if (ctx && typeof ctx.get === 'function') {
        connection = ctx.get('connection');
      }
      if (!connection && ctx) connection = ctx.connection;
      var rpc = connection && connection.rpc;
      if (!rpc || typeof rpc.call !== 'function') {
        return Promise.resolve({
          ok: false,
          error: { code: 'remote-unavailable', message: 'Транспорт Connection недоступен на этом хосте' }
        });
      }
      var timer = null;
      var timeout = new Promise(function (resolve) {
        timer = setTimeout(function () {
          resolve({
            ok: false,
            error: {
              code: 'remote-timeout',
              message: 'Хост не ответил на dshControl/plan за ' + String(Math.round(timeoutMs / 100) / 10) + ' с'
            }
          });
        }, timeoutMs);
      });
      var args = {
        preset: String(request.preset || ''),
        action: String(request.action || ''),
        value: String(request.value || '')
      };
      var call = Promise.resolve()
        .then(function () { return rpc.call(API_CHANNEL, PLAN_ENDPOINT, { args: args }); })
        .then(
          function (result) { return result; },
          function (error) {
            return { ok: false, error: { code: 'remote-failed', message: error && error.message ? error.message : String(error) } };
          }
        );
      return Promise.race([call, timeout]).then(function (result) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        return result;
      });
    }

    function fact(measuredValue, t, generatedAt) {
      if (measuredValue === null || measuredValue === undefined) {
        return [
          h('span', { className: 'dcp-fact dcp-missing' }, t('notMeasured')),
          h('span', { className: 'dcp-note' }, t('declared'))
        ];
      }
      return [
        h('span', { className: 'dcp-fact' }, String(measuredValue)),
        h('span', { className: 'dcp-note', title: generatedAt ? formatDate(generatedAt) : '' },
          generatedAt ? fill(t('measuredOn'), { date: formatDateShort(generatedAt) }) : t('measured'))
      ];
    }

    /**
     * One table cell: a label that only the card layout shows, beside the value
     * stack. Both layouts therefore render one tree, and switching layouts is a
     * display decision — the labels always exist in the markup.
     * @param labelText - column label, also mirrored into `data-label`.
     * @param nodes - value lines.
     * @param extraClass - optional extra class, e.g. `dcp-num` for numeric columns.
     * @returns a `<td>` element.
     */
    function cell(labelText, nodes, extraClass) {
      return h('td', { className: extraClass ? 'dcp-cell ' + extraClass : 'dcp-cell', 'data-label': labelText }, [
        h('span', { className: 'dcp-label' }, labelText),
        h('span', { className: 'dcp-value' }, nodes)
      ]);
    }

    /** Tools cell lines: measured count, its date, then one compact declared line. */
    function toolsValue(preset, t) {
      var measured = preset.measured;
      var nodes = fact(measured === null ? null : measured.tools, t, measured && measured.generatedAt);
      var secondary = [fill(t('declaredToolRows'), { n: preset.declared.toolRows })];
      if (measured !== null && measured.tokens !== null && measured.tokens !== undefined) {
        secondary.push(fill(t('tokens'), { n: groupDigits(measured.tokens) }));
      }
      var line = secondary.join(' · ');
      nodes.push(h('span', { className: 'dcp-note', title: line }, line));
      return nodes;
    }

    /** Skills cell lines: measured count, its date, then the declared split. */
    function skillsValue(preset, t) {
      var measured = preset.measured;
      var skills = preset.declared.skills;
      var nodes = fact(measured === null ? null : measured.skills, t, measured && measured.generatedAt);
      var line = fill(t('declaredSkills'), {
        assigned: skills.assigned,
        pool: skills.pool,
        host: skills.hostProvided
      });
      nodes.push(h('span', { className: 'dcp-note', title: line }, line));
      return nodes;
    }

    /** MCP cell lines: the state word, then the two collapsed details. */
    function mcpValue(preset, t, servers) {
      var key = mcpStateKey(preset);
      var nodes = [
        h('span', { className: 'dcp-fact', title: t(key === 'policyHidden' ? 'policyHiddenFull' : key) }, t(key))
      ];
      var raw = preset.declared.mcpPolicy.raw || [];
      if (raw.length > 0) {
        nodes.push(h('details', { className: 'dcp-details', title: fill(t('policyRaw'), { raw: raw.join(', ') }) }, [
          h('summary', null, fill(t('policyRawCount'), { n: raw.length })),
          h('span', { className: 'dcp-code' }, raw.join('\n'))
        ]));
      }
      if (servers && servers.disabled && servers.disabled.length > 0) {
        nodes.push(h('details', { className: 'dcp-details', title: fill(t('serversOff'), { names: servers.disabled.join(', ') }) }, [
          h('summary', null, fill(t('serversOffCount'), { n: servers.disabled.length })),
          h('span', { className: 'dcp-code' }, servers.disabled.join('\n'))
        ]));
      }
      return nodes;
    }

    /** The preset cell: a card heading in the card layout, the first column otherwise. */
    function presetCell(preset, t) {
      var title = preset.name || preset.id;
      var nodes = [h('span', { className: 'dcp-fact' }, title)];
      if (preset.name && preset.name !== preset.id) {
        nodes.push(h('span', { className: 'dcp-presetId', title: preset.id }, preset.id));
      }
      return h('td', { className: 'dcp-cell dcp-cardHead', 'data-label': t('colPreset') }, [
        h('span', { className: 'dcp-label' }, t('colPreset')),
        h('span', { className: 'dcp-value' }, nodes)
      ]);
    }

    /**
     * The one action a row carries: a compact link that opens the plan block for
     * this preset.
     *
     * The matrix of actions lives in the block itself, not in the row: a row that
     * held an input and three buttons grew to ~250 px and stopped being a row.
     * @param preset - screen row of one preset.
     * @param t - translator.
     * @param actions - `{onOpen}` handler.
     * @returns the link node.
     */
    function planLink(preset, t, actions) {
      var action = mcpPlanAction(preset);
      return h('button', {
        type: 'button',
        className: 'dcp-planLink',
        'data-action': 'open-plan',
        'data-plan-open': String(preset.id),
        title: fill(t('planOpenHint'), { action: t(PLAN_ACTION_KEYS[action]), preset: preset.id }),
        onClick: function () { actions.onOpen(preset.id); }
      }, t('planOpen'));
    }

    function table(model, t, servers, actions) {
      return h('div', { className: 'dcp-tableWrap' }, [
        h('table', { className: 'dcp-table' }, [
          h('colgroup', null, [
            h('col', { style: { width: '20%' } }),
            h('col', { style: { width: '30%' } }),
            h('col', { style: { width: '26%' } }),
            h('col', { style: { width: '24%' } })
          ]),
          h('thead', null, h('tr', null, [
            h('th', { scope: 'col' }, t('colPreset')),
            h('th', { scope: 'col', className: 'dcp-num' }, t('colTools')),
            h('th', { scope: 'col', className: 'dcp-num' }, t('colSkills')),
            h('th', { scope: 'col' }, t('colMcp'))
          ])),
          h('tbody', null, model.presets.map(function (preset, index) {
            return h('tr', { key: preset.id || String(index), 'data-preset': preset.id }, [
              presetCell(preset, t),
              cell(t('colTools'), toolsValue(preset, t), 'dcp-num'),
              cell(t('colSkills'), skillsValue(preset, t), 'dcp-num'),
              cell(t('colMcp'), mcpValue(preset, t, servers).concat([planLink(preset, t, actions)]))
            ]);
          }))
        ])
      ]);
    }

    function errorBlock(error, t, onRetry) {
      return h('div', { className: 'dcp-error', role: 'alert' }, [
        h('span', { className: 'dcp-errorTitle' }, t('errorTitle') + ': ' + String(error.code || '?')),
        h('span', { className: 'dcp-code' }, String(error.message || '')),
        error.command ? h('span', { className: 'dcp-note' }, t('errorCommand') + ': ' + String(error.command)) : null,
        error.stderr ? h('details', { className: 'dcp-details' }, [
          h('summary', null, t('errorStderr')),
          h('span', { className: 'dcp-code' }, String(error.stderr))
        ]) : null,
        h('button', { type: 'button', className: 'dcp-btn', onClick: onRetry }, t('retry'))
      ]);
    }

    /**
     * The action choices of one preset, in the order the block offers them.
     *
     * The MCP entry is always the *opposite* of the state the table shows, so the
     * reader never picks a no-op by accident: a hidden preset offers "открыть",
     * everything else offers "закрыть".
     * @param preset - screen row, or `null` when the preset is unknown.
     * @returns `[{value, label, needsValue}]`.
     */
    function planActionOptions(preset) {
      var mcp = mcpPlanAction(preset || {});
      return [
        { value: mcp, label: mcp === 'mcp-hidden' ? 'planMcpHide' : 'planMcpShow', needsValue: false },
        { value: 'skill-catalog', label: 'planCatalog', needsValue: true },
        { value: 'skill-grant', label: 'planGrant', needsValue: true },
        { value: 'skill-revoke', label: 'planRevoke', needsValue: true }
      ];
    }

    /**
     * The control strip of the plan block: preset, action, value, build.
     *
     * The controls are plain nodes with `data-` hooks; the component owns the
     * draft state, the block only renders it. Nothing here builds an argv: the
     * block sends `(preset, action, value)` and the Host decides the rest.
     * @param draft - `{preset, action, value}`.
     * @param presets - screen rows, for the preset selector.
     * @param t - translator.
     * @param handlers - `{onSelectPreset, onSelectAction, onValue, onBuild}`.
     * @returns the strip node.
     */
    function planControls(draft, presets, t, handlers) {
      var list = Array.isArray(presets) ? presets : [];
      var current = list.filter(function (row) { return row && row.id === draft.preset; })[0] || null;
      var options = planActionOptions(current);
      var chosen = options.filter(function (option) { return option.value === draft.action; })[0] || options[0];
      return h('div', { className: 'dcp-planCtl' }, [
        h('label', { className: 'dcp-planCtlItem' }, [
          h('span', { className: 'dcp-planCtlLabel' }, t('planPresetLabel')),
          h('select', {
            className: 'dcp-select',
            'data-plan-select': 'preset',
            value: draft.preset,
            onChange: function (event) {
              handlers.onSelectPreset(event && event.target ? event.target.value : draft.preset);
            }
          }, list.map(function (row) {
            return h('option', { key: String(row.id), value: String(row.id), selected: row.id === draft.preset }, String(row.id));
          }))
        ]),
        h('label', { className: 'dcp-planCtlItem' }, [
          h('span', { className: 'dcp-planCtlLabel' }, t('planActionLabel')),
          h('select', {
            className: 'dcp-select',
            'data-plan-select': 'action',
            value: chosen.value,
            onChange: function (event) {
              handlers.onSelectAction(event && event.target ? event.target.value : chosen.value);
            }
          }, options.map(function (option) {
            return h('option', { key: option.value, value: option.value, selected: option.value === chosen.value }, t(option.label));
          }))
        ]),
        chosen.needsValue
          ? h('label', { className: 'dcp-planCtlItem dcp-planCtlWide' }, [
              h('span', { className: 'dcp-planCtlLabel' }, t('planValueLabel')),
              h('input', {
                type: 'text',
                className: 'dcp-input',
                'data-plan-input': 'value',
                placeholder: t(chosen.value === 'skill-catalog' ? 'planValueDir' : 'skillName'),
                value: draft.value,
                onChange: function (event) {
                  handlers.onValue(event && event.target ? event.target.value : draft.value);
                }
              })
            ])
          : null,
        h('button', {
          type: 'button',
          className: 'dcp-btn dcp-planBuild',
          'data-action': 'build-plan',
          onClick: function () { handlers.onBuild(draft); }
        }, t('planBuild'))
      ]);
    }

    /**
     * One plan, drawn from the plan document alone.
     *
     * Everything here is a restatement of what the Host answered: the title names
     * the action and the preset, the diff is shown verbatim (monospace, `+`/`-`
     * coloured, height-limited until expanded), notes and warnings are separate
     * lines, and `wouldWrite` is spelled out so the size of the change is visible
     * before anything is written.
     *
     * The `Применить` button is deliberately **disabled**: applying arrives on the
     * next step, together with its own backup/rollback path and its own checks.
     * @param planState - `{phase, request, report, error}`.
     * @param t - translator.
     * @param handlers - `{onCopy, onToggleDiff}` and the current `expanded` flag.
     * @returns the plan block, or `null` before the first plan.
     */
    function planPanel(planState, t, handlers) {
      var idle = !planState || planState.phase === 'idle' || planState.phase === undefined;
      if (idle) {
        // The entry into planning must exist before any click: a collapsed block
        // with the controls and one line of instruction.
        var idlePresets = handlers.presets || [];
        var firstRow = idlePresets.length > 0 ? idlePresets[0] : null;
        var idleDraft = (planState && planState.draft) || {
          preset: firstRow ? String(firstRow.id) : '',
          action: firstRow ? mcpPlanAction(firstRow) : 'mcp-hidden',
          value: ''
        };
        return h('div', {
          className: 'dcp-plan dcp-planIdle',
          'data-plan': 'idle',
          ref: handlers.attachPlan || null
        }, [
          h('div', { className: 'dcp-planHead' }, [
            h('h3', { className: 'dcp-planTitle' }, t('planIdleTitle')),
            h('span', { className: 'dcp-badge' }, t('planReadOnly'))
          ]),
          planControls(idleDraft, idlePresets, t, handlers),
          h('p', { className: 'dcp-planHint' }, t('planIdleHint'))
        ]);
      }
      var request = planState.request || {};
      var draft = planState.draft || { preset: request.preset || '', action: request.action || '', value: request.value || '' };
      var ctl = planControls(draft, handlers.presets, t, handlers);
      var actionKey = PLAN_ACTION_KEYS[request.action] || '';
      var title = fill(t('planTitle'), {
        action: actionKey ? t(actionKey) : String(request.action || ''),
        preset: String(request.preset || '')
      });

      if (planState.phase === 'loading') {
        return h('div', { className: 'dcp-plan', 'data-plan': 'loading', ref: handlers.attachPlan || null }, [
          h('div', { className: 'dcp-planHead' }, h('h3', { className: 'dcp-planTitle' }, title)),
          ctl,
          h('p', { className: 'dcp-sub' }, t('planLoading'))
        ]);
      }

      if (planState.phase === 'error') {
        return h('div', { className: 'dcp-plan', 'data-plan': 'error', ref: handlers.attachPlan || null }, [
          h('div', { className: 'dcp-planHead' }, h('h3', { className: 'dcp-planTitle' }, title)),
          ctl,
          errorBlock(planState.error || {}, t, handlers.onRetry || function () {})
        ]);
      }

      var plan = planState.report || {};
      var target = plan.target || {};
      var idempotent = isIdempotentPlan(plan);
      var would = wouldWriteOf(plan);
      var warnings = Array.isArray(plan.warnings) ? plan.warnings : [];
      var notes = Array.isArray(plan.notes) ? plan.notes : [];
      var changes = Array.isArray(plan.changes) ? plan.changes : [];
      var command = planCommand(plan);

      var head = h('div', { className: 'dcp-planHead' }, [
        h('h3', { className: 'dcp-planTitle' }, title),
        h('span', { className: 'dcp-badge' }, t('planReadOnly')),
        idempotent ? h('span', { className: 'dcp-badge dcp-badgeEmpty', 'data-plan-badge': 'idempotent' }, t('planNoChanges')) : null
      ]);

      var body = [];
      if (changes.length > 0) {
        body.push(h('div', { className: 'dcp-planSection' }, [
          h('span', { className: 'dcp-planSectionTitle' }, t('planChanges')),
          h('ul', { className: 'dcp-plainList' }, changes.map(function (change, index) {
            return h('li', { key: String(index), className: 'dcp-planLine' }, String(change.summary || ''));
          }))
        ]));
      }
      if (warnings.length > 0) {
        body.push(h('div', { className: 'dcp-planSection', 'data-plan-warnings': String(warnings.length) }, [
          h('span', { className: 'dcp-planSectionTitle' }, t('planWarnings')),
          h('ul', { className: 'dcp-plainList' }, warnings.map(function (line, index) {
            return h('li', { key: String(index), className: 'dcp-warn dcp-warnItem' }, String(line));
          }))
        ]));
      }
      if (notes.length > 0) {
        body.push(h('div', { className: 'dcp-planSection' }, [
          h('span', { className: 'dcp-planSectionTitle' }, t('planNotes')),
          h('ul', { className: 'dcp-plainList' }, notes.map(function (line, index) {
            return h('li', { key: String(index), className: 'dcp-planLine dcp-note' }, String(line));
          }))
        ]));
      }

      var diskLines = would.files.concat(would.dirs);
      body.push(h('div', { className: 'dcp-planSection', 'data-plan-disk': String(diskLines.length) }, [
        h('span', { className: 'dcp-planSectionTitle' }, t('planDisk')),
        diskLines.length === 0
          ? h('span', { className: 'dcp-planLine dcp-note' }, t('planDiskNone'))
          : h('ul', { className: 'dcp-plainList' }, diskLines.map(function (line, index) {
              return h('li', { key: String(index), className: 'dcp-code dcp-planLine' }, line);
            })),
        h('span', { className: 'dcp-planLine dcp-note' }, fill(t('planDiskPatch'), {
          n: would.patchLines, add: would.added, del: would.removed
        }))
      ]));

      var lines = diffLines(plan.diff);
      if (lines.length > 0) {
        body.push(h('div', { className: 'dcp-planSection' }, [
          h('span', { className: 'dcp-planSectionTitle' }, t('planDiff')),
          h('div', { className: handlers.expanded ? 'dcp-diffBox dcp-diffOpen' : 'dcp-diffBox' }, h('pre', { className: 'dcp-diff' },
            lines.map(function (line, index) {
              var cls = line.kind === 'add' ? 'dcp-diffAdd'
                : line.kind === 'del' ? 'dcp-diffDel'
                : line.kind === 'hunk' ? 'dcp-diffHunk'
                : line.kind === 'head' ? 'dcp-diffHead'
                : '';
              return h('span', { key: String(index), className: cls }, line.text + '\n');
            }))),
          h('button', {
            type: 'button',
            className: 'dcp-btn',
            'data-action': 'toggle-diff',
            onClick: handlers.onToggleDiff || function () {}
          }, handlers.expanded ? t('planCollapse') : t('planExpand'))
        ]));
      }

      var foot = h('div', { className: 'dcp-planFoot' }, [
        h('button', {
          type: 'button',
          className: 'dcp-btn dcp-btnDisabled',
          disabled: true,
          'aria-disabled': 'true',
          'data-action': 'apply',
          title: t('planApplyOff')
        }, t('planApply')),
        h('span', { className: 'dcp-note' }, t('planApplyOff')),
        command.length > 0
          ? h('button', {
              type: 'button',
              className: 'dcp-btn',
              'data-action': 'copy',
              'data-command': command,
              onClick: function () { handlers.onCopy(command); }
            }, handlers.copied ? t('planCopied') : t('planCopy'))
          : null
      ]);

      return h('div', {
        className: 'dcp-plan',
        'data-plan': idempotent ? 'empty' : 'ready',
        'data-preset': target.preset || request.preset || '',
        ref: handlers.attachPlan || null
      }, [head, ctl].concat(body).concat([foot]));
    }

    /**
     * Handlers the markup may ask for, with nothing lost in between.
     *
     * The section used to hand each renderer a freshly enumerated object
     * (`onPlan`, `onDraft`, `draftOf`), so a renderer that asked for a key the
     * list did not mention got `undefined` and threw inside a click — a `План…`
     * that did nothing visible, with the `TypeError` only in the console. The
     * object now passes through as it is: every key the caller provides is
     * visible, and a key nobody wired is a no-op that says so once instead of an
     * exception in a click handler.
     * @param handlers - the caller's handlers, possibly partial.
     * @returns the same handlers, with a warning no-op for unwired callbacks.
     */
    function handlerPassthrough(handlers) {
      var source = handlers || {};
      var warned = {};
      return new Proxy(source, {
        get: function (target, key) {
          if (key in target) return target[key];
          if (typeof key === 'string' && /^on[A-Z]/u.test(key)) {
            if (!warned[key]) {
              warned[key] = true;
              if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
                console.warn('[dsh-control] обработчик ' + key + ' не подключён');
              }
            }
            return function () {};
          }
          return target[key];
        }
      });
    }

    /**
     * The state-dependent body of the section, as a pure function.
     *
     * Split out from the component so the markup test can render any state
     * (loading, error, empty, ready) without a live Remote or effects.
     * @param state - `{phase, model, error}`.
     * @param t - namespaced translator.
     * @param onRetry - retry callback for the error block.
     * @returns child nodes below the header.
     */
    function content(state, t, onRetry, layout, attach, actions) {
      var mode = layout === 'cards' ? 'cards' : 'table';
      var handlers = handlerPassthrough(actions);
      // Only the values the block derives from the screen state are added here;
      // every callback travels through untouched.
      var planHandlers = handlerPassthrough({
        onRetry: onRetry,
        onCopy: handlers.onCopy,
        onToggleDiff: handlers.onToggleDiff,
        onSelectPreset: handlers.onSelectPreset,
        onSelectAction: handlers.onSelectAction,
        onValue: handlers.onValue,
        onBuild: handlers.onBuild,
        attachPlan: handlers.attachPlan,
        presets: state && state.model && Array.isArray(state.model.presets) ? state.model.presets : [],
        expanded: handlers.expanded === true,
        copied: handlers.copied === true
      });
      var head = [
        h('div', { className: 'dcp-head' }, [
          h('h2', { className: 'dcp-title' }, t('title')),
          h('span', { className: 'dcp-badge' }, t('readOnly'))
        ]),
        h('p', { className: 'dcp-sub' }, t('subtitle'))
      ];
      var body = [];
      if (state.phase === 'loading') {
        body.push(h('p', { className: 'dcp-sub' }, t('loading')));
      } else if (state.phase === 'error') {
        body.push(errorBlock(state.error || {}, t, onRetry || function () {}));
      } else if (!state.model || !Array.isArray(state.model.presets) || state.model.presets.length === 0) {
        body.push(h('p', { className: 'dcp-empty' }, t('empty')));
      } else {
        body.push(table(state.model, t, state.model.servers || null, handlers));
      }
      var planBlock = planPanel(state.plan || null, t, planHandlers);
      if (planBlock !== null) body.push(planBlock);
      head.push(h('div', {
        className: 'dcp-body',
        'data-layout': mode,
        ref: attach || null
      }, body));
      return head;
    }

    /**
     * The settings section. Everything it shows comes from one read of
     * `dshControl/overview` over the Connection RPC channel; it never asks for a
     * write endpoint.
     */
    function CapabilitiesSection(props) {
      var ctx = props.ctx;
      var t = props.t;
      injectStyle();
      var stateHook = React.useState({ phase: 'loading', model: null, error: null });
      var state = stateHook[0];
      var setState = stateHook[1];
      var bumpHook = React.useState(0);
      var bump = bumpHook[1];
      // Layout is measured on the section's own box, never on the window: the
      // Settings modal is narrow even on a wide desktop.
      var layoutHook = React.useState(props.layout === 'cards' || props.layout === 'table' ? props.layout : 'table');
      var layout = layoutHook[0];
      var setLayout = layoutHook[1];
      var storeHook = React.useState(function () { return { node: null, observer: null }; });
      var store = storeHook[0];
      // The plan is one block at the bottom of the section: the reader compares it
      // with the table above instead of hunting for a panel per row.
      var planHook = React.useState({ phase: 'idle', request: null, report: null, error: null });
      var planState = planHook[0];
      var setPlanState = planHook[1];
      // The block's own form: which preset, which action, which value. It is
      // separate from the answer, so a reader can retarget the plan without
      // losing the one already shown.
      var draftHook = React.useState(null);
      var draft = draftHook[0];
      var setDraft = draftHook[1];
      var planNodeHook = React.useState({ node: null });
      var planNode = planNodeHook[0];
      var diffHook = React.useState(false);
      var diffExpanded = diffHook[0];
      var setDiffExpanded = diffHook[1];
      var copiedHook = React.useState(false);
      var copied = copiedHook[0];
      var setCopied = copiedHook[1];

      /** Scroll the plan block into view once it has rendered. */
      function revealPlan() {
        var run = function () {
          var node = planNode.node;
          if (node && typeof node.scrollIntoView === 'function') {
            node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
        else setTimeout(run, 0);
      }

      /** The rows the plan block offers, in the order the table shows them. */
      function planPresets() {
        return state && state.model && Array.isArray(state.model.presets) ? state.model.presets : [];
      }

      /** The action a row suggests: the opposite of what its cell shows. */
      function suggestedAction(presetId) {
        var row = planPresets().filter(function (item) { return item && item.id === presetId; })[0] || null;
        return mcpPlanAction(row || {});
      }

      /**
       * Open the plan block for one preset and immediately build the plan it
       * suggests, so a click on the row is the whole gesture.
       */
      function openPlan(presetId) {
        var next = { preset: String(presetId), action: suggestedAction(presetId), value: '' };
        setDraft(next);
        requestPlan(next.preset, next.action, next.value);
      }

      /** Ask the Host for one plan and show whatever it answers. */
      function requestPlan(preset, action, value) {
        var request = { preset: String(preset), action: String(action), value: String(value || '') };
        if (request.action === 'skill-grant' || request.action === 'skill-revoke' || request.action === 'skill-catalog') {
          if (request.value.trim().length === 0) {
            setPlanState({
              phase: 'error',
              request: request,
              report: null,
              error: { code: 'value-required', message: t('planValueRequired') }
            });
            return;
          }
        }
        setDiffExpanded(false);
        setCopied(false);
        setPlanState({ phase: 'loading', request: request, report: null, error: null });
        Promise.resolve(callPlan(ctx, request, overviewTimeoutMs)).then(function (answer) {
          var read = unwrap(answer);
          if (read.error) {
            setPlanState({ phase: 'error', request: request, report: null, error: read.error });
          } else {
            setPlanState({ phase: 'ready', request: request, report: read.model, error: null });
          }
          // The settings container scrolls; the plan lives at the bottom, so a
          // click on a row must bring it into view or it looks like nothing
          // happened.
          revealPlan();
        }).catch(function (error) {
          setPlanState({
            phase: 'error',
            request: request,
            report: null,
            error: { code: 'remote-failed', message: error && error.message ? error.message : String(error) }
          });
        });
      }

      /** Copy the CLI command of the shown plan. Clipboard absence is not fatal. */
      function copyCommand(command) {
        try {
          var clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
          if (clipboard && typeof clipboard.writeText === 'function') {
            Promise.resolve(clipboard.writeText(command)).catch(function () {});
          }
        } catch (error) {
          /* A missing clipboard must not break the section. */
        }
        setCopied(true);
      }

      React.useEffect(function () {
        if (props.layout === 'cards' || props.layout === 'table') return undefined;
        var node = store.node;
        if (!node) return undefined;
        function measure(width) {
          if (typeof width !== 'number' || width <= 0) return;
          var next = width <= CARD_BREAKPOINT_PX ? 'cards' : 'table';
          setLayout(function (current) { return current === next ? current : next; });
        }
        if (typeof node.getBoundingClientRect === 'function') measure(node.getBoundingClientRect().width);
        if (typeof ResizeObserver === 'function') {
          var observer = new ResizeObserver(function (entries) {
            var entry = entries && entries[0];
            if (entry && entry.contentRect) measure(entry.contentRect.width);
          });
          observer.observe(node);
          store.observer = observer;
          return function () {
            observer.disconnect();
            store.observer = null;
          };
        }
        function onResize() {
          if (typeof node.getBoundingClientRect === 'function') measure(node.getBoundingClientRect().width);
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('resize', onResize);
          return function () { window.removeEventListener('resize', onResize); };
        }
        return undefined;
      }, []);

      React.useEffect(function () {
        var alive = true;
        try {
          Promise.resolve(callOverview(ctx, overviewTimeoutMs)).then(function (answer) {
            if (!alive) return;
            var read = unwrap(answer);
            if (read.error) {
              setState({ phase: 'error', model: null, error: read.error });
            } else {
              setState({ phase: 'ready', model: read.model, error: null });
            }
          }).catch(function (error) {
            if (!alive) return;
            setState({
              phase: 'error',
              model: null,
              error: { code: 'remote-failed', message: error && error.message ? error.message : String(error) }
            });
          });
        } catch (error) {
          setState({
            phase: 'error',
            model: null,
            error: { code: 'remote-failed', message: error && error.message ? error.message : String(error) }
          });
        }
        return function () { alive = false; };
      }, [bump]);

      var viewState = {
        phase: state.phase,
        model: state.model,
        error: state.error,
        plan: planState === null
          ? null
          : Object.assign({}, planState, { draft: draft || planState.draft || null })
      };
      return h('div', { className: 'dcp', 'data-section': SECTION_ID },
        content(viewState, t, function () {
          setState({ phase: 'loading', model: null, error: null });
          bump(function (value) { return value + 1; });
        }, layout, function (node) {
          store.node = node;
          if (!node || typeof node.getBoundingClientRect !== 'function') return;
          var width = node.getBoundingClientRect().width;
          if (width > 0) {
            var next = width <= CARD_BREAKPOINT_PX ? 'cards' : 'table';
            setLayout(function (current) { return current === next ? current : next; });
          }
        }, {
          onOpen: openPlan,
          onSelectPreset: function (presetId) {
            setDraft(function (current) {
              var base = current || { preset: '', action: '', value: '' };
              var keep = /^skill-/u.test(base.action);
              return {
                preset: String(presetId),
                action: keep ? base.action : suggestedAction(presetId),
                value: keep ? base.value : ''
              };
            });
          },
          onSelectAction: function (action) {
            setDraft(function (current) {
              var base = current || { preset: '', action: '', value: '' };
              return { preset: base.preset, action: String(action), value: /^skill-/u.test(action) ? base.value : '' };
            });
          },
          onValue: function (value) {
            setDraft(function (current) {
              var base = current || { preset: '', action: '', value: '' };
              return { preset: base.preset, action: base.action, value: String(value) };
            });
          },
          onBuild: function (form) {
            if (!form) return;
            setDraft(form);
            requestPlan(form.preset, form.action, form.value);
          },
          attachPlan: function (node) {
            planNode.node = node;
          },
          onCopy: copyCommand,
          onToggleDiff: function () { setDiffExpanded(function (value) { return value !== true; }); },
          expanded: diffExpanded,
          copied: copied
        }));
    }

    return { CapabilitiesSection: CapabilitiesSection, content: content, planPanel: planPanel, css: CSS };
  }

  // ────────────────────────── Node-side surface ──────────────────────────
  // Same code, no React instance: the markup test builds it with a minimal
  // createElement and serialises the tree.
  var nodeApi = {
    NS: NS,
    /** The injected stylesheet; the layout tests read the same rules the page gets. */
    css: CSS,
    textsFor: textsFor,
    formatDate: formatDate,
    mcpStateKey: mcpStateKey,
    mcpPlanAction: mcpPlanAction,
    planCommand: planCommand,
    diffLines: diffLines,
    wouldWriteOf: wouldWriteOf,
    isIdempotentPlan: isIdempotentPlan,
    planActionKeys: PLAN_ACTION_KEYS,
    createCapabilities: createCapabilities,
    serializeTree: serializeTree
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = nodeApi;

  /**
   * Serialise a React element tree (or a stub from `createElement`) into an
   * indented text tree. Test- and report-only; never called by the page.
   */
  function serializeTree(node, indent) {
    var pad = new Array((indent || 0) + 1).join('  ');
    if (node === null || node === undefined || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return pad + String(node) + '\n';
    if (Array.isArray(node)) {
      return node.map(function (child) { return serializeTree(child, indent); }).join('');
    }
    if (typeof node !== 'object') return pad + String(node) + '\n';
    var props = node.props || {};
    var type = typeof node.type === 'string' ? node.type : (node.type && node.type.name) || 'component';
    var attrs = [];
    if (props.className) attrs.push('.' + String(props.className).trim().split(/\s+/).join('.'));
    if (props['data-label']) attrs.push('[data-label=' + props['data-label'] + ']');
    if (props['data-preset']) attrs.push('[data-preset=' + props['data-preset'] + ']');
    if (props['data-layout']) attrs.push('[data-layout=' + props['data-layout'] + ']');
    if (props.title) attrs.push('[title=' + props.title + ']');
    if (props.role) attrs.push('[role=' + props.role + ']');
    if (props.disabled) attrs.push('[disabled]');
    if (props['aria-disabled']) attrs.push('[aria-disabled=' + props['aria-disabled'] + ']');
    if (props['data-action']) attrs.push('[data-action=' + props['data-action'] + ']');
    if (props['data-plan']) attrs.push('[data-plan=' + props['data-plan'] + ']');
    if (props['data-plan-badge']) attrs.push('[data-plan-badge=' + props['data-plan-badge'] + ']');
    if (props['data-plan-warnings']) attrs.push('[data-plan-warnings=' + props['data-plan-warnings'] + ']');
    if (props['data-plan-disk']) attrs.push('[data-plan-disk=' + props['data-plan-disk'] + ']');
    if (props['data-skill-input']) attrs.push('[data-skill-input=' + props['data-skill-input'] + ']');
    if (props['data-plan-select']) attrs.push('[data-plan-select=' + props['data-plan-select'] + ']');
    if (props['data-plan-open']) attrs.push('[data-plan-open=' + props['data-plan-open'] + ']');
    if (props['data-plan-input']) attrs.push('[data-plan-input=' + props['data-plan-input'] + ']');
    if (typeof props.value === 'string') attrs.push('[value=' + props.value + ']');
    var line = pad + '<' + type + attrs.join('') + '>\n';
    var kids = props.children;
    if (kids === undefined) kids = node.children;
    if (kids === undefined) return line;
    return line + serializeTree(kids, (indent || 0) + 1);
  }

  // ─────────────────────────── browser bootstrap ───────────────────────────
  if (!root || !root.__ModuleLoader__ || typeof root.__ModuleLoader__.load !== 'function') return;

  root.__ModuleLoader__.load({
    id: 'dsh-control-panel',
    factory: function (require) {
      var module = { exports: {} };
      var exports = module.exports;
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

      var React = null;
      try {
        React = require('react') || null;
      } catch (error) {
        React = null;
      }

      var inject = ['slots', 'locale'];

      /**
       * Client plugin body: contribute the read-only Capabilities section to the
       * Settings panel. Absent React, slots or locale, the bundle does nothing.
       * @param ctx - client root context.
       */
      function apply(ctx) {
        if (!React || typeof React.createElement !== 'function') return;
        if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return;
        if (!ctx.locale || typeof ctx.locale.register !== 'function') return;
        var capabilities = createCapabilities(React);
        // The effect returns the dictionary disposer, so an HMR reload removes
        // the namespace before registering it again (register throws on a
        // duplicate locale).
        ctx.effect(function () {
          return ctx.locale.register(NS, { en: UI_en, ru: UI_ru });
        }, 'dsh-control-panel: settings dictionaries');
        var t = ctx.locale.bind(NS);
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register({
            name: 'settings.section',
            id: SECTION_ID,
            order: SECTION_ORDER,
            label: function () { return t('nav'); },
            locale: NS
          }, function () {
            return React.createElement(capabilities.CapabilitiesSection, { ctx: ctx, t: t });
          });
        });
      }

      exports.name = NS;
      exports.inject = inject;
      exports.apply = apply;
      return module.exports;
    }
  });
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : null);
