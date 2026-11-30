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
    declaredToolRows: '{n} tool rows',
    declaredSkills: 'visible {assigned}, pool {pool}, host {host}',
    policyHidden: 'Hidden by the preset policy',
    disabledGlobally: 'Disabled globally',
    available: 'Available',
    unverified: 'Unverified',
    policyRaw: 'Policy entries: {raw}',
    serversOff: 'Servers switched off: {names}',
    loading: 'Loading…',
    empty: 'No presets reported.',
    errorTitle: 'The check failed',
    errorCommand: 'Command',
    errorStderr: 'Diagnostics',
    retry: 'Retry',
    measuredOn: 'Measured · {date}',
    tokens: 'tokens {n}',
    source: 'Source: {kind} on {host}'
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
    declaredToolRows: '{n} строк инструментов',
    declaredSkills: 'видно {assigned}, пул {pool}, хост {host}',
    policyHidden: 'Скрыт политикой пресета',
    disabledGlobally: 'Выключен глобально',
    available: 'Доступен',
    unverified: 'Не проверено',
    policyRaw: 'Записи политики: {raw}',
    serversOff: 'Выключенные серверы: {names}',
    loading: 'Загрузка…',
    empty: 'Пресеты не найдены.',
    errorTitle: 'Проверка не удалась',
    errorCommand: 'Команда',
    errorStderr: 'Диагностика',
    retry: 'Повторить',
    measuredOn: 'Измерено · {date}',
    tokens: 'токенов {n}',
    source: 'Источник: {kind} на {host}'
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
   * Build the section component against one React instance.
   * @param React - the shell's React (createElement/useState/useEffect only).
   * @returns `{CapabilitiesSection}` — the component the slot renders.
   */
  function createCapabilities(React) {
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

    var CSS = [
      '.dcp{display:flex;flex-direction:column;gap:12px;font-size:13px;line-height:1.45;max-width:100%;}',
      '.dcp-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;}',
      '.dcp-title{font-size:16px;font-weight:600;margin:0;}',
      '.dcp-sub{color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));margin:0;}',
      '.dcp-badge{border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));border-radius:999px;padding:1px 8px;font-size:11px;text-transform:uppercase;letter-spacing:.04em;}',
      '.dcp-tableWrap{width:100%;overflow-x:auto;}',
      '.dcp-table{width:100%;border-collapse:collapse;}',
      '.dcp-table th,.dcp-table td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-tertiary,rgba(140,140,140,.25));}',
      '.dcp-table th{font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
      '.dcp-cell{display:flex;flex-direction:column;gap:3px;}',
      '.dcp-fact{font-weight:600;}',
      '.dcp-note{font-size:11px;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
      '.dcp-missing{font-weight:600;}',
      '.dcp-details{margin:0;}',
      '.dcp-details>summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
      '.dcp-error{border:1px solid var(--dsw-alias-border-danger,rgba(200,60,60,.6));border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;}',
      '.dcp-errorTitle{font-weight:600;}',
      '.dcp-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;white-space:pre-wrap;word-break:break-word;}',
      '.dcp-btn{align-self:flex-start;border:1px solid var(--dsw-alias-border-secondary,rgba(140,140,140,.5));background:transparent;border-radius:6px;padding:3px 10px;cursor:pointer;font:inherit;}',
      '.dcp-empty{color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
      '@media (max-width:560px){',
      '.dcp-tableWrap{overflow:visible;}',
      '.dcp-table,.dcp-table tbody,.dcp-table tr,.dcp-table td{display:block;width:100%;}',
      '.dcp-table thead{display:none;}',
      '.dcp-table tr{border:1px solid var(--dsw-alias-border-tertiary,rgba(140,140,140,.25));border-radius:8px;padding:6px 2px;margin-bottom:10px;}',
      '.dcp-table td{border-bottom:none;padding:4px 10px;display:grid;grid-template-columns:minmax(84px,38%) 1fr;gap:4px 10px;align-items:start;}',
      '.dcp-table td:before{content:attr(data-label);font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,rgba(120,120,120,.95));}',
      '}'
    ].join('');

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

    function fact(measuredValue, t, generatedAt) {
      if (measuredValue === null || measuredValue === undefined) {
        return [
          h('span', { className: 'dcp-fact dcp-missing' }, t('notMeasured')),
          h('span', { className: 'dcp-note' }, t('declared'))
        ];
      }
      return [
        h('span', { className: 'dcp-fact' }, String(measuredValue)),
        h('span', { className: 'dcp-note', title: String(generatedAt || '') },
          t('measured') + (generatedAt ? ' · ' + formatDate(generatedAt) : ''))
      ];
    }

    function toolsCell(preset, t) {
      var measured = preset.measured;
      var nodes = fact(measured === null ? null : measured.tools, t, measured && measured.generatedAt);
      nodes.push(h('span', { className: 'dcp-note' },
        t('declared') + ': ' + fill(t('declaredToolRows'), { n: preset.declared.toolRows })));
      if (measured !== null && measured.tokens !== null && measured.tokens !== undefined) {
        nodes.push(h('span', { className: 'dcp-note' }, fill(t('tokens'), { n: measured.tokens })));
      }
      return h('td', { className: 'dcp-cell', 'data-label': t('colTools') }, nodes);
    }

    function skillsCell(preset, t) {
      var measured = preset.measured;
      var nodes = fact(measured === null ? null : measured.skills, t, measured && measured.generatedAt);
      var skills = preset.declared.skills;
      nodes.push(h('span', { className: 'dcp-note' }, t('declared') + ': ' + fill(t('declaredSkills'), {
        assigned: skills.assigned,
        pool: skills.pool,
        host: skills.hostProvided
      })));
      return h('td', { className: 'dcp-cell', 'data-label': t('colSkills') }, nodes);
    }

    function mcpCell(preset, t, servers) {
      var key = mcpStateKey(preset);
      var nodes = [
        h('span', { className: 'dcp-fact', title: t(key) }, t(key))
      ];
      var raw = preset.declared.mcpPolicy.raw || [];
      if (raw.length > 0) {
        nodes.push(h('details', { className: 'dcp-details' }, [
          h('summary', null, fill(t('policyRaw'), { raw: raw.join(', ') })),
          h('span', { className: 'dcp-code' }, raw.join('\n'))
        ]));
      }
      if (servers && servers.disabled && servers.disabled.length > 0) {
        nodes.push(h('details', { className: 'dcp-details' }, [
          h('summary', null, fill(t('serversOff'), { names: servers.disabled.join(', ') })),
          h('span', { className: 'dcp-code' }, servers.disabled.join('\n'))
        ]));
      }
      return h('td', { className: 'dcp-cell', 'data-label': t('colMcp') }, nodes);
    }

    function table(model, t, servers) {
      return h('div', { className: 'dcp-tableWrap' }, [
        h('table', { className: 'dcp-table' }, [
          h('thead', null, h('tr', null, [
            h('th', { scope: 'col' }, t('colPreset')),
            h('th', { scope: 'col' }, t('colTools')),
            h('th', { scope: 'col' }, t('colSkills')),
            h('th', { scope: 'col' }, t('colMcp'))
          ])),
          h('tbody', null, model.presets.map(function (preset, index) {
            return h('tr', { key: preset.id || String(index), 'data-preset': preset.id }, [
              h('td', { className: 'dcp-cell', 'data-label': t('colPreset') }, [
                h('span', { className: 'dcp-fact' }, preset.id),
                preset.name ? h('span', { className: 'dcp-note' }, preset.name) : null
              ]),
              toolsCell(preset, t),
              skillsCell(preset, t),
              mcpCell(preset, t, servers)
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
     * The state-dependent body of the section, as a pure function.
     *
     * Split out from the component so the markup test can render any state
     * (loading, error, empty, ready) without a live Remote or effects.
     * @param state - `{phase, model, error}`.
     * @param t - namespaced translator.
     * @param onRetry - retry callback for the error block.
     * @returns child nodes below the header.
     */
    function content(state, t, onRetry) {
      var nodes = [
        h('div', { className: 'dcp-head' }, [
          h('h2', { className: 'dcp-title' }, t('title')),
          h('span', { className: 'dcp-badge' }, t('readOnly'))
        ]),
        h('p', { className: 'dcp-sub' }, t('subtitle'))
      ];
      if (state.phase === 'loading') {
        nodes.push(h('p', { className: 'dcp-sub' }, t('loading')));
        return nodes;
      }
      if (state.phase === 'error') {
        nodes.push(errorBlock(state.error || {}, t, onRetry || function () {}));
        return nodes;
      }
      if (!state.model || !Array.isArray(state.model.presets) || state.model.presets.length === 0) {
        nodes.push(h('p', { className: 'dcp-empty' }, t('empty')));
        return nodes;
      }
      nodes.push(table(state.model, t, state.model.servers || null));
      return nodes;
    }

    /**
     * The settings section. Everything it shows comes from
     * `ctx.remote.dshControl.overview()`; it never asks for a write endpoint.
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

      React.useEffect(function () {
        var alive = true;
        function fail(error) {
          if (!alive) return;
          setState({ phase: 'error', model: null, error: error });
        }
        try {
          var remote = ctx && ctx.remote ? ctx.remote.dshControl : undefined;
          if (!remote || typeof remote.overview !== 'function') {
            fail({ code: 'remote-unavailable', message: 'Сервис dshControl не подключён на этом хосте' });
            return function () { alive = false; };
          }
          Promise.resolve(remote.overview()).then(function (answer) {
            if (!alive) return;
            if (answer && answer.ok === true) {
              setState({ phase: 'ready', model: answer.value, error: null });
            } else {
              fail((answer && answer.error) || { code: 'unknown', message: 'пустой ответ overview' });
            }
          }, function (error) {
            fail({ code: 'remote-failed', message: error && error.message ? error.message : String(error) });
          });
        } catch (error) {
          fail({ code: 'remote-failed', message: error && error.message ? error.message : String(error) });
        }
        return function () { alive = false; };
      }, [bump]);

      return h('div', { className: 'dcp', 'data-section': SECTION_ID },
        content(state, t, function () {
          setState({ phase: 'loading', model: null, error: null });
          bump(function (value) { return value + 1; });
        }));
    }

    return { CapabilitiesSection: CapabilitiesSection, content: content };
  }

  // ────────────────────────── Node-side surface ──────────────────────────
  // Same code, no React instance: the markup test builds it with a minimal
  // createElement and serialises the tree.
  var nodeApi = {
    NS: NS,
    textsFor: textsFor,
    formatDate: formatDate,
    mcpStateKey: mcpStateKey,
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
    if (props.className) attrs.push('.' + String(props.className).split(' ')[0]);
    if (props['data-label']) attrs.push('[data-label=' + props['data-label'] + ']');
    if (props['data-preset']) attrs.push('[data-preset=' + props['data-preset'] + ']');
    if (props.role) attrs.push('[role=' + props.role + ']');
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

      var inject = ['slots', 'locale', 'remote'];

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
