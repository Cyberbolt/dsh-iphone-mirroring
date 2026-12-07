/**
 * Local mirror of the DeepSeek Harness host contracts this plugin touches.
 *
 * The plugin ships **no runtime dependency** on DSH packages, so a linked
 * checkout (the usual `plugin_manager install_bundle <directory>` flow) works
 * without installing `node_modules`. These declarations are the price of that:
 * they are verified against the installed host and must be updated when the
 * shapes below change.
 *
 * Verified against DSH 0.2.2-rc.5:
 *   - `ctx.tools.register(definition)` — @deepseek-ai/dsh-tools src/contracts.ts
 *   - `tools/pre-execute` waterfall — @deepseek-ai/dsh-tools src/events.ts
 *   - `ctx.attachments.saveImages` — @deepseek-ai/dsh-attachment
 *   - `ctx.skills.register(registration)` — @deepseek-ai/dsh-skill src/index.ts
 *   - `ctx.webServer.register({ kind: 'exact', path, handler })` — @deepseek-ai/dsh-host-webserver
 *   - `ctx.connection.requestRejection({ headers })` — @deepseek-ai/dsh-client-connection src/rpc.ts
 *   - `ctx.fiber.entry` — @deepseek-ai/cordis-plugin-loader src/index.ts
 *   - `ctx.get('configEditor').edit(entry, change)` — @deepseek-ai/dsh-config-editor src/index.ts
 *   - `ctx.effect` / `ctx.inject` / `ctx.get` / `ctx.on` — @deepseek-ai/cordis
 */

/** Lossless JSON value, as the tool registry materializes canonical tool values. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/** The enforced JSON Schema subset shared by tool parameters and tool outputs. */
export interface JsonSchemaNode {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  oneOf?: JsonSchemaNode[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchemaNode;
  enum?: (string | number | boolean | null)[];
  const?: string | number | boolean | null;
  description?: string;
  title?: string;
}

/** Text content block handed to the model. */
export interface TextBlock {
  readonly type: 'text';
  readonly text: string;
}

/** Image content block; `attachment` is a durable attachment reference. */
export interface ImageBlock {
  readonly type: 'image';
  readonly attachment: ImageAttachmentRef;
}

export type ContentBlock = TextBlock | ImageBlock;

/** Execution context handed to a tool body (`ToolRunContext` in the host). */
export interface ToolRunContext {
  /** Caller-owned cancellation signal; a tool must observe or forward it. */
  readonly signal: AbortSignal;
  /** Agent on whose behalf the call runs. */
  readonly agent?: unknown;
  readonly callId?: string;
  readonly name?: string;
}

/** Canonical output declaration: a schema plus a pure renderer to content. */
export interface ToolOutputDefinition {
  readonly schema: JsonSchemaNode;
  render(args: unknown, value: JsonValue): ContentBlock[];
}

/** One registered tool. `parameters` is an object-rooted JSON Schema. */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchemaNode;
  readonly output: ToolOutputDefinition;
  /** Declarative only: enforced by a timeout policy row, never sent to the model. */
  readonly timeoutMs?: number;
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>;
}

/** The view `tools/pre-execute` receives of one pending call. */
export interface ToolExecutionView {
  readonly name: string;
  readonly arguments?: unknown;
  readonly callId?: string;
  readonly agent?: unknown;
  readonly signal?: AbortSignal;
}

/** Pre-dispatch decision vocabulary returned by `tools/pre-execute`. */
export type PreToolDecision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly reason: string }
  | { readonly kind: 'cancel' }
  | {
      readonly kind: 'ask';
      readonly reason?: string;
      readonly displayReason?: { readonly en: string; readonly [locale: string]: string };
    };

/** One image handed to the attachment service for admission. */
export interface SaveImageAttachment {
  data: Uint8Array;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  name?: string;
}

/**
 * Durable reference to one admitted image (`ImageAttachmentRef` in
 * `@deepseek-ai/dsh-attachment`). It is an object, not an id string: the host
 * validates a tool's canonical value against the declared output schema and
 * then puts the same object into the `image` content block.
 */
export interface ImageAttachmentRef {
  /** Opaque storage identifier; never a filesystem path or bearer URL. */
  readonly attachmentId: string;
  /** Media type verified from the stored bytes. */
  readonly mediaType: SaveImageAttachment['mediaType'];
  /** Exact encoded byte length. */
  readonly bytes: number;
  /** Intrinsic encoded width in pixels. */
  readonly width: number;
  /** Intrinsic encoded height in pixels. */
  readonly height: number;
  /** Optional display name, stripped of local path information. */
  readonly name?: string;
  /** Input dimensions before normalization scaling, when it downscaled. */
  readonly originalDimensions?: { readonly width: number; readonly height: number };
}

export interface AttachmentsService {
  saveImages(inputs: readonly SaveImageAttachment[]): Promise<readonly ImageAttachmentRef[]>;
}

/**
 * Runtime skill contributed by a plugin (`ctx.skills.register`).
 *
 * The host's type is `Omit<SkillDefinition, 'invocation' | 'provider'> & {...}`,
 * so `source` is **required**: it belongs to `SkillSummary`, and the registry
 * only defaults `invocation` and `provider`. The registry validates `source`
 * when the skill is loaded, not when it is registered, so a missing value
 * registers silently and fails every later load with
 * `loaded skill "<name>" source must be a string`.
 */
export interface SkillRegistration {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly whenToUse?: string;
  /** Origin bucket shown in the catalog; a plugin-contributed skill is `runtime`. */
  readonly source: string;
  readonly invocation?: { readonly modelInvocable: boolean; readonly userInvocable: boolean };
}

export interface SkillsService {
  register(skill: SkillRegistration): () => void;
}

/** Minimal Node request/response shape of a `webServer` route handler. */
export interface WebRouteRequest {
  readonly method?: string;
  readonly url?: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly socket?: { readonly remoteAddress?: string | undefined };
  on(event: string, listener: (...args: never[]) => void): unknown;
}

export interface WebRouteResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(body?: string | Uint8Array): unknown;
}

export interface WebRoute {
  readonly kind: 'exact';
  readonly path: string;
  handler(req: WebRouteRequest, res: WebRouteResponse): void | Promise<void>;
}

export interface WebServerService {
  register(route: WebRoute): () => void;
  getOrigin(): string;
}

/**
 * The Host's request-admission fence (`ctx.connection`), the slice this plugin
 * uses.
 *
 * `requestRejection` is the one entry point every Host route is meant to ask
 * before acting: it applies Connection's Host/Origin fence and then requires an
 * authenticated browser session (the login-token cookie) or an API credential,
 * returning the status to refuse with — `undefined` means the request may
 * proceed. It is the same check `dsh-host-open-in-app` and the Inspector put in
 * front of their routes, so a plugin route without it is the exception.
 */
export interface ConnectionService {
  requestRejection(request: {
    readonly headers: Record<string, string | string[] | undefined>;
  }): 401 | 403 | undefined;
}

/**
 * The profile configuration writer (`ctx.get('configEditor')`).
 *
 * `change` derives the row's complete raw config from the current entry and the
 * layer beneath the profile override; the editor validates it, serializes the
 * write with other profile changes and reconciles the Loader entry. `entries()`
 * lists the rows the profile patch can address, and is what tells this plugin
 * whether its own row can be saved from the panel.
 */
export interface ConfigEditorService {
  edit(
    entry: unknown,
    change: (
      current: Record<string, unknown>,
      inherited: Record<string, unknown>,
    ) => Record<string, unknown>,
  ): Promise<void>;
  entries(): readonly unknown[];
}

/**
 * The Cordis context a Host plugin row receives. Only the members this plugin
 * uses are declared; everything else stays untyped on purpose.
 */
export interface DshContext {
  readonly tools: { register(definition: ToolDefinition, options?: object): () => void };
  /** This row's Loader entry, and through it the profile's configuration writer. */
  readonly fiber: { readonly entry?: unknown };
  get(name: string): unknown;
  effect(callback: () => (() => void) | void, label?: string): () => void;
  inject(names: string[], callback: (sub: DshContext) => void): void;
  on(
    event: 'tools/pre-execute',
    listener: (
      exec: ToolExecutionView,
      next: () => Promise<PreToolDecision>,
    ) => Promise<PreToolDecision>,
  ): () => void;
}
