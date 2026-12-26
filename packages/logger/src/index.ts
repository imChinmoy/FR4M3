export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogSink {
  write(line: string): void;
}

export interface LoggerOptions {
  service: string;
  environment: string;
  level?: LogLevel;
  sink?: LogSink;
  bindings?: Record<string, unknown>;
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const REDACTED_KEY = /password|secret|token|authorization|cookie|presigned/i;
const SIGNED_URL_QUERY = /(https?:\/\/[^?\s]+)\?[^\s]*(?:X-Amz-Signature|Signature|token)=[^\s]*/gi;

function sanitize(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(SIGNED_URL_QUERY, "$1?[REDACTED]");
  }
  if (Array.isArray(value)) {
    return value.map(sanitize);
  }
  if (value !== null && typeof value === "object") {
    if (value instanceof Error) {
      return { name: value.name, message: sanitize(value.message) };
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = REDACTED_KEY.test(key) ? "[REDACTED]" : sanitize(entry);
    }
    return out;
  }
  return value;
}

const stdoutSink: LogSink = {
  write(line: string) {
    process.stdout.write(line);
  },
};

export function createLogger(options: LoggerOptions): Logger {
  const minLevel = options.level ?? "info";
  const sink = options.sink ?? stdoutSink;
  const baseBindings = options.bindings ?? {};

  function emit(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < LEVEL_RANK[minLevel]) return;

    const record: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      service: options.service,
      environment: options.environment,
      ...(sanitize(baseBindings) as Record<string, unknown>),
      ...(fields !== undefined ? (sanitize(fields) as Record<string, unknown>) : {}),
      message,
    };

    sink.write(`${JSON.stringify(record)}\n`);
  }

  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (bindings) =>
      createLogger({
        service: options.service,
        environment: options.environment,
        level: minLevel,
        sink,
        bindings: { ...baseBindings, ...bindings },
      }),
  };
}
