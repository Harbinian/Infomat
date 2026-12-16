// Reads a bounded HTML prefix per destination. Transport and caching are independent of navigation.
import http from 'node:http';
import { transportFor } from './private-transport.mjs';
import { Readable } from 'node:stream';

export function fetchWebpage(url, { signal, headers, socketPath, authority = `127.0.0.1:${url.port}` }) {
  return new Promise((resolve, reject) => {
    // The Docker gateway is transport only; preserve the host-side entry authority for Host validation.
    const request = http.request(
      url,
      {
        ...transportFor(url.hostname, Number(url.port)),
        method: 'GET',
        signal,
        socketPath,
        headers: { ...headers, host: authority },
      },
      (incoming) => {
        try {
          const empty = [204, 205, 304].includes(incoming.statusCode);
          if (empty) incoming.resume();
          resolve(
            new Response(empty ? null : Readable.toWeb(incoming), {
              status: incoming.statusCode,
              headers: incoming.headers,
            })
          );
        } catch (error) {
          incoming.destroy();
          reject(error);
        }
      }
    );
    request.on('error', reject);
    request.on('upgrade', (_response, socket) => {
      socket.destroy();
      reject(new Error('Unexpected protocol upgrade'));
    });
    request.end();
  });
}

export async function probeService(
  item,
  {
    host = '127.0.0.1',
    portalPort = 8080,
    portalAuthority,
    codeMapSocket,
    fetcher = fetchWebpage,
    timeout = 3000,
  } = {}
) {
  const start = performance.now();
  const targetHost = item.access === 'fixed' ? item.host : item.access === 'portal' ? '127.0.0.1' : host;
  const targetPort =
    item.access === 'portal' ? (typeof portalPort === 'function' ? portalPort() : portalPort) : item.port;
  const origin = `http://${targetHost.includes(':') ? `[${targetHost}]` : targetHost}:${targetPort}`;
  let url = new URL(item.path, origin);
  const signal = AbortSignal.timeout(timeout);
  try {
    for (let redirects = 0; redirects <= 3; redirects++) {
      // The embedded page still travels over loopback. Its gateway Host comes from trusted configuration.
      const authority =
        item.access === 'fixed' ? url.host : item.access === 'portal' ? portalAuthority : undefined;
      const response = await fetcher(url, {
        signal,
        redirect: 'manual',
        socketPath: item.id === 'code-map' ? codeMapSocket : undefined,
        authority,
        headers: { Accept: 'text/html' },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) break;
        const next = new URL(location, url);
        // A webpage probe must never become a request to another service or an external site.
        if (next.origin !== url.origin) break;
        url = next;
        continue;
      }
      if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
        await response.body?.cancel();
        return { id: item.id, state: 'unexpected', httpStatus: response.status };
      }
      const reader = response.body?.getReader();
      let prefix = '';
      let bytes = 0;
      const decoder = new TextDecoder();
      try {
        while (reader && bytes < 65536) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          prefix += decoder.decode(value.subarray(0, 65536 - (bytes - value.byteLength)), { stream: true });
          if (prefix.includes(item.pageMarker)) break;
        }
      } finally {
        await reader?.cancel();
      }
      return {
        id: item.id,
        state: prefix.includes(item.pageMarker) ? 'reachable' : 'unexpected',
        httpStatus: response.status,
        durationMs: Math.round(performance.now() - start),
      };
    }
    return { id: item.id, state: 'unexpected' };
  } catch {
    return { id: item.id, state: 'unreachable' };
  }
}

export function createStatusReader({
  items,
  host,
  portalPort,
  portalAuthority,
  codeMapSocket,
  fetcher,
  ttl = 30000,
} = {}) {
  let cached;
  let pending;
  let checkedAt = 0;
  return async () => {
    if (cached && Date.now() - checkedAt < ttl) return cached;
    if (!pending) {
      pending = Promise.all(
        items.map((item) => probeService(item, { host, portalPort, portalAuthority, codeMapSocket, fetcher }))
      )
        .then((results) => {
          checkedAt = Date.now();
          cached = { checkedAt: new Date(checkedAt).toISOString(), scope: 'webpage', services: results };
          return cached;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  };
}
