/**
 * Dispatches transformed event payloads to either local simulated microservices (`local://<name>`)
 * or external HTTP(S) microservice endpoints, propagating correlation IDs and gateway metadata.
 */
export function createDispatcher({ demoServices, timeoutMs = 5000 }) {
  return async function dispatchEvent(eventRecord, attemptNumber) {
    const outboundHeaders = {
      'content-type': 'application/json',
      'x-correlation-id': eventRecord.correlationId,
      'x-gateway-event-id': eventRecord.eventId,
      'x-gateway-route-id': eventRecord.routeId,
      'x-gateway-attempt': String(attemptNumber),
      ...(eventRecord.idempotencyKey ? { 'x-idempotency-key': eventRecord.idempotencyKey } : {}),
      ...(eventRecord.routeHeaders ?? {}),
    };

    if (eventRecord.targetUrl.startsWith('local://')) {
      const serviceName = eventRecord.targetUrl.slice('local://'.length).split('/')[0];
      return demoServices.receive(serviceName, {
        payload: eventRecord.transformedPayload,
        headers: outboundHeaders,
        correlationId: eventRecord.correlationId,
        eventId: eventRecord.eventId,
        attemptNumber,
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(eventRecord.targetUrl, {
        method: eventRecord.httpMethod ?? 'POST',
        headers: outboundHeaders,
        body: JSON.stringify(eventRecord.transformedPayload),
        signal: controller.signal,
      });

      const text = await response.text();
      let parsedBody = text;
      try {
        parsedBody = text ? JSON.parse(text) : null;
      } catch {
        // leave as plain text
      }

      if (!response.ok) {
        const err = new Error(`Target microservice responded with HTTP ${response.status}`);
        err.statusCode = response.status;
        err.responseBody = parsedBody;
        throw err;
      }

      return {
        status: response.status,
        body: parsedBody,
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
