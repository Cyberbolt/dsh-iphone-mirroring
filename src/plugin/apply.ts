/**
 * Plugin wiring: one plugin row becomes a tool surface, an approval guard, a
 * skill and a status route. Every resource is registered inside `ctx.effect`
 * so unloading the plugin removes it.
 */

import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import type {
  AttachmentsService,
  DshContext,
  ImageAttachmentRef,
  SaveImageAttachment,
  SkillsService,
  WebServerService,
} from '../dsh/contracts.js';
import { installHints, isAtLeast, lookupBin, probeVersion } from '../engine/bin.js';
import { Engine } from '../engine/engine.js';
import { describeError } from '../engine/result.js';
import { buildToolDefinitions } from '../tools/build.js';
import { selectSpecs } from '../tools/specs.js';
import { TargetGuard } from '../tools/target.js';
import { createLogger, type Logger } from '../util/log.js';
import { registerApprovalGuard } from './approvals.js';
import { describeConfig, resolveConfig, type PluginConfig } from './config.js';
import { runDoctor, type DoctorReport } from './doctor.js';
import { createPanelRoute, type PanelBinary, type PanelState, type ProbeResult } from './panel.js';
import { SKILL_DESCRIPTION, SKILL_MANUAL, SKILL_NAME, SKILL_WHEN_TO_USE } from './skill-manual.js';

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
  const supported = process.platform === 'darwin';
  logger.info(
    `activated v${version} on ${process.platform} with ${JSON.stringify(describeConfig(config))}`,
  );

  const engine = new Engine({
    binConfig: config.bin,
    clientVersion: version,
    requestTimeoutMs: config.timeoutMs,
    startTimeoutMs: config.startTimeoutMs,
    maxRestarts: config.maxRestarts,
    logger,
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
    const definitions = buildToolDefinitions({
      engine,
      targets,
      language: config.language,
      surface: config.surface,
      screenChars: config.screenChars,
      deltaMax: config.deltaMax,
      advancedTools: config.advancedTools,
      logger,
      saveImage,
    });
    for (const definition of definitions) {
      ctx.effect(() => ctx.tools.register(definition), `${PLUGIN_NAME}: ${definition.name}`);
    }
    registerApprovalGuard(ctx, {
      mode: config.approvals,
      specs: selectSpecs(config.advancedTools),
      engine,
      logger,
    });
    logger.info(
      `registered ${definitions.length} tools (${definitions.map((tool) => tool.name).join(', ')})`,
    );
  } else {
    logger.warn('iPhone Mirroring exists only on macOS; no tools were registered.');
  }

  registerSkill(ctx, logger);
  registerPanel(ctx, { config, engine, version, supported, logger });
}

function registerSkill(ctx: DshContext, logger: Logger): void {
  ctx.inject(['skills'], (sub) => {
    const skills = sub.get('skills');
    if (!isSkills(skills)) return;
    sub.effect(
      () =>
        skills.register({
          name: SKILL_NAME,
          description: SKILL_DESCRIPTION,
          content: SKILL_MANUAL,
          whenToUse: SKILL_WHEN_TO_USE,
          invocation: { modelInvocable: true, userInvocable: true },
        }),
      `${PLUGIN_NAME}: skill`,
    );
    logger.info(`skill \`${SKILL_NAME}\` registered`);
  });
}

interface PanelContext {
  readonly config: PluginConfig;
  readonly engine: Engine;
  readonly version: string;
  readonly supported: boolean;
  readonly logger: Logger;
}

function registerPanel(ctx: DshContext, panel: PanelContext): void {
  const { config, engine, version, supported, logger } = panel;

  const resolveBinaryPath = async (): Promise<PanelBinary | null> => {
    const fromEngine = engine.snapshot().bin;
    if (fromEngine !== undefined) return fromEngine;
    const lookup = lookupBin(config.bin);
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
    platform: process.platform,
    supported,
    bin: await resolveBinaryPath(),
    engine: engine.snapshot(),
    config: describeConfig(config),
    installHints: installHints(),
    log: logger.recent(20),
    checkedAt: Date.now(),
  });

  const doctor = async (): Promise<DoctorReport> => {
    const bin = await resolveBinaryPath();
    if (bin === null) {
      return {
        ok: 0,
        warned: 0,
        failed: 1,
        lines: [
          {
            level: 'fail',
            text: 'mirroir-mcp was not found. Install it, then check again.',
          },
          { level: 'fix', text: installHints().join('   or   ') },
        ],
        raw: '',
      };
    }
    return runDoctor(bin.path);
  };

  const copyInstall = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const child = execFile('/usr/bin/pbcopy', [], (error) => {
        if (error !== null) reject(error);
        else resolve();
      });
      child.stdin?.end(installHints().join('\n'));
    });

  ctx.inject(['webServer'], (sub) => {
    const server = sub.get('webServer');
    if (!isWebServer(server)) {
      logger.warn('no webServer service: the plugin panel is not available.');
      return;
    }
    const route = createPanelRoute({
      getOrigin: () => server.getOrigin(),
      state: buildState,
      actions: {
        doctor,
        restart: () => engine.restart(),
        probe: (): Promise<ProbeResult> => engine.health(),
        copyInstall,
      },
      logger,
    });
    sub.effect(() => server.register(route), `${PLUGIN_NAME}: panel route`);
    logger.info('panel route registered');
  });
}
