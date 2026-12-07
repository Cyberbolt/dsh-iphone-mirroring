/**
 * Plugin wiring: one plugin row becomes a tool surface, an approval guard, a
 * skill and a status route. Every resource is registered inside `ctx.effect`
 * so unloading the plugin removes it.
 */

import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import type {
  AttachmentsService,
  ConnectionService,
  DshContext,
  ImageAttachmentRef,
  SaveImageAttachment,
  SkillsService,
  WebServerService,
} from '../dsh/contracts.js';
import {
  installHints,
  isAtLeast,
  lookupBin,
  missingEngineHint,
  probeVersion,
  type BinSource,
} from '../engine/bin.js';
import {
  detectBundledEngine,
  inspectBundledEngine,
  type BundledEngine,
  type BundledStatus,
} from '../engine/bundled.js';
import { Engine } from '../engine/engine.js';
import { InputPathSwitch } from '../engine/input-path.js';
import { hostSupport, unsupportedSentence, type HostSupport } from '../engine/platform.js';
import { describeError } from '../engine/result.js';
import { buildToolDefinitions } from '../tools/build.js';
import { ALL_SPECS } from '../tools/specs.js';
import { TargetGuard } from '../tools/target.js';
import { createLogger, type Logger } from '../util/log.js';
import { registerApprovalGuard } from './approvals.js';
import { describeConfig, resolveConfig, type ConfigPatch, type PluginConfig } from './config.js';
import { canWriteConfig, saveUserConfig } from './config-write.js';
import {
  adaptDoctorForBundled,
  runDoctor,
  unsupportedDoctor,
  type DoctorReport,
} from './doctor.js';
import { createPanelRoute, type PanelBinary, type PanelState, type ProbeResult } from './panel.js';
import { findPeers, type PeerEngine } from './peers.js';
import { SKILL_NAME, skillRegistration } from './skill-manual.js';

export const PLUGIN_NAME = 'dsh-iphone-mirroring';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function packageVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const manifest = require('../../package.json') as { version?: unknown };
    return typeof manifest.version === 'string' ? manifest.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function isAttachments(service: unknown): service is AttachmentsService {
  return (
    typeof service === 'object' &&
    service !== null &&
    typeof (service as { saveImages?: unknown }).saveImages === 'function'
  );
}

function isSkills(service: unknown): service is SkillsService {
  return (
    typeof service === 'object' &&
    service !== null &&
    typeof (service as { register?: unknown }).register === 'function'
  );
}

function isWebServer(service: unknown): service is WebServerService {
  return (
    typeof service === 'object' &&
    service !== null &&
    typeof (service as { register?: unknown }).register === 'function' &&
    typeof (service as { getOrigin?: unknown }).getOrigin === 'function'
  );
}

function isConnection(service: unknown): service is ConnectionService {
  return (
    typeof service === 'object' &&
    service !== null &&
    typeof (service as { requestRejection?: unknown }).requestRejection === 'function'
  );
}

export async function apply(ctx: DshContext, rawConfig: unknown): Promise<void> {
  const logger = createLogger(PLUGIN_NAME);
  let config: PluginConfig;
  try {
    config = resolveConfig(rawConfig, (message) => {
      logger.warn(message);
    });
  } catch (error) {
    logger.error(`invalid configuration: ${describeError(error)}`);
    throw error;
  }

  const version = packageVersion();
  // The plugin supports Apple Silicon Macs only. The package metadata already
  // makes npm refuse an Intel install; this gate covers a linked checkout or a
  // local directory install that bypassed that check.
  const support = hostSupport();
  const supported = support.supported;
  // Detected once: the vendor tree cannot change under a running plugin, and
  // the panel reports the same value the engine will use.
  const bundled = detectBundledEngine();
  const bundledStatus = inspectBundledEngine();
  logger.info(
    `activated v${version} on ${support.platform}/${support.arch} with ${JSON.stringify(describeConfig(config))}`,
  );
  logger.info(
    bundled === undefined
      ? `bundled engine: ${bundledStatus.state}${bundledStatus.reason === undefined ? '' : ` (${bundledStatus.reason})`}`
      : `bundled engine: mirroir ${bundled.version} at ${bundled.path}`,
  );

  // The engine reads `windowInput` from its environment once per process, so the
  // object is kept and changed (then the child restarted) when a scroll needs the
  // HID path.
  const engineEnv: NodeJS.ProcessEnv = {};
  const engine = new Engine({
    env: engineEnv,
    binConfig: config.bin,
    clientVersion: version,
    requestTimeoutMs: config.timeoutMs,
    startTimeoutMs: config.startTimeoutMs,
    maxRestarts: config.maxRestarts,
    logger,
    ...(bundled === undefined ? {} : { bundled }),
  });
  ctx.effect(
    () => () => {
      void engine.close();
    },
    `${PLUGIN_NAME}: engine`,
  );

  const saveImage = async (
    bytes: Uint8Array,
    mediaType: string,
  ): Promise<ImageAttachmentRef | undefined> => {
    const service = ctx.get('attachments');
    if (!isAttachments(service) || !IMAGE_TYPES.has(mediaType)) return undefined;
    const refs = await service.saveImages([
      {
        data: bytes,
        mediaType: mediaType as SaveImageAttachment['mediaType'],
        name: `iphone-${Date.now()}.${mediaType === 'image/jpeg' ? 'jpg' : mediaType.slice(6)}`,
      },
    ]);
    // The host returns durable references as objects. Anything else (an older
    // host, an unexpected provider) is reported as "not attached" rather than
    // handed to a schema that would reject it.
    const ref = refs[0] as Partial<ImageAttachmentRef> | undefined;
    if (ref === undefined || typeof ref.attachmentId !== 'string') return undefined;
    return ref as ImageAttachmentRef;
  };

  if (supported) {
    const targets = new TargetGuard();
    const inputPath = new InputPathSwitch(engine, config.inputPath, engineEnv, logger);
    const definitions = buildToolDefinitions({
      engine,
      targets,
      surface: config.surface,
      screenChars: config.screenChars,
      deltaMax: config.deltaMax,
      pasteConsent: config.pasteConsent,
      ...(inputPath.maySwitch ? { hidInput: inputPath } : {}),
      logger,
      saveImage,
      ...(bundled === undefined
        ? {}
        : {
            bundledEngine: {
              version: bundled.version,
              ...(bundledStatus.manifest?.binarySha256 === undefined
                ? {}
                : { sha256: bundledStatus.manifest.binarySha256 }),
            },
          }),
    });
    for (const definition of definitions) {
      ctx.effect(() => ctx.tools.register(definition), `${PLUGIN_NAME}: ${definition.name}`);
    }
    registerApprovalGuard(ctx, {
      mode: config.approvals,
      specs: ALL_SPECS,
      engine,
      logger,
    });
    logger.info(
      `registered ${definitions.length} tools (${definitions.map((tool) => tool.name).join(', ')})`,
    );
  } else {
    logger.error(
      support.reason === 'arch'
        ? `this plugin supports Apple Silicon Macs only; ${support.platform}/${support.arch} is not supported, so no tools were registered.`
        : `iPhone Mirroring exists only on macOS; ${support.platform}/${support.arch} is not supported, so no tools were registered.`,
    );
  }

  // A skill that tells the model to call the iphone_* tools would be a dead end
  // on a host where they were never registered.
  if (supported) registerSkill(ctx, logger);
  registerPanel(ctx, { config, engine, version, support, logger, bundled, bundledStatus });
}

function registerSkill(ctx: DshContext, logger: Logger): void {
  ctx.inject(['skills'], (sub) => {
    const skills = sub.get('skills');
    if (!isSkills(skills)) return;
    sub.effect(() => skills.register(skillRegistration()), `${PLUGIN_NAME}: skill`);
    logger.info(`skill \`${SKILL_NAME}\` registered`);
  });
}

interface PanelContext {
  readonly config: PluginConfig;
  readonly engine: Engine;
  readonly version: string;
  readonly support: HostSupport;
  readonly logger: Logger;
  readonly bundled: BundledEngine | undefined;
  readonly bundledStatus: BundledStatus;
}

/** How long a peer scan is reused; the card polls every 5 s. */
const PEERS_TTL_MS = 60_000;

function registerPanel(ctx: DshContext, panel: PanelContext): void {
  const { config, engine, version, support, logger, bundled, bundledStatus } = panel;
  const { supported } = support;

  let peerCache: readonly PeerEngine[] = [];
  let peersAt = 0;
  const peers = async (): Promise<readonly PeerEngine[]> => {
    // Nothing runs on an unsupported host, so "another client" is not a finding
    // there; skipping the scan also keeps the panel off the process table.
    if (!supported) return [];
    const now = Date.now();
    if (now - peersAt < PEERS_TTL_MS) return peerCache;
    const snapshot = engine.snapshot();
    peerCache = await findPeers({
      ...(snapshot.pid === undefined ? {} : { ownPid: snapshot.pid }),
      ...(snapshot.bin === undefined ? {} : { ownBinary: snapshot.bin.path }),
    });
    peersAt = now;
    return peerCache;
  };

  const resolveBinaryPath = async (): Promise<PanelBinary | null> => {
    // The host gate comes first: never probe (or name) an engine on a Mac where
    // the plugin did not register a single tool.
    if (!supported) return null;
    const fromEngine = engine.snapshot().bin;
    if (fromEngine !== undefined) return fromEngine;
    const lookup = lookupBin(config.bin, process.env, os.homedir(), bundled ?? null);
    if (lookup.status === 'missing') return null;
    const probe = await probeVersion(lookup.bin.path, 10_000);
    return {
      path: lookup.bin.path,
      source: lookup.bin.source,
      ...(probe.version === undefined ? {} : { version: probe.version }),
      outdated: probe.version !== undefined && !isAtLeast(probe.version),
    };
  };

  const buildState = async (): Promise<PanelState> => ({
    plugin: version,
    platform: support.platform,
    arch: support.arch,
    supported,
    unsupportedReason: support.reason ?? null,
    bin: await resolveBinaryPath(),
    // Read from disk on every poll: it is one `stat`, and it lets a developer
    // who just ran `pnpm vendor:engine` see the result without a restart.
    bundled: inspectBundledEngine(),
    peers: await peers(),
    engine: engine.snapshot(),
    config: describeConfig(config),
    // Read on every poll: the configuration editor can appear after this row
    // (it is another entry in the same profile) and a row's addressability can
    // change with the profile, so neither is cached at activation.
    configWritable: canWriteConfig(ctx),
    installHints: installHints(),
    log: logger.recent(20),
    checkedAt: Date.now(),
  });

  const doctor = async (): Promise<DoctorReport> => {
    if (!supported) return unsupportedDoctor(support);
    const bin = await resolveBinaryPath();
    if (bin === null) {
      return {
        ok: 0,
        warned: 0,
        failed: 1,
        lines: [
          {
            level: 'fail',
            text: 'No engine is available: the bundled copy is missing and no mirroir-mcp was found.',
          },
          { level: 'fix', text: 'Reinstall or update the plugin to restore its bundled engine.' },
          { level: 'fix', text: `Otherwise install one: ${installHints().join('   or   ')}` },
          { level: 'info', text: missingEngineHint() },
        ],
        raw: '',
      };
    }
    const report = await runDoctor(bin.path);
    return adaptDoctorForBundled(report, {
      source: bin.source as BinSource,
      version: bundledStatus.version,
    });
  };

  const copyInstall = (): Promise<void> => {
    if (!supported) return Promise.reject(new Error(unsupportedSentence(support)));
    return new Promise((resolve, reject) => {
      const child = execFile('/usr/bin/pbcopy', [], (error) => {
        if (error !== null) reject(error);
        else resolve();
      });
      child.stdin?.end(installHints().join('\n'));
    });
  };

  const restart = async (): Promise<void> => {
    if (!supported) throw new Error(unsupportedSentence(support));
    await engine.restart();
  };

  const probe = (): Promise<ProbeResult> => {
    if (!supported) return Promise.resolve({ ok: false, error: unsupportedSentence(support) });
    return engine.health();
  };

  const saveConfig = async (patch: ConfigPatch): Promise<void> => {
    await saveUserConfig(ctx, patch);
    // Reaching here means the profile accepted the write; the editor has
    // already restarted this row, so this is the only trace in the old
    // instance's log.
    logger.info(`settings saved from the panel: ${Object.keys(patch).join(', ')}`);
  };

  // The route is only served where the Host's access check exists: a panel
  // without it would be the unauthenticated route this plugin is not.
  ctx.inject(['webServer', 'connection'], (sub) => {
    const server = sub.get('webServer');
    if (!isWebServer(server)) {
      logger.warn('no webServer service: the plugin panel is not available.');
      return;
    }
    const connection = sub.get('connection');
    if (!isConnection(connection)) {
      logger.warn(
        'no connection service: the panel route stays unregistered, because its access check lives there.',
      );
      return;
    }
    const route = createPanelRoute({
      getOrigin: () => server.getOrigin(),
      state: buildState,
      actions: {
        doctor,
        restart,
        probe,
        copyInstall,
        saveConfig,
      },
      logger,
      requestRejection: (request) => connection.requestRejection(request),
    });
    sub.effect(() => server.register(route), `${PLUGIN_NAME}: panel route`);
    logger.info('panel route registered');
  });
}
