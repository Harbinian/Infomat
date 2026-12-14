import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_DATASETS } from './datasets.mjs';
import { readNodeDataset, readMesWorkInProgress, readU8MaterialReadiness } from './source-node.mjs';
import { createEmbeddedSource, createSourceClient, createSourceRoute } from './source-read.mjs';
import validate from './source-read.validator.cjs';

const reject = () => {
  throw new Error('SOURCE_CONTRACT_MISMATCH');
};
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function checkedReadiness(rows) {
  if (!validate.readiness(rows)) reject();
  return rows;
}

function checkedWork(result, { offset, pageSize }) {
  if (!validate.work(result) || result.rows.length !== Math.max(0, Math.min(pageSize, result.total - offset)))
    reject();
  return result;
}

async function streamDataset({ dataset: key, batch, querySha256 }, signal, read) {
  if (!Object.hasOwn(ALL_DATASETS, key)) reject();
  const source = ALL_DATASETS[key].source;
  const queryFile = fileURLToPath(new URL('./sql/' + key + '.sql', import.meta.url));
  if (sha256(await readFile(queryFile)) !== querySha256) reject();
  const folder = await mkdtemp(join(tmpdir(), 'order-source-'));
  const outputFile = join(folder, 'snapshot.ndjson');
  let file, cleaning;
  function cleanup() {
    return (cleaning ??= removeOwnedFiles());
  }
  async function removeOwnedFiles() {
    await file?.close();
    for (const path of [outputFile, outputFile + '.audit.json']) {
      await unlink(path).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await rmdir(folder);
  }
  try {
    const { audit } = await read({
      key,
      source,
      expectedHash: querySha256,
      queryFile,
      outputFile,
      retainRows: false,
    });
    signal.throwIfAborted();
    if (
      !validate.audit(audit) ||
      audit.dataset !== key ||
      audit.source !== source ||
      audit.querySha256 !== querySha256
    )
      reject();
    file = await open(outputFile, 'r');
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          signal.throwIfAborted();
          const { bytesRead, buffer } = await file.read({ length: 65536, buffer: Buffer.alloc(65536) });
          if (cleaning) return;
          if (bytesRead) controller.enqueue(buffer.subarray(0, bytesRead));
          else {
            await cleanup();
            controller.close();
          }
        } catch (error) {
          controller.error(error);
          await cleanup();
        }
      },
      cancel: cleanup,
    });
    return new Response(stream, {
      headers: {
        'content-type': 'application/x-ndjson',
        'x-source-audit': Buffer.from(JSON.stringify(audit)).toString('base64url'),
        'x-source-batch': batch,
      },
    });
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// Register only on the connector owner. Defaults are the existing reviewed, read-only operations.
export function createOrderProviders({
  dataset = readNodeDataset,
  readiness = readU8MaterialReadiness,
  work = readMesWorkInProgress,
} = {}) {
  return {
    'orders.snapshot': (params, signal) => streamDataset(params, signal, dataset),
    'orders.work': async (params, signal) =>
      checkedWork(
        await work({ ...params, signal, requestTimeout: params.pageSize === 50 ? 15000 : 60000 }),
        params
      ),
    'orders.readiness': async (params, signal) =>
      checkedReadiness(
        await readiness({
          ...params,
          signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
        })
      ),
  };
}

async function receiveDataset(
  call,
  { key, source, outputFile, expectedHash, retainRows = true, batch = basename(dirname(outputFile)) }
) {
  if (!Object.hasOwn(ALL_DATASETS, key) || ALL_DATASETS[key].source !== source) reject();
  const response = await call(
    'orders.snapshot',
    { dataset: key, batch, querySha256: expectedHash },
    { timeout: 180000 }
  );
  let file;
  try {
    const audit = JSON.parse(Buffer.from(response.headers.get('x-source-audit') || '', 'base64url'));
    if (
      response.headers.get('x-source-batch') !== batch ||
      !validate.audit(audit) ||
      audit.dataset !== key ||
      audit.source !== source ||
      audit.querySha256 !== expectedHash
    )
      reject();
    const rows = [],
      checksum = createHash('sha256'),
      decoder = new TextDecoder('utf-8', { fatal: true });
    let pending = '',
      count = 0;
    file = await open(outputFile, 'wx', 0o600);
    for await (const chunk of response.body) {
      checksum.update(chunk);
      const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const row = JSON.parse(line);
        if (!validate.snapshotRow(row) || row._expectedCount !== String(audit.count) || ++count > audit.count)
          reject();
        if (retainRows) rows.push(row);
      }
      await file.writeFile(chunk);
    }
    if (pending + decoder.decode() || count !== audit.count || checksum.digest('hex') !== audit.sha256)
      reject();
    await file.close();
    audit.gateway = {
      batch,
      requestId: response.headers.get('x-source-request-id'),
      version: response.headers.get('x-source-version'),
    };
    await writeFile(outputFile + '.audit.json', JSON.stringify(audit, null, 2), { flag: 'wx', mode: 0o600 });
    return { rows, audit };
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    if (file) {
      await file.close();
      await unlink(outputFile);
    }
    throw error;
  }
}

export function orderSourceRoute(env, adapters) {
  if (env.ORDER_SOURCE_PROVIDER !== '1') return null;
  if (env.ORDER_DB_DRIVER !== 'node') throw new Error('SOURCE_DRIVER_INVALID');
  return createSourceRoute({
    readers: createOrderProviders(adapters),
    grants: [
      [env.ORDER_SOURCE_BATCH_TOKEN, ['orders.snapshot']],
      [env.ORDER_SOURCE_QUERY_TOKEN, ['orders.work', 'orders.readiness']],
    ],
  });
}

export function createOrderGateway(env, fetchImpl, adapters) {
  const embedded = env.ORDER_DB_DRIVER === 'embedded';
  if (
    env.ORDER_SOURCE_PROVIDER === '1' ||
    (embedded && (env.ORDER_SOURCE_ORIGIN || fetchImpl)) ||
    (!embedded &&
      env.ORDER_SOURCE_BATCH_TOKEN &&
      env.ORDER_SOURCE_BATCH_TOKEN === env.ORDER_SOURCE_QUERY_TOKEN)
  )
    throw new Error('SOURCE_ACCESS_REQUIRED');
  const call = embedded
    ? createEmbeddedSource(createOrderProviders(adapters))
    : createSourceClient({
        origin: env.ORDER_SOURCE_ORIGIN,
        fetchImpl,
        tokenFor: (op) =>
          op === 'orders.snapshot' ? env.ORDER_SOURCE_BATCH_TOKEN : env.ORDER_SOURCE_QUERY_TOKEN,
      });
  return {
    snapshot: (params) => receiveDataset(call, params),
    readiness: async ({ signal, ...params }) =>
      checkedReadiness(await (await call('orders.readiness', params, { signal, timeout: 45000 })).json()),
    work: async ({ signal, offset, pageSize }) => {
      const params = { offset, pageSize };
      return checkedWork(
        await (
          await call('orders.work', params, { signal, timeout: pageSize === 50 ? 25000 : 70000 })
        ).json(),
        params
      );
    },
  };
}
