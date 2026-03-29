type CounterName =
  | 'db_reconnects'
  | 'db_connection_failures'
  | 'embedding_failures'
  | 'records_created'
  | 'queries_executed'
  | 'context_updates'
  | 'conflicts_detected'
  | 'doctor_checks';

const startedAt = Date.now();

const counters: Record<CounterName, number> = {
  db_reconnects: 0,
  db_connection_failures: 0,
  embedding_failures: 0,
  records_created: 0,
  queries_executed: 0,
  context_updates: 0,
  conflicts_detected: 0,
  doctor_checks: 0,
};

function emit(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown> = {}): void {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...fields,
  };
  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function logInfo(event: string, fields?: Record<string, unknown>): void {
  emit('info', event, fields);
}

export function logWarn(event: string, fields?: Record<string, unknown>): void {
  emit('warn', event, fields);
}

export function logError(event: string, fields?: Record<string, unknown>): void {
  emit('error', event, fields);
}

export function incrementCounter(name: CounterName, amount = 1): void {
  counters[name] += amount;
}

export function getMetricsSnapshot(): {
  started_at: string;
  uptime_seconds: number;
  counters: Record<CounterName, number>;
} {
  return {
    started_at: new Date(startedAt).toISOString(),
    uptime_seconds: Math.floor((Date.now() - startedAt) / 1000),
    counters: { ...counters },
  };
}
