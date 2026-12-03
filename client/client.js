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

    /**
     * The advanced overrides: tuning for the engine and the read-back, not
     * settings a user needs to make. They stay in cordis.patch.yml and are shown
     * read-only so the card never hides what is actually running.
     */
    const ADVANCED_KEYS = [
      'surface',
      'screenChars',
      'deltaMax',
      'pasteConsent',
      'inputPath',
      'timeoutMs',
      'startTimeoutMs',
      'maxRestarts',
    ];

    const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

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
      binMissing:
        'No engine is available: the bundled copy is missing and no mirroir-mcp was found. Reinstall the plugin, or install the engine yourself.',
      binOutdated: 'Older than the validated version; some tools may differ.',
      binSourceConfig: 'from plugin config',
      binSourceEnv: 'from MIRROIR_BIN',
      binSourceDshEnv: 'from DSH_MIRROIR_BIN',
      binSourceHome: 'from ~/.local/bin',
      binSourcePath: 'from PATH',
      binSourceBundled: 'shipped with this plugin',
      bundledTitle: 'Bundled engine',
      bundledPresent: 'mirroir %v · sha256 %s · Apache-2.0',
      bundledUpdates: 'It is replaced when the plugin is updated; the upstream self-update commands do not apply.',
      bundledStale:
        'This copy is %v but the plugin expects %e: run `pnpm vendor:engine` in a development checkout, or reinstall the plugin.',
      bundledMissing:
        'This install has no bundled engine (a development checkout that never ran `pnpm vendor:engine`).',
      bundledArch:
        'The bundled engine is an Apple Silicon (arm64) macOS build; this Mac cannot run it.',
      bundledUnusable: 'The bundled engine cannot be used: %v',
      bundledOverride:
        '`bin`, MIRROIR_BIN or DSH_MIRROIR_BIN still override it with your own engine.',
      peersTitle: 'Other mirroir clients',
      peerSame: 'pid %v · this install',
      peerDiff: 'pid %v · %s · another install',
      peerPath: 'pid %v · %s',
      peerUnknown: 'pid %v',
      peersHint:
        'Two clients can drive one phone; keep one writer. A different engine install does not share the engine’s own lock.',
      engineTitle: 'Engine',
      engineProtocol: 'protocol %v',
      engineServer: 'mirroir %v',
      engineRestarts: '%n restart(s) in the last minute',
      engineLastError: 'last error: %v',
      concurrency:
        'Another client runs this same engine path too (for example an MCP row). Two writers can fight over the phone; disable one of them.',
      configTitle: 'Settings',
      configIntro:
        'These two settings are yours. Saving writes them to this profile’s cordis.patch.yml and restarts this plugin, so the tools and the approval gate are rebuilt.',
      configApprovals: 'Approvals',
      configApprovalsSensitive: 'Ask before risky actions (sensitive)',
      configApprovalsAll: 'Ask before every change (all)',
      configApprovalsNone: 'Never ask (none)',
      configApprovalsHint:
        'Read-only calls never ask. “all” covers every action that changes the phone; “none” leaves the engine’s own permissions as the only gate.',
      configAdvancedTools: 'Advanced tools',
      configAdvancedToolsHint:
        'Adds the nine opt-in tools: gesture, touch, hold, record, measure, target, notes, listen, network. They add schema to every request.',
      configSave: 'Save',
      configSaving: 'Saving…',
      configSaved: 'Saved. This plugin row restarted with the new settings.',
      configFailed: 'That did not save: %v',
      configUnconfirmed: 'the plugin did not report the new value in time',
      configUnwritable:
        'This profile cannot save plugin settings here. Set `approvals` or `advancedTools` under the same `id` in cordis.patch.yml, then restart DeepSeek Harness.',
      configEffectiveTitle: 'Advanced values (read-only)',
      configEffectiveHint: 'Set these in cordis.patch.yml; the plugin README lists them.',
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
      unsupportedArch:
        'This plugin runs only on Apple Silicon Macs; this Mac reports %arch, so no tools are registered.',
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
      binMissing:
        '没有可用的引擎：插件自带的那份不在了，也没找到 mirroir-mcp。重装插件，或自己装一个引擎。',
      binOutdated: '比验证过的版本旧，个别工具可能不同。',
      binSourceConfig: '来自插件配置',
      binSourceEnv: '来自 MIRROIR_BIN',
      binSourceDshEnv: '来自 DSH_MIRROIR_BIN',
      binSourceHome: '来自 ~/.local/bin',
      binSourcePath: '来自 PATH',
      binSourceBundled: '随插件自带',
      bundledTitle: '自带引擎',
      bundledPresent: 'mirroir %v · sha256 %s · Apache-2.0',
      bundledUpdates: '它随插件更新而被替换，上游的自更新命令对它不适用。',
      bundledStale:
        '这份是 %v，插件期望 %e：在开发检出里跑 `pnpm vendor:engine`，或重装插件。',
      bundledMissing: '这个安装里没有自带引擎（开发检出，还没跑过 `pnpm vendor:engine`）。',
      bundledArch: '自带引擎是 Apple Silicon（arm64）的 macOS 构建，这台 Mac 跑不了。',
      bundledUnusable: '自带引擎不可用：%v',
      bundledOverride: '`bin`、MIRROIR_BIN、DSH_MIRROIR_BIN 仍然可以用你自己的引擎覆盖它。',
      peersTitle: '其他 mirroir 客户端',
      peerSame: 'pid %v · 同一份安装',
      peerDiff: 'pid %v · %s · 另一份安装',
      peerPath: 'pid %v · %s',
      peerUnknown: 'pid %v',
      peersHint: '两个客户端能同时驱动一台手机，只保留一个写手；另一份引擎安装不共用引擎自己的锁。',
      engineTitle: '引擎',
      engineProtocol: '协议 %v',
      engineServer: 'mirroir %v',
      engineRestarts: '最近一分钟重启 %n 次',
      engineLastError: '上次错误：%v',
      concurrency: '还有另一个客户端在用同一个引擎路径（例如 MCP 行）。两个写手会抢同一台手机，关掉其中一个。',
      configTitle: '设置',
      configIntro:
        '这两个设置属于你。保存会写进这个 profile 的 cordis.patch.yml，并重启这个插件，工具面和审批门随之重建。',
      configApprovals: '审批',
      configApprovalsSensitive: '有风险的动作前询问（sensitive）',
      configApprovalsAll: '每次改动都询问（all）',
      configApprovalsNone: '从不询问（none）',
      configApprovalsHint:
        '只读调用永远不问。`all` 覆盖所有会改动手机的动作；`none` 只剩引擎自己的权限配置这一道闸。',
      configAdvancedTools: '高级工具',
      configAdvancedToolsHint:
        '再加上那 9 个可选工具：手势、触控、长按、录制、测量、定位、备忘、监听、网络。它们会给每次请求增加 schema。',
      configSave: '保存',
      configSaving: '正在保存…',
      configSaved: '已保存。这个插件行已按新设置重启。',
      configFailed: '没有保存成功：%v',
      configUnconfirmed: '插件没能在预期时间内报出新值',
      configUnwritable:
        '这个 profile 不能在这里保存插件设置。请在 cordis.patch.yml 里按同一个 `id` 设置 `approvals` 或 `advancedTools`，然后重启 DeepSeek Harness。',
      configEffectiveTitle: '高级取值（只读）',
      configEffectiveHint: '这些在 cordis.patch.yml 里设置，含义见插件 README。',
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
      unsupportedArch:
        '本插件只支持 Apple Silicon 的 Mac；这台 Mac 报告 %arch，不注册任何工具。',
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
.dsh-im-field { display: flex; flex-direction: column; gap: 4px; }
.dsh-im-label { font-weight: 600; display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.dsh-im-select { font: inherit; font-weight: 400; color: inherit; background: var(--dsw-alias-fill-1, transparent); border: 1px solid var(--dsw-alias-border-1, rgba(127,127,127,.35)); border-radius: 7px; padding: 4px 8px; }
.dsh-im-check { display: flex; gap: 8px; align-items: center; cursor: pointer; }
.dsh-im-check input { margin: 0; }
.dsh-im-note { border-radius: 8px; padding: 8px 10px; background: var(--dsw-alias-fill-2, rgba(127,127,127,.12)); }
.dsh-im-note[data-tone="err"] { background: color-mix(in srgb, var(--dsw-alias-danger, #cf4242) 14%, transparent); }
.dsh-im-note[data-tone="ok"] { background: color-mix(in srgb, var(--dsw-alias-success, #2e9e5b) 14%, transparent); }
.dsh-im-log { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--dsw-alias-text-2, #777); max-height: 120px; overflow: auto; white-space: pre-wrap; }
`;

    function ensureCss() {
      try {
        // Reuse the sheet across remounts, but rewrite it when this build's text
        // differs: a hot-reloaded client must not keep an older card's rules.
        const existing = document.getElementById('dsh-im-css');
        if (existing) {
          if (existing.textContent !== CSS) existing.textContent = CSS;
          return;
        }
        const style = document.createElement('style');
        style.id = 'dsh-im-css';
        style.textContent = CSS;
        document.head.appendChild(style);
      } catch {
        /* no DOM (should not happen in the browser half) */
      }
    }

    async function request(action, payload) {
      const init =
        action === undefined
          ? { headers: { accept: 'application/json' } }
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify(Object.assign({}, payload, { action: action })),
            };
      const response = await fetch(ROUTE, init);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const failure = new Error(body.error || 'HTTP ' + response.status);
        failure.status = response.status;
        throw failure;
      }
      return body;
    }

    function usePanel() {
      const [state, setState] = useState(null);
      const [error, setError] = useState(null);
      const [misses, setMisses] = useState(0);
      const [busy, setBusy] = useState(false);

      const load = useCallback(async () => {
        try {
          const next = await request();
          setState(next);
          setError(null);
          setMisses(0);
          return next;
        } catch (failure) {
          const message = String((failure && failure.message) || failure);
          setError(message);
          setMisses((count) => count + 1);
          return null;
        }
      }, []);

      useEffect(() => {
        load();
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
      }, [load]);

      const act = useCallback(async (action, payload) => {
        setBusy(true);
        try {
          const next = await request(action, payload);
          setState(next);
          setError(null);
          setMisses(0);
          return next;
        } catch (failure) {
          setError(String((failure && failure.message) || failure));
          return null;
        } finally {
          setBusy(false);
        }
      }, []);

      return { state, error, misses, busy, load, act };
    }

    function dotFor(state) {
      if (!state) return 'warn';
      if (!state.supported) return 'warn';
      if (state.engine && state.engine.state === 'ready') return 'ready';
      if (state.bin) return 'warn';
      return 'fail';
    }

    function supportText(state, t) {
      if (state.supported) return '';
      if (state.unsupportedReason === 'arch') {
        return format(t('unsupportedArch'), { arch: state.arch || 'unknown' });
      }
      return t('unsupported');
    }

    function Summary({ t }) {
      const { state, error } = usePanel();
      if (error && !state) return h('div', { className: 'dsh-im-sub' }, t('unreachable'));
      if (!state) return h('div', { className: 'dsh-im-sub' }, t('loading'));
      const dot = dotFor(state);
      const text = !state.supported
        ? supportText(state, t)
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
        bundled: 'binSourceBundled',
        'home-local-bin': 'binSourceHome',
        path: 'binSourcePath',
      };
      return t(map[source] || 'binSourceHome');
    }

    function peersNote(state, t) {
      if (!state.supported) return null;
      const peers = state.peers || [];
      if (peers.length === 0) return null;
      const parts = peers.map((peer) =>
        peer.sameInstall === true
          ? format(t('peerSame'), { v: peer.pid })
          : peer.sameInstall === false
            ? format(t('peerDiff'), { v: peer.pid, s: peer.path || '?' })
            : peer.path
              ? format(t('peerPath'), { v: peer.pid, s: peer.path })
              : format(t('peerUnknown'), { v: peer.pid }),
      );
      return h(
        'div',
        { className: 'dsh-im-note', 'data-tone': 'err' },
        t('peersTitle') + ' · ' + parts.join(' · ') + '. ' + t('peersHint'),
      );
    }

    function bundledBlockFor(state, t) {
      const bundled = state.bundled;
      if (!bundled) return null;
      const manifest = bundled.manifest || {};
      const version = bundled.version || '?';
      const sha = manifest.binarySha256 ? String(manifest.binarySha256).slice(0, 12) + '…' : '—';
      const text =
        bundled.state === 'present'
          ? format(t('bundledPresent'), { v: version, s: sha })
          : bundled.state === 'missing'
            ? t('bundledMissing')
            : bundled.state === 'unsupported-arch'
              ? t('bundledArch')
              : format(t('bundledUnusable'), { v: bundled.reason || 'unknown' });
      const dot = bundled.state === 'present' ? (bundled.stale ? 'warn' : 'ready') : 'warn';
      return h(
        'div',
        { className: 'dsh-im-card' },
        h(
          'div',
          { className: 'dsh-im-row' },
          h('span', { className: 'dsh-im-dot', 'data-s': dot }),
          h(
            'div',
            { className: 'dsh-im-main' },
            h('div', { className: 'dsh-im-title' }, t('bundledTitle')),
            h('div', { className: 'dsh-im-sub' }, text),
            manifest.url
              ? h(
                  'div',
                  { className: 'dsh-im-sub' },
                  h(
                    'a',
                    { href: manifest.url, target: '_blank', rel: 'noopener noreferrer' },
                    'mirroir-mcp ' + version + ' (Apache-2.0)',
                  ),
                )
              : null,
            bundled.stale
              ? h(
                  'p',
                  { className: 'dsh-im-hint' },
                  format(t('bundledStale'), { v: version, e: bundled.expected || version }),
                )
              : null,
            h('p', { className: 'dsh-im-hint' }, t('bundledUpdates')),
            h('p', { className: 'dsh-im-hint' }, t('bundledOverride')),
          ),
        ),
      );
    }

    /** Whether a fresh panel state already carries the settings that were sent. */
    function savedSettings(config, wanted) {
      return (
        !!config &&
        config.approvals === wanted.approvals &&
        (config.advancedTools === true) === wanted.advancedTools
      );
    }

    function advancedCard(config, t) {
      const lines = ADVANCED_KEYS.filter((key) => config[key] !== undefined).map(
        (key) => key + ': ' + String(config[key]),
      );
      return h(
        'details',
        { className: 'dsh-im-card' },
        h('summary', { className: 'dsh-im-title' }, t('configEffectiveTitle')),
        h('div', { className: 'dsh-im-log' }, lines.join('\n')),
        h('p', { className: 'dsh-im-hint' }, t('configEffectiveHint')),
      );
    }

    /**
     * The two settings a user owns, saved through the Host's configuration
     * editor. The write restarts this plugin row before the editor resolves, so
     * the save request's own answer cannot be trusted; success is confirmed by
     * reading the effective values back, and only then is it reported.
     */
    function ConfigCard({ state, t, load, busy }) {
      const config = state.config || {};
      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const [note, setNote] = useState(null);
      const writable = state.configWritable === true && typeof config.approvals === 'string';
      const current = { approvals: config.approvals, advancedTools: config.advancedTools === true };
      const value = draft || current;
      const dirty =
        value.approvals !== current.approvals || value.advancedTools !== current.advancedTools;

      const change = (patch) => {
        setDraft(Object.assign({}, value, patch));
        setNote(null);
      };

      const save = async () => {
        setSaving(true);
        setNote(null);
        const wanted = { approvals: value.approvals, advancedTools: value.advancedTools === true };
        let failure = null;
        try {
          const answer = await request('saveConfig', wanted);
          if (answer && answer.actionError) failure = answer.actionError;
        } catch (problem) {
          // A refused patch answers 4xx and writes nothing. Anything else — a
          // dropped response while the row restarts — is confirmed by reading.
          if (problem && problem.status >= 400 && problem.status < 500) {
            failure = problem.message;
          }
        }
        let applied = false;
        if (failure === null) {
          for (let attempt = 0; attempt < 6 && !applied; attempt += 1) {
            await sleep(attempt === 0 ? 300 : 1200);
            const next = await request().catch(() => null);
            applied = savedSettings(next && next.config, wanted);
          }
        }
        setSaving(false);
        if (applied) {
          setDraft(null);
          setNote({ tone: 'ok', text: t('configSaved') });
          await load();
          return;
        }
        setNote({
          tone: 'err',
          text: format(t('configFailed'), { v: failure || t('configUnconfirmed') }),
        });
      };

      return h(
        'div',
        { className: 'dsh-im-card' },
        h('div', { className: 'dsh-im-title' }, t('configTitle')),
        h('p', { className: 'dsh-im-hint' }, t('configIntro')),
        writable
          ? h(
              'div',
              { className: 'dsh-im-field' },
              h(
                'label',
                { className: 'dsh-im-label' },
                t('configApprovals'),
                h(
                  'select',
                  {
                    className: 'dsh-im-select',
                    value: value.approvals,
                    disabled: saving || busy,
                    onChange: (event) => change({ approvals: event.target.value }),
                  },
                  h('option', { value: 'sensitive' }, t('configApprovalsSensitive')),
                  h('option', { value: 'all' }, t('configApprovalsAll')),
                  h('option', { value: 'none' }, t('configApprovalsNone')),
                ),
              ),
              h('p', { className: 'dsh-im-hint' }, t('configApprovalsHint')),
            )
          : h(
              'p',
              { className: 'dsh-im-sub' },
              'approvals: ' + current.approvals + ' · advancedTools: ' + String(current.advancedTools),
            ),
        writable
          ? h(
              'div',
              { className: 'dsh-im-field' },
              h(
                'label',
                { className: 'dsh-im-check' },
                h('input', {
                  type: 'checkbox',
                  checked: value.advancedTools === true,
                  disabled: saving || busy,
                  onChange: (event) => change({ advancedTools: event.target.checked }),
                }),
                h('span', { className: 'dsh-im-label' }, t('configAdvancedTools')),
              ),
              h('p', { className: 'dsh-im-hint' }, t('configAdvancedToolsHint')),
            )
          : h('p', { className: 'dsh-im-hint' }, t('configUnwritable')),
        writable
          ? h(
              'div',
              { className: 'dsh-im-actions' },
              h(
                'button',
                {
                  className: 'dsh-im-btn',
                  'data-primary': '1',
                  disabled: !dirty || saving || busy,
                  onClick: save,
                },
                saving ? t('configSaving') : t('configSave'),
              ),
            )
          : null,
        note ? h('div', { className: 'dsh-im-note', 'data-tone': note.tone }, note.text) : null,
        advancedCard(config, t),
      );
    }

    function Page({ t }) {
      ensureCss();
      const { state, error, misses, busy, load, act } = usePanel();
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

      const configRow = h(ConfigCard, { state, t, load, busy });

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

      const doctorBlock = state.supported
        ? h(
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
          )
        : null;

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
            h('div', { className: 'dsh-im-sub' }, !state.supported ? supportText(state, t) : stateLabel(t, engine)),
          ),
          state.supported
            ? h(
                'div',
                { className: 'dsh-im-actions' },
                h('button', { className: 'dsh-im-btn', disabled: busy, onClick: () => run('probe') }, t('refresh')),
                h('button', { className: 'dsh-im-btn', disabled: busy, onClick: () => run('restart') }, t('restart')),
              )
            : null,
        ),
        state.supported ? probeBlock(state.probe, t) : null,
        state.supported ? binRow : null,
        state.supported ? engineRow : null,
      );

      return h(
        'div',
        { className: 'dsh-im' },
        statusCard,
        peersNote(state, t),
        bundledBlockFor(state, t),
        doctorBlock,
        configRow,
        logBlock,
        note ? h('div', { className: 'dsh-im-note', 'data-tone': note.tone }, note.text) : null,
        // One missed poll is a plugin row restarting after a settings save, not
        // a dead Host; only a run of misses earns the "unreachable" line.
        error && misses >= 2
          ? h('div', { className: 'dsh-im-note', 'data-tone': 'err' }, t('unreachable'))
          : null,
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
