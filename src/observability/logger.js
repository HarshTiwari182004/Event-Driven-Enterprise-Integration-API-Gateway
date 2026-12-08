import pino from 'pino';
import { EventEmitter } from 'node:events';

export class LogStore extends EventEmitter {
  constructor(maxEntries = 1000) {
    super();
    this.maxEntries = maxEntries;
    this.entries = [];
  }

  append(entry) {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this.emit('log', entry);
  }

  query({ correlationId, level, routeId, search, limit = 100 } = {}) {
    let results = this.entries;
    if (correlationId) {
      results = results.filter((e) => e.correlationId === correlationId);
    }
    if (level) {
      results = results.filter((e) => e.level === level);
    }
    if (routeId) {
      results = results.filter((e) => e.routeId === routeId);
    }
    if (search) {
      const q = search.toLowerCase();
      results = results.filter(
        (e) =>
          e.msg?.toLowerCase().includes(q) ||
          e.correlationId?.toLowerCase().includes(q) ||
          e.eventId?.toLowerCase().includes(q) ||
          e.routeId?.toLowerCase().includes(q) ||
          e.service?.toLowerCase().includes(q),
      );
    }
    return results.slice(-limit).reverse();
  }

  clear() {
    this.entries = [];
  }
}

export function createStructuredLogger({ level = 'info', silent = false, store = new LogStore() } = {}) {
  const pinoLogger = pino({
    level: silent ? 'silent' : level,
    base: { service: 'integration-gateway' },
    timestamp: pino.stdTimeFunctions.isoTime,
  });

  function emitLog(logLevel, metaOrMsg, maybeMsg) {
    let meta = {};
    let msg = '';
    if (typeof metaOrMsg === 'string') {
      msg = metaOrMsg;
    } else {
      meta = metaOrMsg ?? {};
      msg = maybeMsg ?? meta.msg ?? '';
    }

    const record = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      level: logLevel,
      service: meta.service ?? 'integration-gateway',
      correlationId: meta.correlationId ?? null,
      routeId: meta.routeId ?? null,
      eventId: meta.eventId ?? null,
      msg,
      meta,
    };

    store.append(record);

    if (!silent && typeof pinoLogger[logLevel] === 'function') {
      pinoLogger[logLevel](meta, msg);
    }

    return record;
  }

  return {
    store,
    pino: pinoLogger,
    info: (metaOrMsg, msg) => emitLog('info', metaOrMsg, msg),
    warn: (metaOrMsg, msg) => emitLog('warn', metaOrMsg, msg),
    error: (metaOrMsg, msg) => emitLog('error', metaOrMsg, msg),
    debug: (metaOrMsg, msg) => emitLog('debug', metaOrMsg, msg),
    child(bindings = {}) {
      return {
        info: (metaOrMsg, msg) =>
          emitLog('info', typeof metaOrMsg === 'string' ? bindings : { ...bindings, ...metaOrMsg }, typeof metaOrMsg === 'string' ? metaOrMsg : msg),
        warn: (metaOrMsg, msg) =>
          emitLog('warn', typeof metaOrMsg === 'string' ? bindings : { ...bindings, ...metaOrMsg }, typeof metaOrMsg === 'string' ? metaOrMsg : msg),
        error: (metaOrMsg, msg) =>
          emitLog('error', typeof metaOrMsg === 'string' ? bindings : { ...bindings, ...metaOrMsg }, typeof metaOrMsg === 'string' ? metaOrMsg : msg),
        debug: (metaOrMsg, msg) =>
          emitLog('debug', typeof metaOrMsg === 'string' ? bindings : { ...bindings, ...metaOrMsg }, typeof metaOrMsg === 'string' ? metaOrMsg : msg),
      };
    },
  };
}
