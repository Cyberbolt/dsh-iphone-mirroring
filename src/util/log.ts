/**
 * One ring-buffered log sink shared by the engine, the tools and the settings
 * panel. Host plugins have no logger service in every deployment, so the sink
 * writes to stderr (DSH surfaces it in its own logs) and keeps the last lines
 * for the panel, which is the only place a user looks without a terminal.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  readonly at: number;
  readonly level: LogLevel;
  readonly message: string;
}

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  /** Most recent entries, oldest first. */
  recent(limit?: number): readonly LogEntry[];
}

const MAX_ENTRIES = 100;

/** Strip newlines so one call is one line in a terminal and in the panel. */
function oneLine(message: string): string {
  return String(message)
    .replace(/\s*\n\s*/g, ' | ')
    .slice(0, 2000);
}

export function createLogger(scope: string, sink: (line: string) => void = defaultSink): Logger {
  const entries: LogEntry[] = [];
  const write = (level: LogLevel, message: string): void => {
    const text = oneLine(message);
    const entry: LogEntry = { at: Date.now(), level, message: text };
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
    if (level === 'debug' && process.env['DSH_IPHONE_MIRRORING_DEBUG'] !== '1') return;
    sink(`[${scope}] ${level}: ${text}`);
  };
  return {
    debug: (m) => write('debug', m),
    info: (m) => write('info', m),
    warn: (m) => write('warn', m),
    error: (m) => write('error', m),
    recent: (limit = 20) => entries.slice(Math.max(0, entries.length - limit)),
  };
}

function defaultSink(line: string): void {
  try {
    process.stderr.write(line + '\n');
  } catch {
    // A closed stderr must never take the plugin down.
  }
}
