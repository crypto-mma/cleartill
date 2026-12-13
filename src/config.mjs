import path from 'node:path';

function parseBoundedInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseBool(raw, fallback = false) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const v = String(raw).trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return fallback;
}

export function loadConfig(env = process.env) {
  const hostPort = parseBoundedInt(env.HOST_PORT ?? env.PORT, 18430, 1, 65535);
  const listenPort = parseBoundedInt(env.APP_PORT ?? env.PORT, 18430, 1, 65535);
  const host = (env.HOST && String(env.HOST).trim()) || '0.0.0.0';
  const dataDir = path.resolve((env.DATA_DIR && String(env.DATA_DIR).trim()) || './data');

  const horizonScheme = (env.HORIZON_SCHEME && String(env.HORIZON_SCHEME).trim()) || 'https';
  const horizonHost = (env.HORIZON_HOST && String(env.HORIZON_HOST).trim()) || 'api.mainnet.minepi.com';
  const horizonUrlRaw = (env.HORIZON_URL && String(env.HORIZON_URL).trim()) || `${horizonScheme}://${horizonHost}`;
  const horizonUrl = horizonUrlRaw.replace(/\/+$/, '');

  const merchantAddress = (env.MERCHANT_ADDRESS && String(env.MERCHANT_ADDRESS).trim()) || '';
  const storeName = (env.STORE_NAME && String(env.STORE_NAME).trim()) || 'ClearTill Counter #1';
  const pollIntervalSeconds = parseBoundedInt(env.POLL_INTERVAL_SECONDS, 15, 3, 300);
  const orderTimeoutMinutes = parseBoundedInt(env.ORDER_TIMEOUT_MINUTES, 15, 1, 120);
  const previewMode = parseBool(env.PREVIEW_MODE, false);
  const disablePoller = parseBool(env.DISABLE_POLLER, false);

  return {
    version: '1.0.0',
    host,
    listenPort,
    hostPort,
    dataDir,
    dbPath: env.DB_PATH ? String(env.DB_PATH) : path.join(dataDir, 'cleartill.db'),
    horizonUrl,
    merchantAddress,
    storeName,
    pollIntervalSeconds,
    orderTimeoutMinutes,
    previewMode,
    disablePoller
  };
}
