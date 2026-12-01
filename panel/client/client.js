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
  var EDIT_ENDPOINT = 'dshControl/edit';
  var APPLY_EDIT_ENDPOINT = 'dshControl/applyEdit';
  var PROGRESS_ENDPOINT = 'dshControl/applyProgress';
  var OVERVIEW_TIMEOUT_MS = 10000;
  /** Wall-clock budget of one apply: the CLI runs its validation gate. */
  var APPLY_TIMEOUT_MS = 240000;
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
    subtitleEdit: 'Switches for one preset: what is on, what will change, one apply',
    readOnly: 'Read-only',
    writeBadge: 'Edits the profile',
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
    viewOverview: 'Overview',
    viewEdit: 'Configure',
    configureRow: 'Configure',
    configureRowHint: 'Open the switches for {preset}',
    editHint: 'pick a preset, flip the switches, apply the batch',
    editPresetLabel: 'preset',
    editMcpTitle: 'MCP',
    editMcpMaster: 'MCP available',
    editServersExpand: 'per server',
    editServersEmpty: 'no MCP servers declared in this profile',
    editSkillsTitle: 'skills',
    editSkillsSearch: 'search by name',
    editSkillsEmpty: 'no skills found for this preset',
    editStateEnabled: 'on',
    editStateMasked: 'hidden by mask',
    editStateUnavailable: 'not in pools',
    editServerOn: 'available',
    editServerOff: 'hidden by policy',
    editServerHiddenByYou: 'hidden by you',
    editServerBlocked: 'turn MCP on first',
    editServerGlobal: 'switched off in mcp-manager',
    editSkillsCount: 'enabled {on} of {total}',
    editSkillsFilterOn: 'Enabled',
    editSkillsFilterAll: 'All',
    editSkillsFilterMasked: 'Masked',
    editSkillsNoneOn: 'none enabled',
    editSummaryOn: 'will be enabled:',
    editSummaryOff: 'will be disabled:',
    editSummaryNone: 'no changes yet',
    editApply: 'Apply changes',
    editApplying: 'applying…',
    editConfirmTitle: 'Apply these changes?',
    editConfirmBackup: 'a backup of cordis.patch.yml is made first, the patch is gated and an undo manifest is written',
    editConfirmYes: 'Apply',
    editConfirmNo: 'Cancel',
    editResultTitle: 'Applied',
    editBackup: 'backup',
    editSha: 'sha256',
    editCopyRollback: 'Copy rollback command',
    editCopied: 'copied',
    editRollbackHint: 'undo: dsh-control rollback --profile {profile}',
    editDiffTitle: 'show what will be written',
    editApplying: 'Writing…',
    editApplyingStage: {
      starting: 'Writing…',
      writing: 'Writing the patch…',
      'gate-config': 'Checking the config (attempt {attempt} of {attempts})',
      'gate-schema': 'Checking the schema (attempt {attempt} of {attempts})',
      verify: 'Checking what was written…',
    },
    editApplyingElapsed: 'elapsed {seconds} s, nothing to press — the apply is running',
    editStageSeconds: 'this stage: {seconds} s',
    editFailedTitle: 'Apply failed',
    editFailedHint: 'nothing was written: the switches are exactly as you left them — fix or retry',
    editFailedQuiet: 'the check did not finish in time: the profile is untouched, retry',
    editUnverifiedTitle: 'Written, not confirmed',
    editUnverifiedHint: 'the profile was changed, but the check after the write did not confirm it — the way out is the backup',
    editUnverifiedRollback: 'rollback command',
    editFailedCommand: 'the same command in a terminal',
    editCopyApplyCommand: 'Copy the command',
    editRetry: 'Retry',
    editDismiss: 'Dismiss',
    editRefresh: 'Read the profile again',
    editUnknownTitle: 'Result unknown',
    editUnknownHint: 'the process was stopped before it answered: the profile may or may not have been written — read it again before doing anything else',
    editBusyHint: 'another apply is running right now: nothing else was started',
  };

  var UI_ru = {
    nav: 'Возможности',
    title: 'Возможности',
    subtitle: 'Обзор конфигурации и последних замеров',
    subtitleEdit: 'Тумблеры одного пресета: что включено, что изменится, одно применение',
    readOnly: 'Read-only',
    writeBadge: 'Запись в профиль',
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
    viewOverview: 'Обзор',
    viewEdit: 'Настроить',
    configureRow: 'Настроить',
    configureRowHint: 'Открыть тумблеры пресета {preset}',
    editHint: 'выбери пресет, переключи тумблеры, примени пачку',
    editPresetLabel: 'пресет',
    editMcpTitle: 'MCP',
    editMcpMaster: 'MCP доступен',
    editServersExpand: 'по серверам',
    editServersEmpty: 'в этом профиле нет объявленных MCP-серверов',
    editSkillsTitle: 'скиллы',
    editSkillsSearch: 'поиск по имени',
    editSkillsEmpty: 'для этого пресета скиллы не найдены',
    editStateEnabled: 'включён',
    editStateMasked: 'скрыт маской',
    editStateUnavailable: 'нет в пулах',
    editServerOn: 'доступен',
    editServerOff: 'скрыт политикой',
    editServerHiddenByYou: 'скрыт вами',
    editServerBlocked: 'сначала включи MCP целиком',
    editServerGlobal: 'выключен в mcp-manager',
    editSkillsCount: 'включено {on} из {total}',
    editSkillsFilterOn: 'Включённые',
    editSkillsFilterAll: 'Все',
    editSkillsFilterMasked: 'Скрытые',
    editSkillsNoneOn: 'включённых нет',
    editSummaryOn: 'будет включено:',
    editSummaryOff: 'будет выключено:',
    editSummaryNone: 'изменений пока нет',
    editApply: 'Применить изменения',
    editApplying: 'применяю…',
    editConfirmTitle: 'Применить эти изменения?',
    editConfirmBackup: 'сначала резервная копия cordis.patch.yml, затем гейт и манифест отката',
    editConfirmYes: 'Применить',
    editConfirmNo: 'Отмена',
    editResultTitle: 'Применено',
    editBackup: 'резервная копия',
    editSha: 'sha256',
    editCopyRollback: 'Скопировать команду отката',
    editCopied: 'скопировано',
    editRollbackHint: 'откат: dsh-control rollback --profile {profile}',
    editDiffTitle: 'показать, что запишется',
    editApplying: 'Записываю…',
    editApplyingStage: {
      starting: 'Записываю…',
      writing: 'Записываю патч…',
      'gate-config': 'Проверяю конфиг (попытка {attempt} из {attempts})',
      'gate-schema': 'Проверяю схему (попытка {attempt} из {attempts})',
      verify: 'Проверяю, что записалось…',
    },
    editApplyingElapsed: 'прошло {seconds} с, нажимать больше нечего — применение идёт',
    editStageSeconds: 'этот этап: {seconds} с',
    editFailedTitle: 'Применение не удалось',
    editFailedHint: 'ничего не записано: тумблеры остались точно такими, как вы их поставили — исправьте или повторите',
    editFailedQuiet: 'проверка не завершилась вовремя: профиль не тронут, повторите',
    editUnverifiedTitle: 'Записано, но не подтверждено',
    editUnverifiedHint: 'профиль изменён, но проверка после записи не подтвердила результат — путь назад через резервную копию',
    editUnverifiedRollback: 'команда отката',
    editFailedCommand: 'та же команда в терминале',
    editCopyApplyCommand: 'Скопировать команду',
    editRetry: 'Повторить',
    editDismiss: 'Скрыть',
    editRefresh: 'Прочитать профиль заново',
    editUnknownTitle: 'Результат неизвестен',
    editUnknownHint: 'процесс остановлен до ответа: профиль мог быть записан, а мог и нет — сначала прочитайте его заново',
    editBusyHint: 'сейчас уже идёт другое применение: второе не запускалось',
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
  '.dcp-rowLink{align-self:flex-start;margin-top:3px;padding:0;border:0;background:none;color:inherit;font:inherit;font-size:11px;text-decoration:underline;text-underline-offset:2px;cursor:pointer;opacity:.8;}',
  '.dcp-rowLink:hover,.dcp-rowLink:focus-visible{opacity:1;}',
  // The control strip of the plan block: preset, action, value, build.
  '.dcp-planCtl{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px;margin:0 0 10px;}',
  '.dcp-planCtlItem{display:flex;flex-direction:column;gap:2px;min-width:0;}',
  '.dcp-planCtlWide{flex:1 1 160px;}',
  '.dcp-planCtlLabel{font-size:10px;text-transform:uppercase;letter-spacing:.05em;opacity:.6;}',
  '.dcp-select,.dcp-input{font:inherit;font-size:12px;padding:3px 6px;border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));border-radius:6px;background:transparent;color:inherit;min-width:0;}',
  '.dcp-views{display:flex;gap:4px;margin:8px 0 2px;}',
  '.dcp-view{padding:4px 10px;border-radius:999px;border:1px solid transparent;background:var(--dsw-alias-surface-secondary,rgba(140,140,140,.12));color:inherit;font:inherit;font-size:12px;cursor:pointer;}',
  '.dcp-viewActive{border-color:var(--dsw-alias-stroke-default,rgba(140,140,140,.5));background:var(--dsw-alias-surface-primary,transparent);font-weight:600;}',
  '.dcp-editor{display:flex;flex-direction:column;gap:8px;}',
  '.dcp-editHead{display:flex;align-items:center;gap:8px;}',
  '.dcp-editBlock{display:flex;flex-direction:column;gap:6px;}',
  '.dcp-editTitle{margin:4px 0 0;font-size:12px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;opacity:.75;}',
  '.dcp-editList{display:flex;flex-direction:column;gap:2px;max-height:260px;overflow-y:auto;padding-bottom:12px;scroll-padding-bottom:12px;}',
  '.dcp-editSkills{max-height:320px;}',
  '.dcp-editRow{display:grid;grid-template-columns:1fr auto auto;align-items:center;gap:8px;padding:3px 4px;border-radius:6px;}',
  '.dcp-editChanged{background:var(--dsw-alias-surface-secondary,rgba(140,140,140,.12));box-shadow:inset 2px 0 0 var(--dsw-alias-label-warning,#b58b00);}',
  '.dcp-editName{font-size:12px;overflow-wrap:anywhere;}',
  '.dcp-editState{font-size:11px;opacity:.7;}',
  '.dcp-editState.dcp-on{color:var(--dsw-alias-label-success,#1a7f37);opacity:.95;}',
  '.dcp-editState.dcp-off{color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
  '.dcp-switch{position:relative;width:32px;height:18px;border-radius:999px;border:1px solid var(--dsw-alias-stroke-default,rgba(140,140,140,.5));background:var(--dsw-alias-surface-secondary,rgba(140,140,140,.2));cursor:pointer;padding:0;}',
  '.dcp-switch[aria-checked="true"]{background:var(--dsw-alias-label-success,#1a7f37);border-color:transparent;}',
  '.dcp-switchKnob{position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-surface-primary,#fff);transition:left .12s ease;}',
  '.dcp-switch[aria-checked="true"] .dcp-switchKnob{left:16px;}',
  '.dcp-editSummary{display:flex;flex-direction:column;gap:2px;font-size:12px;}',
  '.dcp-editSummaryRow{display:flex;gap:6px;align-items:baseline;}',
  '.dcp-editSummaryLabel{opacity:.7;}',
  '.dcp-editSummaryValue{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;}',
  '.dcp-editActions{display:flex;gap:8px;align-items:center;}',
  '.dcp-details{margin-top:6px;}',
  '.dcp-summary{cursor:pointer;font-size:12px;opacity:.8;}',
  '.dcp-resultList{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:6px 0;font-size:11px;}',
  '.dcp-stage{display:flex;flex-direction:column;gap:2px;border-color:var(--dsw-alias-border-secondary,rgba(140,140,140,.5));background:var(--dsw-alias-surface-secondary,Canvas);}',
  '.dcp-stageLine{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;}',
  '.dcp-stageText{font-weight:600;}',
  '.dcp-stageSeconds{font-variant-numeric:tabular-nums;opacity:.9;}',
  '.dcp-stageElapsed{font-size:12px;opacity:.75;}',
  '.dcp-failure{border-color:var(--dsw-alias-label-warning,#b58b00);}',
  '.dcp-failureList{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px;font-size:12px;}',
  '.dcp-failureCommand{display:flex;flex-direction:column;gap:2px;min-width:0;}',
  '.dcp-failureCommand code{overflow-wrap:anywhere;}',
  '.dcp-failure pre{max-height:180px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;}',
  '.dcp-editFooter{position:sticky;bottom:0;z-index:2;display:flex;flex-direction:column;gap:6px;margin:4px -12px -10px;padding:10px 12px calc(10px + env(safe-area-inset-bottom, 0px));background:var(--dsw-alias-surface-primary,Canvas);border-top:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));box-shadow:0 -10px 16px -12px rgba(0,0,0,.45);border-radius:0 0 10px 10px;}',
  '.dcp-editCount{font-weight:400;text-transform:none;letter-spacing:0;opacity:.75;font-size:12px;}',
  '.dcp-chips{display:flex;flex-wrap:wrap;gap:4px;}',
  '.dcp-chip{padding:2px 9px;border-radius:999px;border:1px solid var(--dsw-alias-stroke-default,rgba(140,140,140,.45));background:transparent;color:inherit;font:inherit;font-size:11px;cursor:pointer;}',
  '.dcp-chipActive{background:var(--dsw-alias-surface-secondary,rgba(140,140,140,.18));border-color:var(--dsw-alias-stroke-default,rgba(140,140,140,.7));font-weight:600;}',
  '.dcp-badgeWrite{border-color:var(--dsw-alias-label-warning,#b58b00);color:var(--dsw-alias-label-warning,#b58b00);}',
  '.dcp-editState.dcp-muted{opacity:.55;}',
  '.dcp-editRow[data-changed=true] .dcp-editName{font-weight:600;}',
  '.dcp-resultList dt{opacity:.7;}',
  '.dcp-resultList dd{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;}',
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
   * Build the section component against one React instance.
   * @param React - the shell's React (createElement/useState/useEffect only).
   * @param options - optional `overviewTimeoutMs` override (tests use a short budget).
   * @returns `{CapabilitiesSection, content}` — the component the slot renders.
   */
  /**
   * Debounce bookkeeping for the editor's plan requests.
   *
   * A token keeps a late answer from overwriting a newer batch, and the timer
   * list keeps a burst of switch clicks down to one request. It lives outside
   * React state on purpose: neither value is rendered.
   */
  var editorPlanState = { token: 0, timers: [] };

  function createCapabilities(React, options) {
    var overviewTimeoutMs = options && typeof options.overviewTimeoutMs === 'number'
      ? options.overviewTimeoutMs
      : OVERVIEW_TIMEOUT_MS;
    // Applying runs the CLI validation gate, so it gets its own, longer budget.
    var applyTimeoutMs = options && typeof options.applyTimeoutMs === 'number'
      ? options.applyTimeoutMs
      : APPLY_TIMEOUT_MS;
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

    /**
     * Ask the Host what the running apply is doing.
     *
     * One cheap call, no timeout of its own: a missing answer only means the stage
     * line keeps its previous words. The screen polls this while a write is in
     * flight, so the reader sees the gate's real attempts instead of a spinner.
     * @param ctx - plugin context, used to reach the Connection transport.
     * @returns `{job}` or `{error}`; `job` is null when nothing runs.
     */
    function callProgress(ctx) {
      var connection = undefined;
      if (ctx && typeof ctx.get === 'function') connection = ctx.get('connection');
      if (!connection && ctx) connection = ctx.connection;
      var rpc = connection && connection.rpc;
      if (!rpc || typeof rpc.call !== 'function') return Promise.resolve({ error: null, job: null });
      return Promise.resolve()
        .then(function () { return rpc.call(API_CHANNEL, PROGRESS_ENDPOINT, { args: {} }); })
        .then(
          function (result) {
            var inner = result && result.ok === false ? null : (result ? result.value : null);
            var payload = inner && inner.ok === false ? null : (inner ? inner.value : null);
            return { error: null, job: payload && payload.job ? payload.job : null };
          },
          function () { return { error: null, job: null }; }
        );
    }

    /**
     * Ask the Host to plan or apply one batch edit.
     *
     * The wire carries strings only (the typert gateway refuses object
     * parameters), so the switches travel as `name=on,name2=off`. `apply` decides
     * which endpoint is called; the planning endpoint can never write.
     * @param ctx - plugin context, used to reach the Connection transport.
     * @param request - `{preset, mcp, servers, skills}` with plain values.
     * @param timeoutMs - wall-clock budget; applying runs the CLI gate.
     * @param apply - true to write, false to plan.
     * @returns the endpoint answer, or a diagnostic object.
     */
    function callEdit(ctx, request, timeoutMs, apply) {
      var connection = undefined;
      if (ctx && typeof ctx.get === 'function') connection = ctx.get('connection');
      if (!connection && ctx) connection = ctx.connection;
      var rpc = connection && connection.rpc;
      if (!rpc || typeof rpc.call !== 'function') {
        return Promise.resolve({
          ok: false,
          error: { code: 'remote-unavailable', message: 'Транспорт Connection недоступен на этом хосте' }
        });
      }
      var encode = function (list) {
        return (list || [])
          .map(function (entry) { return String(entry.name) + '=' + (entry.value ? 'on' : 'off'); })
          .join(',');
      };
      var args = {
        preset: String(request.preset || ''),
        mcp: request.mcp === null || request.mcp === undefined ? '' : String(request.mcp),
        servers: encode(request.servers),
        skills: encode(request.skills)
      };
      var timer = null;
      var timeout = new Promise(function (resolve) {
        timer = setTimeout(function () {
          resolve({
            ok: false,
            error: {
              code: 'remote-timeout',
              message: 'Хост не ответил за ' + String(Math.round(timeoutMs / 100) / 10) + ' с'
            }
          });
        }, timeoutMs);
      });
      var endpoint = apply ? APPLY_EDIT_ENDPOINT : EDIT_ENDPOINT;
      var call = Promise.resolve()
        .then(function () { return rpc.call(API_CHANNEL, endpoint, { args: args }); })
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
     * The row carries no plan and no selectors: it is a doorway into the editor
     * for that one preset, which is where every switch lives.
     * @param preset - screen row of one preset.
     * @param t - translator.
     * @param actions - `{onConfigurePreset}` handler.
     * @returns the link node.
     */
    function configureLink(preset, t, actions) {
      return h('button', {
        type: 'button',
        className: 'dcp-rowLink',
        'data-action': 'configure-preset',
        'data-configure-preset': String(preset.id),
        title: fill(t('configureRowHint'), { preset: preset.id }),
        onClick: function () { actions.onConfigurePreset(preset.id); }
      }, t('configureRow'));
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
              cell(t('colMcp'), mcpValue(preset, t, servers).concat([configureLink(preset, t, actions)]))
            ]);
          }))
        ])
      ]);
    }

    /**
     * The two halves of the pending batch, each on its own row.
     *
     * They used to be four spans in a wrapping flex row, and with an empty half
     * the label of the next row butted against the value of the previous one
     * («будет включено: MCP будет выключено: —»). An empty half now says so in its
     * own row, so the two statements never touch.
     * @param changed - `{on, off}` names.
     * @param t - translator.
     * @param scope - `summary` or `confirm`, for the data attributes.
     * @returns one row per half.
     */
    function summaryRows(changed, t, scope) {
      var on = changed.on.length === 0 ? '—' : changed.on.join(', ');
      var off = changed.off.length === 0 ? '—' : changed.off.join(', ');
      return [
        h('div', { className: 'dcp-editSummaryRow', 'data-edit-summary-row': 'on' }, [
          h('span', { className: 'dcp-editSummaryLabel' }, t('editSummaryOn')),
          h('span', {
            className: 'dcp-editSummaryValue',
            'data-edit-summary-on': scope === 'summary' ? 'true' : 'confirm'
          }, on)
        ]),
        h('div', { className: 'dcp-editSummaryRow', 'data-edit-summary-row': 'off' }, [
          h('span', { className: 'dcp-editSummaryLabel' }, t('editSummaryOff')),
          h('span', {
            className: 'dcp-editSummaryValue',
            'data-edit-summary-off': scope === 'summary' ? 'true' : 'confirm'
          }, off)
        ])
      ];
    }

    /**
     * The stage line of a running apply.
     *
     * The words come from the Host's own record of the CLI's stderr, so they name
     * the step that is actually running. Before the first stage arrives the panel
     * says "writing", which is what the process is doing by definition, and the
     * elapsed seconds are shown so a long gate reads as work, not as a hang.
     * @param editorState - the editor, holding `stage` and `applyStartedAt`.
     * @param t - translator.
     * @returns the stage line, or null when nothing is running.
     */
    function applyStageView(editorState, t) {
      var job = editorState.stage || null;
      var name = job === null ? 'starting' : String(job.stage || 'starting');
      var words = (t('editApplyingStage') || {})[name] || t('editApplying');
      var text = fill(String(words), {
        attempt: String(job === null ? 1 : job.attempt ?? 1),
        attempts: String(job === null ? 1 : job.attempts ?? 1)
      });
      var startedAt = editorState.applyStartedAt || null;
      var seconds = startedAt === null ? 0 : Math.max(0, Math.round((Date.now() - startedAt) / 1000));
      // The gate can spend a minute inside one step, so the step carries its own
      // seconds: "checking the schema, 59 s" says the process is alive, while a
      // total alone cannot tell work from a hang.
      var stageStartedAt = editorState.stageStartedAt || startedAt;
      var stageSeconds = stageStartedAt === null || stageStartedAt === undefined
        ? 0
        : Math.max(0, Math.round((Date.now() - stageStartedAt) / 1000));
      return h('div', {
        className: 'dcp-plan dcp-stage',
        'data-plan': 'applying',
        'data-stage': name,
        'data-stage-attempt': String(job === null ? 1 : job.attempt ?? 1),
        'data-stage-attempts': String(job === null ? 1 : job.attempts ?? 1),
        role: 'status',
        'aria-live': 'polite'
      }, [
        h('div', { className: 'dcp-stageLine' }, [
          h('span', { className: 'dcp-stageText', 'data-stage-text': name }, text),
          h('span', { className: 'dcp-stageSeconds', 'data-stage-seconds': 'true' },
            fill(String(t('editStageSeconds')), { seconds: String(stageSeconds) }))
        ]),
        h('span', { className: 'dcp-stageElapsed', 'data-stage-elapsed': 'true' },
          fill(String(t('editApplyingElapsed')), { seconds: String(seconds) }))
      ]);
    }

    /**
     * One failed apply, drawn from the answer alone.
     *
     * Three shapes, because the reader's next move differs:
     *   - `write-unverified` — the profile was written but the check after the
     *     write did not confirm it: the way out is the backup, not a retry;
     *   - a gate refusal — nothing was written, the batch is intact, retry is safe;
     *   - anything else (`remote-failed`, `timeout`) — the state is unknown, so
     *     both the retry and the command for a terminal are offered.
     * @param editorState - the editor, holding `error` and the failed payload.
     * @param t - translator.
     * @param handlers - `{onRetryApply, onDismissError, onCopyRollback}`.
     * @returns the failure block.
     */
    function applyFailure(editorState, t, handlers) {
      var error = editorState.error || {};
      var code = String(error.code || '?');
      var unverified = code === 'write-unverified' || editorState.unverified === true;
      // A killed process and a busy slot are not "the patch was rejected": the
      // first may have written anything, the second means nothing ran at all.
      var unknown = code === 'timeout';
      var busy = code === 'apply-busy';
      var reasons = Array.isArray(error.reasons) ? error.reasons : [];
      var command = String(error.command || (editorState.failed && editorState.failed.payload ? (editorState.failed.payload.command || '') : ''));
      var rollback = String(error.rollback || editorState.rollback || '');
      var title = unverified
        ? t('editUnverifiedTitle')
        : unknown
          ? t('editUnknownTitle')
          : t('editFailedTitle');
      var hint = unverified
        ? t('editUnverifiedHint')
        : unknown
          ? t('editUnknownHint')
          : busy
            ? t('editBusyHint')
            : error.code === 'gate-engine-quiet' ? t('editFailedQuiet') : t('editFailedHint');
      return h('div', {
        className: 'dcp-plan dcp-failure' + (unverified ? ' dcp-failureWarn' : ''),
        'data-plan': unverified ? 'unverified' : 'failed',
        ref: handlers.attachFailure,
        role: 'alert'
      }, [
        h('h3', { className: 'dcp-planTitle' }, title + ': ' + code),
        h('p', { className: 'dcp-planHint' }, hint),
        h('div', { className: 'dcp-code', 'data-failure-message': 'message' }, String(error.message || '')),
        reasons.length > 0
          ? h('ul', { className: 'dcp-failureList' }, reasons.slice(0, 8).map(function (line, index) {
            return h('li', { key: String(index) }, String(line));
          }))
          : null,
        command.length > 0
          ? h('div', { className: 'dcp-failureCommand' }, [
            h('span', { className: 'dcp-note' }, t('editFailedCommand')),
            h('code', { className: 'dcp-code', 'data-failure-command': 'command' }, command)
          ])
          : null,
        rollback.length > 0
          ? h('div', { className: 'dcp-failureCommand' }, [
            h('span', { className: 'dcp-note' }, t('editUnverifiedRollback')),
            h('code', { className: 'dcp-code', 'data-failure-rollback': 'rollback' }, rollback)
          ])
          : null,
        error.stderr
          ? h('details', { className: 'dcp-details', 'data-failure-stderr': 'open' }, [
            h('summary', null, t('errorStderr')),
            h('pre', { className: 'dcp-code' }, String(error.stderr))
          ])
          : null,
        h('div', { className: 'dcp-editActions' }, [
          // Retry only where a retry is honest: the write was refused outright and
          // the batch is still intact. A written-but-unconfirmed profile or a
          // killed process must not be retried blindly.
          unverified || unknown || busy
            ? null
            : h('button', {
              type: 'button',
              className: 'dcp-btn',
              'data-action': 'retry-apply',
              onClick: function () { handlers.onRetryApply(); }
            }, t('editRetry')),
          unverified && rollback.length > 0
            ? h('button', {
              type: 'button',
              className: 'dcp-btn',
              'data-action': 'copy-rollback',
              'data-rollback-command': rollback,
              onClick: function () { handlers.onCopyRollback(rollback); }
            }, editorState.copied ? t('editCopied') : t('editCopyRollback'))
            : null,
          // The unknown state is resolved by reading the profile, not by writing.
          unknown || busy
            ? h('button', {
              type: 'button',
              className: 'dcp-btn',
              'data-action': 'refresh-overview',
              onClick: function () { handlers.onRefreshOverview(); }
            }, t('editRefresh'))
            : null,
          command.length > 0 && !unverified
            ? h('button', {
              type: 'button',
              className: 'dcp-rowLink',
              'data-action': 'copy-apply-command',
              'data-apply-command': command,
              onClick: function () { handlers.onCopyApplyCommand(command); }
            }, t('editCopyApplyCommand'))
            : null,
          h('button', {
            type: 'button',
            className: 'dcp-rowLink',
            'data-action': 'dismiss-error',
            onClick: function () { handlers.onDismissError(); }
          }, t('editDismiss'))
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

    /** Whether a preset's deny list masks one MCP server. */
    function serverMasked(deny, server) {
      var list = deny || [];
      for (var index = 0; index < list.length; index += 1) {
        var pattern = String(list[index]);
        if (pattern === '$mcp' || pattern === 'mcp__*') return true;
        if (pattern === 'mcp__' + String(server) + '__*') return true;
      }
      return false;
    }

    /** Whether the whole MCP surface is denied for a preset. */
    function mcpWholeHidden(deny) {
      for (var index = 0; index < (deny || []).length; index += 1) {
        var pattern = String(deny[index]);
        if (pattern === '$mcp' || pattern === 'mcp__*') return true;
      }
      return false;
    }

    /**
     * The batch a switch grid describes: what will be on and what will be off.
     *
     * Pure on purpose: the same function backs the live screen and the tests, so
     * "the summary is the difference" is checked once, not twice.
     * @param draft - `{preset, mcp, servers, skills}` with only the switches the reader moved.
     * @param facts - `{deny, skills}` of the preset as the Host reported them.
     * @returns `{on, off}` name lists, `MCP` standing for the master switch.
     */
    function summarizeBatch(draft, facts) {
      var deny = (facts && facts.deny) || [];
      var mcpHidden = mcpWholeHidden(deny);
      var on = [];
      var off = [];
      var mcp = draft && draft.mcp !== undefined ? draft.mcp : null;
      if (mcp !== null && mcp !== undefined) {
        // The fact is "MCP is open"; the wish is the switch. Only a difference
        // between them belongs in the summary.
        var wanted = mcp === 'on';
        var factsOn = !mcpHidden;
        if (wanted !== factsOn) (wanted ? on : off).push('MCP');
      }
      // A per-server switch only means something while MCP itself is open: with
      // the whole surface masked the CLI keeps `$mcp`, so promising "this server
      // on" would be a lie.
      var mcpOpen = (mcp === 'on') || (mcp === null || mcp === undefined) ? (mcp === 'on' || !mcpHidden) : false;
      Object.keys((draft && draft.servers) || {}).forEach(function (server) {
        if (!mcpOpen) return;
        var serverFactsOn = !mcpHidden && !serverMasked(deny, server);
        if (draft.servers[server] !== serverFactsOn) (draft.servers[server] ? on : off).push(server);
      });
      Object.keys((draft && draft.skills) || {}).forEach(function (name) {
        var entry = ((facts && facts.skills) || []).filter(function (item) { return item.name === name; })[0] || null;
        var skillFactsOn = entry !== null && entry.state === 'enabled';
        if (draft.skills[name] !== skillFactsOn) (draft.skills[name] ? on : off).push(name);
      });
      return { on: on, off: off };
    }

    /**
     * One switch row: the label, the state label and the toggle itself.
     *
     * The toggle is a real `<button role="switch">` with `aria-checked`, so a
     * keyboard user and a test can both read its state without guessing from a
     * class name.
     * @param options - `{key, label, stateLabel, stateClass, on, changed, onChange, disabled}`.
     * @returns a row element.
     */
    function switchRow(options) {
      return h('div', {
        className: 'dcp-editRow' + (options.changed ? ' dcp-editChanged' : ''),
        'data-edit-row': options.key,
        'data-changed': options.changed ? 'true' : 'false'
      }, [
        h('span', { className: 'dcp-editName', title: options.label }, options.label),
        h('span', {
          className: 'dcp-editState ' + (options.stateClass || ''),
          'data-edit-state': options.stateClass === 'dcp-on' ? 'on' : options.stateClass === 'dcp-muted' ? 'muted' : 'off',
          // The reason is explained once under the heading and kept in the
          // switch's tooltip; an empty caption does not need its own tooltip.
          title: options.stateLabel === '' ? '' : (options.disabledReason || '')
        }, options.stateLabel),
        h('button', {
          type: 'button',
          role: 'switch',
          className: 'dcp-switch',
          'aria-checked': options.on ? 'true' : 'false',
          'aria-label': options.label,
          title: options.disabledReason || options.label,
          disabled: options.disabled === true,
          'data-action': 'toggle',
          'data-edit-key': options.key,
          onClick: options.disabled === true ? null : function () { options.onChange(options.key, !options.on); }
        }, [h('span', { className: 'dcp-switchKnob' })])
      ]);
    }

    /**
     * The editor screen: preset on top, then MCP, then the skill list.
     *
     * It is a form over one batch: every switch only edits local state, and the
     * summary at the bottom is the difference between that state and the facts the
     * Host reported. Nothing is sent until the reader presses the button.
     * @param editorState - `{preset, mcp, servers, skills, search, phase, result, error, confirm, copied, changed, mcpChanged}`.
     * @param model - the overview model the switches start from.
     * @param t - translator.
     * @param handlers - callbacks of the section.
     * @returns the editor blocks, top to bottom.
     */
    function editorPanel(editorState, model, t, handlers) {
      var presets = model && Array.isArray(model.presets) ? model.presets : [];
      var current = presets.filter(function (item) { return item && item.id === editorState.preset; })[0] || presets[0] || null;
      var facts = current && current.editor ? current.editor : { deny: [], skills: [] };
      var servers = model && model.servers ? model.servers : { enabled: [], disabled: [] };
      var globalOff = (servers.enabled || []).length === 0 && (servers.disabled || []).length > 0;
      var changed = editorState.changed || { on: [], off: [] };
      var blocks = [];

      var head = h('div', { className: 'dcp-editHead' }, [
        h('label', { className: 'dcp-planCtlLabel', htmlFor: 'dcp-edit-preset' }, t('editPresetLabel')),
        h('select', {
          id: 'dcp-edit-preset',
          className: 'dcp-select',
          'data-edit-select': 'preset',
          value: editorState.preset || '',
          onChange: function (event) { handlers.onEditorPreset(event.target.value); }
        }, presets.map(function (item) {
          return h('option', { value: item.id, selected: item.id === editorState.preset }, item.id);
        }))
      ]);

      var mcpHidden = mcpWholeHidden(facts.deny);
      var masterOn = editorState.mcp === null || editorState.mcp === undefined ? !mcpHidden : editorState.mcp === 'on';
      var masterChanged = editorState.mcpChanged === true;
      var mcpBlock = [
        h('h3', { className: 'dcp-editTitle' }, t('editMcpTitle')),
        h('div', {
          className: 'dcp-editRow' + (masterChanged ? ' dcp-editChanged' : ''),
          'data-edit-row': 'mcp',
          'data-changed': masterChanged ? 'true' : 'false'
        }, [
          h('span', { className: 'dcp-editName' }, t('editMcpMaster')),
          h('span', { className: 'dcp-editState ' + (masterOn ? 'dcp-on' : 'dcp-off') },
            masterOn ? t('editServerOn') : t('editServerOff')),
          h('button', {
            type: 'button',
            role: 'switch',
            className: 'dcp-switch',
            'aria-checked': masterOn ? 'true' : 'false',
            'aria-label': t('editMcpMaster'),
            'data-action': 'toggle-mcp',
            disabled: editorState.phase === 'applying',
            onClick: function () { handlers.onToggleMcp(!masterOn); }
          }, [h('span', { className: 'dcp-switchKnob' })])
        ])
      ];
      // One reason, stated once under the heading: repeating "turn MCP on first"
      // next to every server turned a list into a wall of identical text.
      if (!masterOn) {
        mcpBlock.push(h('p', {
          className: 'dcp-planHint',
          'data-edit-note': 'servers-blocked'
        }, t('editServerBlocked')));
      } else if (globalOff) {
        mcpBlock.push(h('p', { className: 'dcp-planHint', 'data-edit-note': 'servers-global' }, t('editServerGlobal')));
      }

      // The deny list the *wish* implies: turning the master on lifts `$mcp`
      // immediately in the screen, so the server switches below react to what is
      // about to be written rather than to the file that is still on disk.
      var effectiveDeny = editorState.mcp === 'on'
        ? (facts.deny || []).filter(function (pattern) { return !mcpWholeHidden([pattern]); })
        : editorState.mcp === 'off'
          ? ['$mcp']
          : facts.deny || [];
      var effectiveHidden = mcpWholeHidden(effectiveDeny);
      // Per-server switches only make sense because the policy can mask one
      // server by its tool-name prefix; the plugin test proves that, so the list
      // is not a promise the engine cannot keep.
      //
      // The switch means "this server reaches the model". When the master switch
      // is on and the policy does not mention the server, it is on — that is why
      // the list starts fully green instead of contradicting the master.
      var allServers = [].concat(servers.enabled || [], servers.disabled || []);
      if (allServers.length > 0) {
        var serverRows = allServers.map(function (server) {
          var globallyOff = (servers.disabled || []).indexOf(server) >= 0;
          var maskedHere = serverMasked(effectiveDeny, server) && !effectiveHidden;
          var factsOn = !effectiveHidden && !serverMasked(effectiveDeny, server);
          var touched = Object.prototype.hasOwnProperty.call(editorState.servers || {}, server);
          var value = touched ? editorState.servers[server] === true : factsOn;
          var label;
          if (globallyOff && !touched) label = t('editServerGlobal');
          else if (touched && !value) label = t('editServerHiddenByYou');
          else if (value) label = t('editServerOn');
          else label = maskedHere ? t('editServerOff') : t('editServerHiddenByYou');
          return switchRow({
            key: 'server:' + String(server),
            label: String(server),
            // The reason lives under the heading; a row is a name and a switch.
            stateLabel: masterOn ? label : '',
            stateClass: globallyOff ? 'dcp-muted' : value && masterOn ? 'dcp-on' : 'dcp-off',
            on: masterOn && !globallyOff ? value : false,
            changed: touched && value !== factsOn,
            disabled: !masterOn || globallyOff || editorState.phase === 'applying',
            disabledReason: !masterOn ? t('editServerBlocked') : globallyOff ? t('editServerGlobal') : null,
            onChange: handlers.onToggleServer
          });
        });
        mcpBlock.push(h('details', { className: 'dcp-details', 'data-edit-details': 'servers', open: true }, [
          h('summary', { className: 'dcp-summary' }, t('editServersExpand')),
          h('div', { className: 'dcp-editList' }, serverRows)
        ]));
      } else {
        mcpBlock.push(h('p', { className: 'dcp-planHint' }, t('editServersEmpty')));
      }

      var catalog = Array.isArray(facts.skills) ? facts.skills : [];
      var search = String(editorState.search || '').trim().toLowerCase();
      var filter = editorState.filter === 'all' || editorState.filter === 'masked' ? editorState.filter : 'on';
      var skillState = function (entry) {
        var touched = Object.prototype.hasOwnProperty.call(editorState.skills || {}, entry.name);
        var factsOn = entry.state === 'enabled';
        var value = touched ? editorState.skills[entry.name] === true : factsOn;
        return { touched: touched, factsOn: factsOn, value: value };
      };
      var enabledCount = catalog.filter(function (entry) { return skillState(entry).value; }).length;
      // A search is a question about the whole catalogue, so it ignores the chips;
      // the chips are a lens on "what is on", not a second filter on top of it.
      var searching = search.length > 0;
      var visible = catalog.filter(function (entry) {
        var state = skillState(entry);
        if (searching) return String(entry.name).toLowerCase().indexOf(search) >= 0;
        if (filter === 'all') return true;
        if (filter === 'masked') return !state.value && entry.state === 'masked';
        return state.value;
      });
      // Enabled first, then the ones the reader changed, then masked, then the
      // skills this preset cannot reach at all.
      // Enabled first, then what the reader changed, then masked, then the
      // skills this preset cannot reach at all.
      var rank = function (entry) {
        var state = skillState(entry);
        if (state.value) return 0;
        if (state.touched) return 1;
        return entry.state === 'masked' ? 2 : 3;
      };
      visible = visible.slice().sort(function (left, right) {
        var byRank = rank(left) - rank(right);
        if (byRank !== 0) return byRank;
        return String(left.name).localeCompare(String(right.name));
      });
      var skillRows = visible.map(function (entry) {
        var state = skillState(entry);
        var reason = entry.state === 'unavailable' ? t('editStateUnavailable') : entry.state === 'masked' ? t('editStateMasked') : '';
        return switchRow({
          key: 'skill:' + entry.name,
          label: entry.name,
          stateLabel: state.value ? t('editStateEnabled') : entry.state === 'unavailable' ? t('editStateUnavailable') : t('editStateMasked'),
          stateClass: state.value ? 'dcp-on' : entry.state === 'unavailable' ? 'dcp-muted' : 'dcp-off',
          on: state.value,
          changed: state.touched && state.value !== state.factsOn,
          disabled: editorState.phase === 'applying',
          disabledReason: reason,
          onChange: handlers.onToggleSkill
        });
      });

      var chip = function (kind, label, count) {
        return h('button', {
          type: 'button',
          className: 'dcp-chip' + (filter === kind && !searching ? ' dcp-chipActive' : ''),
          'aria-pressed': filter === kind && !searching ? 'true' : 'false',
          'data-action': 'skills-filter',
          'data-edit-filter': kind,
          onClick: function () { handlers.onFilter(kind); }
        }, label + (count === undefined ? '' : ' ' + String(count)));
      };

      var skillsBlock = [
        h('h3', { className: 'dcp-editTitle' }, [
          t('editSkillsTitle'),
          h('span', { className: 'dcp-editCount', 'data-edit-count': 'skills' },
            ' · ' + fill(t('editSkillsCount'), { on: String(enabledCount), total: String(catalog.length) }))
        ]),
        h('div', { className: 'dcp-chips', role: 'group' }, [
          chip('on', t('editSkillsFilterOn'), enabledCount),
          chip('all', t('editSkillsFilterAll'), catalog.length),
          chip('masked', t('editSkillsFilterMasked'), catalog.filter(function (entry) {
            var state = skillState(entry);
            return !state.value && entry.state === 'masked';
          }).length)
        ]),
        h('input', {
          type: 'search',
          className: 'dcp-input',
          placeholder: t('editSkillsSearch'),
          value: editorState.search || '',
          'data-plan-input': 'skills-filter',
          'data-edit-search': 'skills',
          onChange: function (event) { handlers.onSearch(event.target.value); }
        }),
        skillRows.length === 0
          ? h('p', { className: 'dcp-planHint' }, catalog.length === 0 ? t('editSkillsEmpty') : searching ? t('editSkillsEmpty') : t('editSkillsNoneOn'))
          : h('div', { className: 'dcp-editList dcp-editSkills', 'data-edit-list': 'skills' }, skillRows)
      ];

      var summary = changed.on.length === 0 && changed.off.length === 0
        ? h('div', { className: 'dcp-editSummary', 'data-edit-summary': 'none' },
          h('span', { className: 'dcp-editSummaryLabel' }, t('editSummaryNone')))
        : h('div', { className: 'dcp-editSummary', 'data-edit-summary': 'changes' },
          summaryRows(changed, t, 'summary'));

      // The footer is pinned: after the first switch the summary and the apply
      // button must be visible without scrolling to the bottom of a long list.
      var busy = editorState.phase === 'applying';
      var stageView = busy ? applyStageView(editorState, t) : null;
      var footer = h('div', { className: 'dcp-editFooter', 'data-edit-footer': 'summary' }, [
        // The stage line is part of the pinned footer: the summary stays exactly
        // where it was, and the words change in place instead of a spinner.
        stageView,
        summary,
        h('div', { className: 'dcp-editActions' }, [
        h('button', {
          type: 'button',
          className: 'dcp-planBuild',
          'data-action': 'apply-edit',
          // While the write runs the button is inert: a second press would either
          // queue a second process or look like nothing happened.
          disabled: busy || (changed.on.length === 0 && changed.off.length === 0),
          'data-busy': busy ? 'true' : 'false',
          onClick: function () { if (!busy) handlers.onOpenConfirm(); }
        }, busy ? t('editApplying') : t('editApply')),
        // "Cancel" drops an unstarted batch. During a write there is nothing to
        // drop — the process is already running — so the button is absent, not
        // merely disabled: an inert control here would read as "I can still stop it".
        busy || (changed.on.length === 0 && changed.off.length === 0)
          ? null
          : h('button', {
            type: 'button',
            className: 'dcp-rowLink',
            'data-action': 'reset-edit',
            onClick: function () { handlers.onReset(); }
          }, t('editConfirmNo'))
        ])
      ]);

      blocks.push(h('div', {
        className: 'dcp-plan dcp-editor',
        'data-plan': 'editor',
        'data-editor-preset': editorState.preset || ''
      }, [
        head,
        h('p', { className: 'dcp-planHint' }, t('editHint')),
        h('div', { className: 'dcp-editBlock' }, mcpBlock),
        h('div', { className: 'dcp-editBlock' }, skillsBlock),
        footer
      ]));

      if (editorState.confirm) {
        blocks.push(h('div', { className: 'dcp-plan dcp-confirm', 'data-plan': 'confirm' }, [
          h('h3', { className: 'dcp-planTitle' }, t('editConfirmTitle')),
          h('p', { className: 'dcp-planHint' }, t('editConfirmBackup')),
          h('div', { className: 'dcp-editSummary', 'data-edit-summary': 'confirm' },
            summaryRows(changed, t, 'confirm')),
          h('div', { className: 'dcp-editActions' }, [
            h('button', {
              type: 'button',
              className: 'dcp-planBuild',
              'data-action': 'confirm-edit',
              disabled: editorState.phase === 'applying',
              onClick: function () { handlers.onApply(); }
            }, t('editConfirmYes')),
            h('button', {
              type: 'button',
              className: 'dcp-rowLink',
              'data-action': 'cancel-edit',
              onClick: function () { handlers.onCancelConfirm(); }
            }, t('editConfirmNo'))
          ])
        ]));
      }

      if (editorState.error) {
        // A failed apply keeps every switch where the reader put it and shows the
        // failure until it is retried or dismissed: a message that vanishes is a
        // message nobody can act on.
        blocks.push(applyFailure(editorState, t, handlers));
      }

      if (editorState.result) {
        var result = editorState.result;
        var command = fill(t('editRollbackHint'), { profile: String(result.profile || '') });
        blocks.push(h('div', { className: 'dcp-plan dcp-result', 'data-plan': 'applied' }, [
          h('h3', { className: 'dcp-planTitle' }, t('editResultTitle')),
          h('dl', { className: 'dcp-resultList' }, [
            h('dt', {}, 'changed'),
            h('dd', { 'data-result': 'changed' }, String(result.changedCount === undefined ? '—' : result.changedCount)),
            h('dt', {}, t('editBackup')),
            h('dd', { 'data-result': 'backup' }, String(result.backup || '—')),
            h('dt', {}, t('editSha')),
            h('dd', { 'data-result': 'sha' }, String(result.sha256Before || '—') + ' → ' + String(result.sha256After || '—'))
          ]),
          h('button', {
            type: 'button',
            className: 'dcp-rowLink',
            'data-action': 'copy-rollback',
            'data-rollback-command': command,
            onClick: function () { handlers.onCopyRollback(command); }
          }, editorState.copied ? t('editCopied') : t('editCopyRollback'))
        ]));
      }

      return blocks;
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
      var view = state.view === 'edit' ? 'edit' : 'overview';
      var head = [
        h('div', { className: 'dcp-head' }, [
          h('h2', { className: 'dcp-title' }, t('title')),
          // The badge must not lie: the editor writes, the overview does not.
          h('span', {
            className: view === 'edit' ? 'dcp-badge dcp-badgeWrite' : 'dcp-badge',
            'data-badge': view === 'edit' ? 'write' : 'read'
          }, view === 'edit' ? t('writeBadge') : t('readOnly'))
        ]),
        h('p', { className: 'dcp-sub' }, view === 'edit' ? t('subtitleEdit') : t('subtitle')),
        h('div', { className: 'dcp-views', role: 'tablist' }, [
          h('button', {
            type: 'button',
            role: 'tab',
            className: 'dcp-view' + (view === 'overview' ? ' dcp-viewActive' : ''),
            'aria-selected': view === 'overview' ? 'true' : 'false',
            'data-action': 'view-overview',
            onClick: function () { handlers.onView('overview'); }
          }, t('viewOverview')),
          h('button', {
            type: 'button',
            role: 'tab',
            className: 'dcp-view' + (view === 'edit' ? ' dcp-viewActive' : ''),
            'aria-selected': view === 'edit' ? 'true' : 'false',
            'data-action': 'view-edit',
            onClick: function () { handlers.onView('edit'); }
          }, t('viewEdit'))
        ])
      ];
      var body = [];
      if (state.phase === 'loading') {
        body.push(h('p', { className: 'dcp-sub' }, t('loading')));
      } else if (state.phase === 'error') {
        body.push(errorBlock(state.error || {}, t, onRetry || function () {}));
      } else if (!state.model || !Array.isArray(state.model.presets) || state.model.presets.length === 0) {
        body.push(h('p', { className: 'dcp-empty' }, t('empty')));
      } else if (view === 'edit') {
        // The editor is the primary screen: one look, one batch, one apply.
        var editorBlocks = editorPanel(state.editor || { preset: '' }, state.model, t, handlers);
        for (var index = 0; index < editorBlocks.length; index += 1) body.push(editorBlocks[index]);
        var editDiff = state.editDiff;
        if (editDiff && editDiff.diff) {
          body.push(h('details', { className: 'dcp-details', open: true, 'data-plan': 'edit-diff' }, [
            h('summary', { className: 'dcp-summary' }, t('editDiffTitle')),
            h('pre', { className: 'dcp-diff', 'data-diff-lines': String(diffLines(editDiff.diff).length) },
              diffLines(editDiff.diff).map(function (line, index) {
                var cls = line.kind === 'add' ? 'dcp-diffAdd'
                  : line.kind === 'del' ? 'dcp-diffDel'
                  : line.kind === 'hunk' ? 'dcp-diffHunk'
                  : line.kind === 'head' ? 'dcp-diffHead'
                  : '';
                return h('span', { key: String(index), className: cls }, line.text + '\n');
              }))
          ]));
        }
      } else {
        body.push(table(state.model, t, state.model.servers || null, handlers));
      }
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
      // The read counter: the fetch effect depends on the *value*, so bumping it
      // re-reads the Host. Depending on the setter (which is stable) left the
      // section on «Загрузка…» after every apply.
      var bumpHook = React.useState(0);
      var readTick = bumpHook[0];
      var bump = bumpHook[1];
      // Layout is measured on the section's own box, never on the window: the
      // Settings modal is narrow even on a wide desktop.
      var layoutHook = React.useState(props.layout === 'cards' || props.layout === 'table' ? props.layout : 'table');
      var layout = layoutHook[0];
      var setLayout = layoutHook[1];
      var storeHook = React.useState(function () { return { node: null, observer: null }; });
      var store = storeHook[0];
      // Which screen the section shows. The editor is the primary one: it is where
      // a preset is actually changed, and the table is the reference next to it.
      // The choice survives switching screens; a reload lands in the editor again.
      var viewHook = React.useState('edit');
      var viewName = viewHook[0];
      var setViewName = viewHook[1];
      var editorHook = React.useState(null);
      var editor = editorHook[0];
      var setEditor = editorHook[1];
      var editorNodeHook = React.useState({ node: null });
      var editorNode = editorNodeHook[0];
      // The failure block keeps a ref of its own: after a refusal the reader must
      // see the whole of it, not a footer with a message somewhere above.
      var failureNodeHook = React.useState({ node: null });
      var failureNode = failureNodeHook[0];

      /** The rows of the current read, in table order. */
      function listedPresets() {
        return state && state.model && Array.isArray(state.model.presets) ? state.model.presets : [];
      }

      /** The preset the editor starts on: chief when it exists, else the first. */
      function defaultPreset() {
        var presets = listedPresets();
        var chief = presets.filter(function (item) { return item && item.id === 'chief'; })[0];
        return chief ? 'chief' : presets.length > 0 ? presets[0].id : '';
      }

      /** The editor state for one preset, with no switch touched. */
      function freshEditor(presetId) {
        return {
          preset: String(presetId || defaultPreset()),
          mcp: null,
          servers: {},
          skills: {},
          search: '',
          filter: 'on',
          phase: 'idle',
          confirm: false,
          result: null,
          error: null,
          copied: false,
          changed: { on: [], off: [] },
          editDiff: null,
          mcpChanged: false
        };
      }

      /**
       * Recompute the batch from the switches: what will be on, what will be off,
       * and the MCP value to send (`on`/`off`/null when untouched).
       * @param draft - the editor state.
       * @returns the same state with `changed` and `mcpChanged` filled in.
       */
      function summarize(draft) {
        var presets = listedPresets();
        var row = presets.filter(function (item) { return item && item.id === draft.preset; })[0] || null;
        var facts = row && row.editor ? row.editor : { deny: [], skills: [] };
        var changed = summarizeBatch(draft, facts);
        var mcpHidden = mcpWholeHidden(facts.deny);
        return Object.assign({}, draft, {
          changed: changed,
          mcpChanged: draft.mcp !== null && draft.mcp !== undefined && (draft.mcp === 'on') === mcpHidden
        });
      }

      /** Plan the current batch and remember the diff for the disclosure. */
      function planBatch(draft) {
        var payload = batchPayload(draft);
        return callEdit(ctx, payload, overviewTimeoutMs, false).then(function (answer) {
          var read = unwrap(answer);
          if (read.error) return { error: read.error };
          return { plan: read.model };
        });
      }

      /** The batch as the Host expects it: only the switches the reader moved. */
      function batchPayload(draft) {
        var servers = Object.keys(draft.servers || {}).map(function (name) {
          return { name: name, value: draft.servers[name] === true };
        });
        var skills = Object.keys(draft.skills || {}).map(function (name) {
          return { name: name, value: draft.skills[name] === true };
        });
        return {
          preset: draft.preset,
          mcp: draft.mcp === undefined ? null : draft.mcp,
          servers: servers,
          skills: skills
        };
      }

      /**
       * Send one batch to the Host and settle the editor on the answer.
       *
       * One path for both the first attempt and a retry, so the two cannot drift.
       * Three outcomes, and none of them throws the batch away:
       *   - an error: every switch stays where the reader put it, the failure stays
       *     on screen with its code, reasons, command and a retry;
       *   - `verified: false`: written, not confirmed — the rollback is the way out;
       *   - success: the batch is empty again and the table is re-read.
       * @param payload - `{preset, mcp, servers, skills}` as the Host expects.
       * @param apply - true to write (the only caller that sets it).
       */
      // One poller at a time: the timer is stopped by any settling answer.
      var applyPoll = { timer: null };

      /** Stop asking for stages. */
      function stopApplyProgress() {
        if (applyPoll.timer !== null) {
          clearTimeout(applyPoll.timer);
          applyPoll.timer = null;
        }
      }

      /**
       * Follow the running apply until the answer arrives.
       *
       * The stage is read, not invented: `dshControl/applyProgress` reports what
       * the CLI's own stderr said last. The poll also re-renders once a second,
       * which is what keeps the elapsed counter honest during a slow gate.
       */
      function startApplyProgress() {
        stopApplyProgress();
        setEditor(function (current) {
          return Object.assign({}, current || freshEditor(defaultPreset()), {
            applyStartedAt: Date.now(),
            stage: null,
            stageStartedAt: Date.now()
          });
        });
        var tick = function () {
          callProgress(ctx).then(function (read) {
            if (applyPoll.timer === null) return;
            if (read.job !== null && read.job !== undefined) {
              setEditor(function (current) {
                if (current === null || current === undefined) return current;
                if (current.phase !== 'applying') return current;
                var previous = current.stage || null;
                var changedStage = previous === null
                  || previous.stage !== read.job.stage
                  || previous.attempt !== read.job.attempt;
                // A new stage restarts its own clock; the same stage keeps it, so
                // "this stage: 59 s" grows while the gate sits in one attempt.
                return Object.assign({}, current, {
                  stage: read.job,
                  stageStartedAt: changedStage ? Date.now() : (current.stageStartedAt ?? Date.now())
                });
              });
            }
            applyPoll.timer = setTimeout(tick, 700);
          });
        };
        applyPoll.timer = setTimeout(tick, 250);
      }

      /** Bring the failure block into view; a no-op in a test renderer. */
      function revealFailure() {
        var node = failureNode.node;
        if (node && typeof node.scrollIntoView === 'function') {
          node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }

      function submitBatch(payload, apply) {
        var base = editorOrCreate();
        setEditor(Object.assign({}, base, {
          phase: 'applying',
          confirm: false,
          error: null,
          unverified: false,
          rollback: '',
          result: null
        }));
        if (apply === true) startApplyProgress();
        callEdit(ctx, payload, applyTimeoutMs, apply === true).then(function (answer) {
          stopApplyProgress();
          var read = unwrap(answer);
          var keep = function (patch) {
            setEditor(function (current) {
              return Object.assign({}, current || base, patch, {
                failed: { payload: payload, at: Date.now() }
              });
            });
          };
          if (read.error) {
            keep({ phase: 'error', confirm: false, result: null, error: read.error });
            revealFailure();
            return;
          }
          var report = read.model || {};
          if (report.verified === false) {
            var problems = report.verification && Array.isArray(report.verification.problems)
              ? report.verification.problems
              : [];
            keep({
              phase: 'error',
              confirm: false,
              result: null,
              unverified: true,
              rollback: report.rollback || '',
              error: {
                code: 'write-unverified',
                message: t('editUnverifiedHint'),
                reasons: problems,
                command: report.rollback ? '' : '',
                rollback: report.rollback || '',
                backup: report.backup || ''
              }
            });
            revealFailure();
            // The profile did change: the table has to be read again.
            setState({ phase: 'loading', model: null, error: null });
            bump(function (value) { return value + 1; });
            return;
          }
          var count = (base.changed.on.length + base.changed.off.length);
          setEditor({
            preset: base.preset,
            mcp: null,
            servers: {},
            skills: {},
            search: '',
            filter: 'on',
            phase: 'done',
            confirm: false,
            error: null,
            unverified: false,
            rollback: '',
            copied: false,
            failed: null,
            changed: { on: [], off: [] },
            mcpChanged: false,
            editDiff: report.diff ? { diff: report.diff, idempotent: report.idempotent === true } : null,
            result: {
              profile: state && state.model ? state.model.profile : '',
              changedCount: report.changed === false ? 0 : count,
              backup: report.backup === undefined ? null : report.backup,
              sha256Before: report.sha256Before === undefined ? null : report.sha256Before,
              sha256After: report.sha256After === undefined ? null : report.sha256After,
              verified: report.verified === true || report.verified === undefined
            }
          });
          setState({ phase: 'loading', model: null, error: null });
          bump(function (value) { return value + 1; });
        }).catch(function (error) {
          stopApplyProgress();
          keep({
            phase: 'error',
            confirm: false,
            result: null,
            error: { code: 'remote-failed', message: error && error.message ? error.message : String(error) }
          });
          revealFailure();
        });
      }

      /** Copy text to the clipboard; a missing clipboard is not an error. */
      function copyText(text) {
        try {
          var clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
          if (clipboard && typeof clipboard.writeText === 'function') {
            Promise.resolve(clipboard.writeText(String(text))).catch(function () {});
          }
        } catch (error) {
          /* A missing clipboard must not break the section. */
        }
      }

      /** The editor for the shown preset, created on first use. */
      function editorOrCreate() {
        if (editor !== null && editor !== undefined) return editor;
        var fresh = freshEditor(defaultPreset());
        setEditor(fresh);
        return fresh;
      }

      /** Merge a patch into the editor state and recompute the summary. */
      /**
       * Apply a switch to the local batch and ask for a fresh plan.
       *
       * The plan is what the "what will be written" disclosure shows, so it has to
       * follow every toggle — not only the master switch. Requests are debounced
       * by one tick so flipping three switches in a row plans once at the end.
       */
      function patchEditor(patch, quiet) {
        var base = editorOrCreate();
        var next = summarize(Object.assign({}, base, patch));
        setEditor(next);
        // A lens or a search string changes what is shown, not what is written:
        // planning again for those would be a request per keystroke.
        if (quiet !== true) schedulePlan(next);
        return next;
      }

      /**
       * Plan the batch after the current interaction settles.
       * @param draft - the batch to plan; a newer call wins.
       */
      function schedulePlan(draft) {
        editorPlanState.token += 1;
        var token = editorPlanState.token;
        var empty = draft.changed.on.length === 0 && draft.changed.off.length === 0;
        if (empty) {
          // Nothing to write: drop the stale diff instead of showing an old plan.
          if (draft.editDiff !== null && draft.editDiff !== undefined) {
            setEditor(function (current) { return summarize(Object.assign({}, current || draft, { editDiff: null })); });
          }
          return;
        }
        var timer = setTimeout(function () {
          if (token !== editorPlanState.token) return;
          planBatch(draft).then(function (read) {
            if (token !== editorPlanState.token) return;
            if (read.plan) {
              // A plan only refreshes the diff. It must not clear a failure: a
              // debounced answer used to land after the error and wipe it, which
              // is precisely why the message "flashed and disappeared".
              setEditor(function (current) {
                return summarize(Object.assign({}, current || draft, { editDiff: read.plan }));
              });
            }
          });
        }, 120);
        editorPlanState.timers.push(timer);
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
      }, [readTick]);

      var shownEditor = editor === null || editor === undefined ? freshEditor(defaultPreset()) : editor;
      var viewState = {
        phase: state.phase,
        model: state.model,
        error: state.error,
        view: viewName,
        editor: shownEditor,
        editDiff: shownEditor.editDiff || null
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
          onConfigurePreset: function (presetId) {
            // The row is a doorway: switch to the editor on that preset, ask for a
            // plan of the empty batch (read-only) and bring the editor into view.
            // Nothing is written by any of this.
            setViewName('edit');
            editorPlanState.token += 1;
            setEditor(freshEditor(presetId));
            var node = editorNode.node;
            if (node && typeof node.scrollIntoView === 'function') {
              node.scrollIntoView({ block: 'start', inline: 'nearest' });
            }
          },
          onView: function (next) {
            setViewName(next === 'edit' ? 'edit' : 'overview');
            if (next === 'edit' && (editor === null || editor === undefined)) {
              setEditor(freshEditor(defaultPreset()));
            }
          },
          attachEditor: function (node) {
            editorNode.node = node;
          },
          attachFailure: function (node) {
            failureNode.node = node;
          },
          onEditorPreset: function (presetId) {
            // A new preset means new facts: the switches start from them again,
            // and the batch starts empty, so there is nothing to plan.
            editorPlanState.token += 1;
            setEditor(freshEditor(presetId));
          },
          onToggleMcp: function (value) {
            patchEditor({ mcp: value ? 'on' : 'off' });
          },
          onToggleServer: function (key, value) {
            var name = String(key).indexOf('server:') === 0 ? String(key).slice(7) : String(key);
            var base = editorOrCreate();
            var servers = Object.assign({}, base.servers || {});
            servers[name] = value;
            patchEditor({ servers: servers });
          },
          onToggleSkill: function (key, value) {
            var name = String(key).indexOf('skill:') === 0 ? String(key).slice(6) : String(key);
            var base = editorOrCreate();
            var skills = Object.assign({}, base.skills || {});
            skills[name] = value;
            patchEditor({ skills: skills });
          },
          onSearch: function (value) {
            patchEditor({ search: String(value || '') }, true);
          },
          onFilter: function (kind) {
            patchEditor({ filter: kind === 'all' || kind === 'masked' ? kind : 'on' }, true);
          },
          onReset: function () {
            setEditor(freshEditor(shownEditor.preset));
          },
          onOpenConfirm: function () {
            patchEditor({ confirm: true });
          },
          onCancelConfirm: function () {
            patchEditor({ confirm: false });
          },
          onApply: function () {
            submitBatch(batchPayload(editorOrCreate()), true);
          },
          onRetryApply: function () {
            // A failed write leaves the batch untouched, so the retry sends the very
            // same payload that failed — not a re-derivation that could differ.
            var base = editorOrCreate();
            var payload = base.failed && base.failed.payload ? base.failed.payload : batchPayload(base);
            submitBatch(payload, true);
          },
          onRefreshOverview: function () {
            // Reading again is the only honest next step when a process was killed:
            // it costs one `check` and shows what is really on disk.
            setEditor(function (current) {
              var base = current || freshEditor(defaultPreset());
              return Object.assign({}, base, { phase: 'idle', error: null, unverified: false, rollback: '', stage: null });
            });
            setState({ phase: 'loading', model: null, error: null });
            bump(function (value) { return value + 1; });
          },
          onDismissError: function () {
            setEditor(function (current) {
              var base = current || freshEditor(defaultPreset());
              var dirty = base.changed && (base.changed.on.length > 0 || base.changed.off.length > 0);
              return Object.assign({}, base, {
                phase: dirty ? 'ready' : 'idle',
                error: null,
                unverified: false,
                rollback: ''
              });
            });
          },
          onCopyApplyCommand: function (command) {
            copyText(command);
            patchEditor({ copied: true });
          },
          onCopyRollback: function (command) {
            copyText(command);
            patchEditor({ copied: true });
          }
        }));
    }

    return {
      CapabilitiesSection: CapabilitiesSection,
      content: content,
      editorPanel: editorPanel,
      callEdit: callEdit,
      summarizeBatch: summarizeBatch,
      serverMasked: serverMasked,
      mcpWholeHidden: mcpWholeHidden,
      css: CSS
    };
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
    diffLines: diffLines,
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
    if (props['data-plan-open']) attrs.push('[data-plan-open=' + props['data-plan-open'] + ']');
    if (props['data-plan-input']) attrs.push('[data-plan-input=' + props['data-plan-input'] + ']');
    if (props['data-badge']) attrs.push('[data-badge=' + props['data-badge'] + ']');
    if (props['data-edit-row']) attrs.push('[data-edit-row=' + props['data-edit-row'] + ']');
    if (props['data-configure-preset']) attrs.push('[data-configure-preset=' + props['data-configure-preset'] + ']');
    if (props['data-edit-filter']) attrs.push('[data-edit-filter=' + props['data-edit-filter'] + ']');
    if (props['data-edit-state']) attrs.push('[data-edit-state=' + props['data-edit-state'] + ']');
    if (props['data-edit-count']) attrs.push('[data-edit-count=' + props['data-edit-count'] + ']');
    if (props['data-edit-footer']) attrs.push('[data-edit-footer=' + props['data-edit-footer'] + ']');
    if (props['data-edit-note']) attrs.push('[data-edit-note=' + props['data-edit-note'] + ']');
    if (props['aria-pressed']) attrs.push('[aria-pressed=' + props['aria-pressed'] + ']');
    if (props['data-edit-key']) attrs.push('[data-edit-key=' + props['data-edit-key'] + ']');
    if (props['data-edit-list']) attrs.push('[data-edit-list=' + props['data-edit-list'] + ']');
    if (props['data-edit-summary']) attrs.push('[data-edit-summary=' + props['data-edit-summary'] + ']');
    if (props['data-edit-search']) attrs.push('[data-edit-search=' + props['data-edit-search'] + ']');
    if (props['data-edit-select']) attrs.push('[data-edit-select=' + props['data-edit-select'] + ']');
    if (props['data-editor-preset']) attrs.push('[data-editor-preset=' + props['data-editor-preset'] + ']');
    if (props['data-changed']) attrs.push('[data-changed=' + props['data-changed'] + ']');
    if (props['aria-checked']) attrs.push('[aria-checked=' + props['aria-checked'] + ']');
    if (props['data-result']) attrs.push('[data-result=' + props['data-result'] + ']');
    if (props['data-rollback-command']) attrs.push('[data-rollback-command=' + props['data-rollback-command'] + ']');
    if (props['data-edit-summary-on']) attrs.push('[data-edit-summary-on=' + props['data-edit-summary-on'] + ']');
    if (props['data-edit-summary-off']) attrs.push('[data-edit-summary-off=' + props['data-edit-summary-off'] + ']');
    if (props['data-diff-lines']) attrs.push('[data-diff-lines=' + props['data-diff-lines'] + ']');
    if (props['aria-selected']) attrs.push('[aria-selected=' + props['aria-selected'] + ']');
    // Every other `data-` hook is part of the tree the tests assert on. An
    // attribute already printed above is not printed twice.
    Object.keys(props).forEach(function (name) {
      if (name.indexOf('data-') !== 0) return;
      var seen = false;
      for (var index = 0; index < attrs.length; index += 1) {
        if (attrs[index].indexOf('[' + name + '=') === 0 || attrs[index] === '[' + name + ']') {
          seen = true;
          break;
        }
      }
      if (!seen) attrs.push('[' + name + '=' + String(props[name]) + ']');
    });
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
