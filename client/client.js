/**
 * dsh-iphone-mirroring — the browser half.
 *
 * One card in the plugin detail page (and in the row detail page) that shows
 * what the Host half knows: which mirroir-mcp binary was found, the engine
 * state, the last doctor report, and the two actions a user actually needs
 * (run the checks, restart the engine). Data comes from the route the Host
 * registers on DSH's own web server.
 *
 * Loaded through the DSH client module loader; React comes from the host module
 * table. Nothing here reaches outside the card.
 */
window.__ModuleLoader__.load({
  id: 'dsh-iphone-mirroring',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const opt = (id) => {
      try {
        return require(id);
      } catch {
        return null;
      }
    };
    const React = opt('react');
    if (!React) {
      exports.apply = () => {};
      exports.inject = ['slots', 'locale'];
      return module.exports;
    }

    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    const PKG = 'dsh-iphone-mirroring';
    const ROW = 'iphone-mirroring';
    const NS = 'dsh-iphone-mirroring';
    const ROUTE = '/dsh-iphone-mirroring/panel';

    const en = {
      title: 'iPhone Mirroring',
      loading: 'Reading plugin state…',
      unreachable: 'The plugin did not answer. Restart DeepSeek Harness and try again.',
      summaryOk: 'Ready · engine %state',
      summaryOff: 'Needs attention: open the plugin page',
      stateIdle: 'not started (starts on first tool call)',
      stateStarting: 'starting',
      stateReady: 'ready',
      stateFailed: 'failed to start',
      stateCrashLoop: 'stopped after repeated failures',
      stateClosed: 'stopped',
      binTitle: 'Engine binary',
      binMissing: 'mirroir-mcp was not found. Install it, then press “Check again”.',
      binOutdated: 'Older than the validated version; some tools may differ.',
      binSourceConfig: 'from plugin config',
      binSourceEnv: 'from MIRROIR_BIN',
      binSourceDshEnv: 'from DSH_MIRROIR_BIN',
      binSourceHome: 'from ~/.local/bin',
      binSourcePath: 'from PATH',
      engineTitle: 'Engine',
      engineProtocol: 'protocol %v',
      engineServer: 'mirroir %v',
      engineRestarts: '%n restart(s) in the last minute',
      engineLastError: 'last error: %v',
      concurrency: 'Another mirroir client is running too (for example an MCP row). Two writers can fight over the phone; disable one of them.',
      configTitle: 'Configuration',
      configSurface: 'surface: %v',
      configApprovals: 'approvals: %v',
      configAdvanced: 'advanced tools: %v',
      configLanguage: 'tool language: %v',
      configHint: 'Change these in cordis.patch.yml (see the plugin README).',
      doctorTitle: 'Health checks',
      doctorRun: 'Run checks',
      doctorRunning: 'Running…',
      doctorNever: 'Not run yet.',
      doctorSummary: '%ok passed · %warn warned · %fail failed',
      doctorCopyInstall: 'Copy install command',
      doctorCopied: 'Install command copied. Paste it in a terminal, then press “Check again”.',
      doctorFix: 'fix',
      probeOk: 'Connection: %v',
      probeFail: 'Connection check failed: %v',
      restart: 'Restart engine',
      refresh: 'Check again',
      busy: 'Working…',
      logTitle: 'Recent log',
      unsupported: 'iPhone Mirroring exists only on macOS, so this plugin registers no tools here.',
      guide: 'README',
      failed: 'That did not work: %v',
    };

    const zh = {
      title: 'iPhone 镜像',
      loading: '正在读取插件状态…',
      unreachable: '插件没有响应。重启 DeepSeek Harness 后再试。',
      summaryOk: '可用 · 引擎%state',
      summaryOff: '需要处理：打开插件页',
      stateIdle: '未启动（第一次调用工具时启动）',
      stateStarting: '正在启动',
      stateReady: '就绪',
      stateFailed: '启动失败',
      stateCrashLoop: '反复失败后已停止',
      stateClosed: '已停止',
      binTitle: '引擎程序',
      binMissing: '找不到 mirroir-mcp。装好之后点「重新检查」。',
      binOutdated: '比验证过的版本旧，个别工具可能不同。',
      binSourceConfig: '来自插件配置',
      binSourceEnv: '来自 MIRROIR_BIN',
      binSourceDshEnv: '来自 DSH_MIRROIR_BIN',
      binSourceHome: '来自 ~/.local/bin',
      binSourcePath: '来自 PATH',
      engineTitle: '引擎',
      engineProtocol: '协议 %v',
      engineServer: 'mirroir %v',
      engineRestarts: '最近一分钟重启 %n 次',
      engineLastError: '上次错误：%v',
      concurrency: '还有另一个 mirroir 客户端在跑（例如 MCP 行）。两个写手会抢同一台手机，关掉其中一个。',
      configTitle: '配置',
      configSurface: '回读：%v',
      configApprovals: '审批：%v',
      configAdvanced: '高级工具：%v',
      configLanguage: '工具语言：%v',
      configHint: '在 cordis.patch.yml 里改这些（见插件 README）。',
      doctorTitle: '健康检查',
      doctorRun: '运行检查',
      doctorRunning: '正在检查…',
      doctorNever: '还没检查过。',
      doctorSummary: '%ok 项通过 · %warn 项警告 · %fail 项失败',
      doctorCopyInstall: '复制安装命令',
      doctorCopied: '安装命令已复制。到终端里粘贴执行，然后点「重新检查」。',
      doctorFix: '修复',
      probeOk: '连接：%v',
      probeFail: '连接检查失败：%v',
      restart: '重启引擎',
      refresh: '重新检查',
      busy: '处理中…',
      logTitle: '最近日志',
      unsupported: 'iPhone 镜像只有 macOS 上有，所以这个插件在这里不注册任何工具。',
      guide: '说明文档',
      failed: '操作没成功：%v',
    };

    function format(template, vars) {
      return String(template).replace(/%(\w+)/g, (match, key) =>
        vars && Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
      );
    }

    const CSS = `
.dsh-im { display: flex; flex-direction: column; gap: 12px; font-size: 13px; color: var(--dsw-alias-text-1, inherit); }
.dsh-im-card { border: 1px solid var(--dsw-alias-border-1, rgba(127,127,127,.25)); border-radius: 10px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; }
.dsh-im-row { display: flex; gap: 10px; align-items: flex-start; }
.dsh-im-dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 5px; flex: none; background: var(--dsw-alias-text-3, #888); }
.dsh-im-dot[data-s="ready"] { background: var(--dsw-alias-success, #2e9e5b); }
.dsh-im-dot[data-s="warn"] { background: var(--dsw-alias-warning, #d08b28); }
.dsh-im-dot[data-s="fail"] { background: var(--dsw-alias-danger, #cf4242); }
.dsh-im-main { flex: 1; min-width: 0; }
.dsh-im-title { font-weight: 600; }
.dsh-im-sub { color: var(--dsw-alias-text-2, #777); word-break: break-all; }
.dsh-im-hint { color: var(--dsw-alias-text-2, #777); margin: 4px 0 0; line-height: 1.5; }
.dsh-im-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: var(--dsw-alias-fill-2, rgba(127,127,127,.12)); border-radius: 6px; padding: 6px 8px; word-break: break-all; }
.dsh-im-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.dsh-im-btn { border: 1px solid var(--dsw-alias-border-1, rgba(127,127,127,.35)); background: var(--dsw-alias-fill-1, transparent); color: inherit; border-radius: 7px; padding: 4px 10px; font-size: 12px; cursor: pointer; }
.dsh-im-btn[data-primary="1"] { border-color: var(--dsw-alias-accent, #3b82f6); }
.dsh-im-btn:disabled { opacity: .55; cursor: default; }
.dsh-im-line { display: flex; gap: 8px; align-items: baseline; }
.dsh-im-tag { font-size: 11px; color: var(--dsw-alias-text-2, #777); }
.dsh-im-note { border-radius: 8px; padding: 8px 10px; background: var(--dsw-alias-fill-2, rgba(127,127,127,.12)); }
.dsh-im-note[data-tone="err"] { background: color-mix(in srgb, var(--dsw-alias-danger, #cf4242) 14%, transparent); }
.dsh-im-note[data-tone="ok"] { background: color-mix(in srgb, var(--dsw-alias-success, #2e9e5b) 14%, transparent); }
.dsh-im-log { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--dsw-alias-text-2, #777); max-height: 120px; overflow: auto; white-space: pre-wrap; }
`;

    function ensureCss() {
      try {
        if (document.getElementById('dsh-im-css')) return;
        const style = document.createElement('style');
        style.id = 'dsh-im-css';
        style.textContent = CSS;
        document.head.appendChild(style);
      } catch {
        /* no DOM (should not happen in the browser half) */
      }
    }

    async function request(action) {
      const init =
        action === undefined
          ? { headers: { accept: 'application/json' } }
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ action }),
            };
      const response = await fetch(ROUTE, init);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'HTTP ' + response.status);
      return body;
    }

    function usePanel() {
      const [state, setState] = useState(null);
      const [error, setError] = useState(null);
      const [busy, setBusy] = useState(false);

      const load = useCallback(async () => {
        try {
          setState(await request());
          setError(null);
        } catch (failure) {
          setError(String((failure && failure.message) || failure));
        }
      }, []);

      useEffect(() => {
        load();
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
      }, [load]);

      const act = useCallback(async (action) => {
        setBusy(true);
        try {
          const next = await request(action);
          setState(next);
          setError(null);
          return next;
        } catch (failure) {
          setError(String((failure && failure.message) || failure));
          return null;
        } finally {
          setBusy(false);
        }
      }, []);

      return { state, error, busy, load, act };
    }

    function dotFor(state) {
      if (!state) return 'warn';
      if (!state.supported) return 'warn';
      if (state.engine && state.engine.state === 'ready') return 'ready';
      if (state.bin) return 'warn';
      return 'fail';
    }

    function Summary({ t }) {
      const { state, error } = usePanel();
      if (error && !state) return h('div', { className: 'dsh-im-sub' }, t('unreachable'));
      if (!state) return h('div', { className: 'dsh-im-sub' }, t('loading'));
      const dot = dotFor(state);
      const text = !state.supported
        ? t('unsupported')
        : state.engine && state.engine.state === 'ready'
          ? format(t('summaryOk'), { state: t('stateReady') })
          : t('summaryOff');
      return h(
        'div',
        { className: 'dsh-im-row' },
        h('span', { className: 'dsh-im-dot', 'data-s': dot }),
        h('span', { className: 'dsh-im-sub' }, text),
      );
    }

    function stateLabel(t, engine) {
      if (!engine) return t('stateIdle');
      const map = {
        idle: 'stateIdle',
        starting: 'stateStarting',
        ready: 'stateReady',
        failed: 'stateFailed',
        'crash-loop': 'stateCrashLoop',
        closed: 'stateClosed',
      };
      return t(map[engine.state] || 'stateIdle');
    }

    function sourceLabel(t, source) {
      const map = {
        config: 'binSourceConfig',
        env: 'binSourceEnv',
        'dsh-env': 'binSourceDshEnv',
        'home-local-bin': 'binSourceHome',
        path: 'binSourcePath',
      };
      return t(map[source] || 'binSourceHome');
    }

    function Page({ t }) {
      ensureCss();
      const { state, error, busy, act } = usePanel();
      const [note, setNote] = useState(null);

      const run = async (action, okText) => {
        const next = await act(action);
        if (next && next.actionError) setNote({ tone: 'err', text: format(t('failed'), { v: next.actionError }) });
        else if (okText) setNote({ tone: 'ok', text: okText });
        else setNote(null);
      };

      if (!state) {
        return h(
          'div',
          { className: 'dsh-im' },
          h('div', { className: 'dsh-im-sub' }, t('loading')),
          note ? h('div', { className: 'dsh-im-note', 'data-tone': note.tone }, note.text) : null,
        );
      }

      const engine = state.engine || {};
      const bin = state.bin;
      const config = state.config || {};
      const doctor = state.doctor;
      const dot = dotFor(state);

      const engineRow = h(
        'div',
        { className: 'dsh-im-row' },
        h('span', { className: 'dsh-im-dot', 'data-s': engine.state === 'ready' ? 'ready' : engine.state === 'failed' || engine.state === 'crash-loop' ? 'fail' : 'warn' }),
        h(
          'div',
          { className: 'dsh-im-main' },
          h('div', { className: 'dsh-im-title' }, t('engineTitle'), ' · ', stateLabel(t, engine)),
          h(
            'div',
            { className: 'dsh-im-sub' },
            [
              engine.serverVersion ? format(t('engineServer'), { v: engine.serverVersion }) : null,
              engine.protocolVersion ? format(t('engineProtocol'), { v: engine.protocolVersion }) : null,
              engine.restarts ? format(t('engineRestarts'), { n: engine.restarts }) : null,
            ]
              .filter(Boolean)
              .join(' · '),
          ),
          engine.lastError ? h('p', { className: 'dsh-im-hint' }, format(t('engineLastError'), { v: engine.lastError })) : null,
          engine.concurrencyWarning ? h('p', { className: 'dsh-im-hint' }, t('concurrency')) : null,
        ),
      );

      const binRow = bin
        ? h(
            'div',
            { className: 'dsh-im-row' },
            h('span', { className: 'dsh-im-dot', 'data-s': bin.outdated ? 'warn' : 'ready' }),
            h(
              'div',
              { className: 'dsh-im-main' },
              h('div', { className: 'dsh-im-title' }, t('binTitle'), ' · ', bin.version ? 'mirroir ' + bin.version : '—'),
              h('div', { className: 'dsh-im-code' }, bin.path),
              h('div', { className: 'dsh-im-sub' }, sourceLabel(t, bin.source)),
              bin.outdated ? h('p', { className: 'dsh-im-hint' }, t('binOutdated')) : null,
            ),
          )
        : h(
            'div',
            { className: 'dsh-im-row' },
            h('span', { className: 'dsh-im-dot', 'data-s': 'fail' }),
            h(
              'div',
              { className: 'dsh-im-main' },
              h('div', { className: 'dsh-im-title' }, t('binTitle')),
              h('p', { className: 'dsh-im-hint' }, t('binMissing')),
              ...(state.installHints || []).map((hint, index) =>
                h('div', { key: 'hint' + index, className: 'dsh-im-code' }, hint),
              ),
            ),
          );

      const configRow = h(
        'div',
        { className: 'dsh-im-card' },
        h('div', { className: 'dsh-im-title' }, t('configTitle')),
        h(
          'div',
          { className: 'dsh-im-sub' },
          [
            format(t('configSurface'), { v: config.surface }),
            format(t('configApprovals'), { v: config.approvals }),
            format(t('configAdvanced'), { v: String(config.advancedTools) }),
            format(t('configLanguage'), { v: config.language }),
          ].join(' · '),
        ),
        h('p', { className: 'dsh-im-hint' }, t('configHint')),
      );

      const doctorLines = doctor
        ? (doctor.lines || []).map((line, index) =>
            h(
              'div',
              { key: 'd' + index, className: 'dsh-im-line' },
              h('span', { className: 'dsh-im-tag' }, line.level === 'ok' ? '✓' : line.level === 'fail' ? '✗' : line.level === 'warn' ? '!' : line.level === 'fix' ? '→' : '·'),
              h('span', { className: 'dsh-im-sub', style: line.level === 'fail' ? 'color: var(--dsw-alias-danger, #cf4242)' : undefined }, line.text),
            ),
          )
        : null;

      const doctorBlock = h(
        'div',
        { className: 'dsh-im-card' },
        h(
          'div',
          { className: 'dsh-im-row' },
          h('span', { className: 'dsh-im-dot', 'data-s': doctor ? (doctor.failed > 0 ? 'fail' : doctor.warned > 0 ? 'warn' : 'ready') : 'warn' }),
          h(
            'div',
            { className: 'dsh-im-main' },
            h('div', { className: 'dsh-im-title' }, t('doctorTitle')),
            h(
              'div',
              { className: 'dsh-im-sub' },
              doctor
                ? format(t('doctorSummary'), { ok: doctor.ok, warn: doctor.warned, fail: doctor.failed })
                : t('doctorNever'),
            ),
          ),
          h(
            'div',
            { className: 'dsh-im-actions' },
            h('button', { className: 'dsh-im-btn', disabled: busy, onClick: () => run('doctor') }, busy ? t('busy') : t('doctorRun')),
            bin
              ? null
              : h('button', { className: 'dsh-im-btn', 'data-primary': '1', disabled: busy, onClick: () => run('copyInstall', t('doctorCopied')) }, t('doctorCopyInstall')),
          ),
        ),
        doctorLines,
      );

      const log = (state.log || []).slice(-8);
      const logBlock =
        log.length > 0
          ? h(
              'details',
              { className: 'dsh-im-card' },
              h('summary', { className: 'dsh-im-title' }, t('logTitle')),
              h(
                'div',
                { className: 'dsh-im-log' },
                log.map((entry) => `${new Date(entry.at).toLocaleTimeString()} ${entry.level} ${entry.message}`).join('\n'),
              ),
            )
          : null;

      const statusCard = h(
        'div',
        { className: 'dsh-im-card' },
        h(
          'div',
          { className: 'dsh-im-row' },
          h('span', { className: 'dsh-im-dot', 'data-s': dot }),
          h(
            'div',
            { className: 'dsh-im-main' },
            h('div', { className: 'dsh-im-title' }, t('title')),
            h('div', { className: 'dsh-im-sub' }, !state.supported ? t('unsupported') : stateLabel(t, engine)),
          ),
          h(
            'div',
            { className: 'dsh-im-actions' },
            h('button', { className: 'dsh-im-btn', disabled: busy, onClick: () => run('probe') }, t('refresh')),
            state.supported
              ? h('button', { className: 'dsh-im-btn', disabled: busy, onClick: () => run('restart') }, t('restart'))
              : null,
          ),
        ),
        probeBlock(state.probe, t),
        binRow,
        engineRow,
      );

      return h(
        'div',
        { className: 'dsh-im' },
        statusCard,
        doctorBlock,
        configRow,
        logBlock,
        note ? h('div', { className: 'dsh-im-note', 'data-tone': note.tone }, note.text) : null,
        error ? h('div', { className: 'dsh-im-note', 'data-tone': 'err' }, t('unreachable')) : null,
        h(
          'div',
          { className: 'dsh-im-sub' },
          h(
            'a',
            { href: 'https://github.com/Cyberbolt/dsh-iphone-mirroring#readme', target: '_blank', rel: 'noopener noreferrer' },
            t('guide'),
          ),
          state.plugin ? ' · v' + state.plugin : '',
        ),
      );
    }

    function probeBlock(probe, t) {
      if (!probe) return null;
      if (probe.ok) return h('div', { className: 'dsh-im-note', 'data-tone': 'ok' }, format(t('probeOk'), { v: probe.text || 'ok' }));
      return h('div', { className: 'dsh-im-note', 'data-tone': 'err' }, format(t('probeFail'), { v: probe.error || 'error' }));
    }

    function makeCard(boundT) {
      return function IphoneMirroringCard(props) {
        const t = typeof props.t === 'function' ? props.t : boundT;
        if (props.view === 'summary') return h(Summary, { t });
        return h(Page, { t });
      };
    }

    function apply(ctx) {
      const t =
        ctx.locale && typeof ctx.locale.bind === 'function'
          ? ctx.locale.bind(NS)
          : (key) => zh[key] || en[key] || key;
      if (ctx.locale && typeof ctx.locale.register === 'function') {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-iphone-mirroring: dictionaries');
      }
      const Card = makeCard(t);
      const mount = (name, key) => {
        const register = () => ctx.slots.register({ name, key, locale: NS }, Card);
        ctx.effect(
          () => (typeof ctx.slots.inject === 'function' ? ctx.slots.inject(name, register) : register()),
          `dsh-iphone-mirroring: ${name}`,
        );
      };
      mount('plugins.bundle.config', PKG);
      mount('plugins.row.config', `${PKG}#${ROW}`);
    }

    exports.apply = apply;
    exports.inject = ['slots', 'locale'];
    return module.exports;
  },
});
