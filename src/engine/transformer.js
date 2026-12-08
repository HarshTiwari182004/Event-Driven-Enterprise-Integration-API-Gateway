import crypto from 'node:crypto';

/**
 * Resolves a dot/bracket path (e.g. "customer.address.city" or "items[0].sku") from an object.
 */
export function getByPath(obj, path, defaultValue = undefined) {
  if (obj === null || obj === undefined || !path) return defaultValue;
  const normalized = String(path).replace(/\[(\d+)\]/g, '.$1');
  const parts = normalized.split('.').filter(Boolean);
  let current = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return defaultValue;
    }
    current = current[part];
  }
  return current === undefined ? defaultValue : current;
}

/**
 * Sets a nested property by dot path (e.g. "meta.sourceSystem").
 */
export function setByPath(target, path, value) {
  const parts = String(path).split('.').filter(Boolean);
  if (parts.length === 0) return target;
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (!cursor[key] || typeof cursor[key] !== 'object' || Array.isArray(cursor[key])) {
      cursor[key] = {};
    }
    cursor = cursor[key];
  }
  cursor[parts[parts.length - 1]] = value;
  return target;
}

const TRANSFORMS = {
  lower: (v) => (v === null || v === undefined ? v : String(v).toLowerCase()),
  upper: (v) => (v === null || v === undefined ? v : String(v).toUpperCase()),
  trim: (v) => (v === null || v === undefined ? v : String(v).trim()),
  string: (v) => (v === null || v === undefined ? v : String(v)),
  number: (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  },
  boolean: (v) => Boolean(v),
  isoDate: (v) => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  },
  centsToDollars: (v) => (typeof v === 'number' ? Number((v / 100).toFixed(2)) : Number((Number(v) / 100).toFixed(2))),
  sha256: (v) => (v === null || v === undefined ? null : crypto.createHash('sha256').update(String(v)).digest('hex')),
  jsonStringify: (v) => JSON.stringify(v),
};

function applySingleTransform(value, transformName) {
  if (!transformName) return value;
  const fn = TRANSFORMS[transformName];
  if (!fn) {
    throw new Error(`Unknown transform operator: '${transformName}'`);
  }
  return fn(value);
}

function resolveExpression(expr, scope, context) {
  if (expr === null || expr === undefined) return expr;

  // String expressions: "$path.to.field" or "$ctx.correlationId" or "{{template}}"
  if (typeof expr === 'string') {
    if (expr.startsWith('$ctx.')) {
      return getByPath(context, expr.slice('$ctx.'.length));
    }
    if (expr.startsWith('$') && !expr.includes(' ')) {
      return getByPath(scope, expr.slice(1));
    }
    if (expr.includes('{{') && expr.includes('}}')) {
      return expr.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, token) => {
        const val = token.startsWith('ctx.')
          ? getByPath(context, token.slice(4))
          : getByPath(scope, token);
        return val === undefined || val === null ? '' : String(val);
      });
    }
    return expr;
  }

  if (Array.isArray(expr)) {
    return expr.map((item) => resolveExpression(item, scope, context));
  }

  if (typeof expr === 'object') {
    // Directive operators
    if ('$from' in expr) {
      const raw = getByPath(scope, expr.$from, expr.$default);
      const val = raw === undefined ? expr.$default : raw;
      return applySingleTransform(val, expr.$transform);
    }
    if ('$const' in expr) {
      return expr.$const;
    }
    if ('$now' in expr) {
      return new Date().toISOString();
    }
    if ('$concat' in expr && Array.isArray(expr.$concat)) {
      const joined = expr.$concat
        .map((part) => resolveExpression(part, scope, context))
        .filter((v) => v !== undefined && v !== null)
        .join('');
      return applySingleTransform(joined, expr.$transform);
    }
    if ('$coalesce' in expr && Array.isArray(expr.$coalesce)) {
      for (const candidate of expr.$coalesce) {
        const val = resolveExpression(candidate, scope, context);
        if (val !== undefined && val !== null && val !== '') {
          return applySingleTransform(val, expr.$transform);
        }
      }
      return null;
    }
    if ('$map' in expr && expr.$map) {
      const { from, as = 'item', template } = expr.$map;
      const list = getByPath(scope, from, []);
      if (!Array.isArray(list)) return [];
      return list.map((item, index) => {
        const childScope = { ...scope, [as]: item, $index: index };
        return resolveExpression(template, childScope, context);
      });
    }
    if ('$pick' in expr && Array.isArray(expr.$pick)) {
      const out = {};
      for (const field of expr.$pick) {
        const val = getByPath(scope, field);
        if (val !== undefined) setByPath(out, field, val);
      }
      return out;
    }
    if ('$if' in expr) {
      const condVal = resolveExpression(expr.$if, scope, context);
      const branch = condVal ? expr.$then : expr.$else;
      return resolveExpression(branch, scope, context);
    }

    // Nested plain object template
    const out = {};
    for (const [key, val] of Object.entries(expr)) {
      out[key] = resolveExpression(val, scope, context);
    }
    return out;
  }

  return expr;
}

/**
 * Dynamic JSON-to-JSON Payload Transformer.
 * Supports:
 * 1) Declarative `template` object with `$path`, `{{path}}`, `$from`, `$map`, `$concat`, `$coalesce`, `$now`, `$if`, `$const`.
 * 2) Array of `rules`: [{ target, source, default, transform }]
 * 3) Pass-through when mapping is empty.
 */
export function transformPayload(mappingConfig, payload, context = {}) {
  if (!mappingConfig || Object.keys(mappingConfig).length === 0) {
    return structuredClone(payload);
  }

  // Format A: { rules: [{ target, source, default, transform }] }
  if (Array.isArray(mappingConfig.rules)) {
    const result = {};
    for (const rule of mappingConfig.rules) {
      let value;
      if (rule.const !== undefined) {
        value = rule.const;
      } else if (rule.source) {
        value = getByPath(payload, rule.source, rule.default);
      } else {
        value = rule.default;
      }
      if (rule.transform) {
        value = applySingleTransform(value, rule.transform);
      }
      setByPath(result, rule.target, value);
    }
    if (mappingConfig.includeMeta) {
      result._gatewayMeta = {
        correlationId: context.correlationId ?? null,
        routeId: context.routeId ?? null,
        transformedAt: new Date().toISOString(),
      };
    }
    return result;
  }

  // Format B: { template: { ... } } or direct template object
  const template = mappingConfig.template ?? mappingConfig;
  return resolveExpression(template, payload, context);
}
