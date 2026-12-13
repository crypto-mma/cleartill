import { parsePiToStroops } from './stroops.mjs';

export function normalizeMemo(memoTypeRaw, memoRaw) {
  const memoType = typeof memoTypeRaw === 'string' && memoTypeRaw.trim() ? memoTypeRaw.trim().toLowerCase() : 'none';
  const memoStr = typeof memoRaw === 'string' ? memoRaw : '';
  if (memoType === 'none' || (memoType === 'text' && memoStr.trim() === '')) {
    return { memoType: 'none', memo: '' };
  }
  return { memoType, memo: memoStr };
}

export class HorizonClient {
  constructor({ baseUrl = 'https://api.mainnet.minepi.com', fetchImpl = globalThis.fetch, timeoutMs = 8000, maxCacheSize = 2000 } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.maxCacheSize = maxCacheSize;
    this.txMemoCache = new Map();
  }

  async _fetchJson(pathAndQuery) {
    const url = `${this.baseUrl}${pathAndQuery}`;
    const signal = AbortSignal.timeout(this.timeoutMs);
    const res = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal
    });
    if (!res.ok) {
      const err = new Error(`Horizon HTTP ${res.status} for ${pathAndQuery}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  _cacheSet(txHash, value) {
    if (this.txMemoCache.has(txHash)) {
      this.txMemoCache.delete(txHash);
    } else if (this.txMemoCache.size >= this.maxCacheSize) {
      const oldestKey = this.txMemoCache.keys().next().value;
      if (oldestKey !== undefined) this.txMemoCache.delete(oldestKey);
    }
    this.txMemoCache.set(txHash, value);
  }

  async fetchTransactionMemo(txHash) {
    if (this.txMemoCache.has(txHash)) {
      const cached = this.txMemoCache.get(txHash);
      this.txMemoCache.delete(txHash);
      this.txMemoCache.set(txHash, cached);
      return cached;
    }
    const tx = await this._fetchJson(`/transactions/${encodeURIComponent(txHash)}`);
    const normalized = normalizeMemo(tx.memo_type, tx.memo);
    const entry = {
      ...normalized,
      successful: tx.successful !== false,
      createdAtUtc: tx.created_at || '',
      operationCount: Number(tx.operation_count || 1)
    };
    this._cacheSet(txHash, entry);
    return entry;
  }

  _normalizePaymentRecord(record, memoEntry) {
    const amountStroops = parsePiToStroops(String(record.amount));
    const createdAtUtc = String(record.created_at || memoEntry?.createdAtUtc || new Date().toISOString());
    const createdAtMs = Date.parse(createdAtUtc);
    return {
      txHash: String(record.transaction_hash),
      opId: String(record.id),
      fromAddress: String(record.from || ''),
      toAddress: String(record.to || ''),
      amountStroops,
      memoType: memoEntry ? memoEntry.memoType : 'none',
      memo: memoEntry ? memoEntry.memo : '',
      createdAtUtc,
      createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : Date.now(),
      operationCount: memoEntry ? memoEntry.operationCount : 1
    };
  }

  async fetchAccountPayments(merchantAddress, { limit = 50, cursor = null } = {}) {
    const params = new URLSearchParams({ order: 'desc', limit: String(limit) });
    if (cursor) params.set('cursor', String(cursor));
    const data = await this._fetchJson(`/accounts/${encodeURIComponent(merchantAddress)}/payments?${params.toString()}`);
    const records = Array.isArray(data?._embedded?.records) ? data._embedded.records : [];

    const filtered = records.filter(
      (rec) =>
        rec &&
        rec.type === 'payment' &&
        rec.asset_type === 'native' &&
        rec.to === merchantAddress &&
        rec.transaction_successful !== false
    );

    const results = [];
    for (const rec of filtered) {
      try {
        const memoEntry = await this.fetchTransactionMemo(rec.transaction_hash);
        if (memoEntry.successful === false) continue;
        results.push(this._normalizePaymentRecord(rec, memoEntry));
      } catch (err) {
        if (err && err.status === 404) {
          // Horizon occasionally indexes /payments slightly ahead of /transactions/{hash}; skip unindexed record
          continue;
        }
        throw err;
      }
    }
    return results;
  }

  async fetchLatestMainnetPayments({ limit = 5 } = {}) {
    const data = await this._fetchJson(`/payments?order=desc&limit=${encodeURIComponent(String(limit))}`);
    const records = Array.isArray(data?._embedded?.records) ? data._embedded.records : [];

    const filtered = records.filter(
      (rec) =>
        rec &&
        rec.type === 'payment' &&
        rec.asset_type === 'native' &&
        rec.transaction_successful !== false
    );

    const results = [];
    for (const rec of filtered) {
      try {
        const memoEntry = await this.fetchTransactionMemo(rec.transaction_hash);
        if (memoEntry.successful === false) continue;
        results.push(this._normalizePaymentRecord(rec, memoEntry));
      } catch (err) {
        if (err && err.status === 404) {
          // Horizon occasionally indexes /payments slightly ahead of /transactions/{hash}; skip unindexed record
          continue;
        }
        throw err;
      }
    }
    return results;
  }

  async verifyTxOnHorizon(txHash) {
    const cleanHash = String(txHash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
      return {
        exists: false,
        code: 'INVALID_TX_HASH',
        message: 'TxID must be a 64-character hexadecimal transaction hash.'
      };
    }

    try {
      const tx = await this._fetchJson(`/transactions/${encodeURIComponent(cleanHash)}`);
      const payData = await this._fetchJson(`/transactions/${encodeURIComponent(cleanHash)}/payments?limit=20`);
      const payRecords = Array.isArray(payData?._embedded?.records) ? payData._embedded.records : [];
      const memoEntry = normalizeMemo(tx.memo_type, tx.memo);
      const nativePayments = payRecords
        .filter((r) => r && r.type === 'payment' && r.asset_type === 'native' && r.transaction_successful !== false)
        .map((r) => this._normalizePaymentRecord(r, { ...memoEntry, createdAtUtc: tx.created_at, operationCount: tx.operation_count }));

      return {
        exists: true,
        txHash: cleanHash,
        successful: tx.successful !== false,
        createdAtUtc: tx.created_at,
        ledger: tx.ledger,
        memoType: memoEntry.memoType,
        memo: memoEntry.memo,
        operationCount: Number(tx.operation_count || nativePayments.length || 0),
        payments: nativePayments
      };
    } catch (err) {
      if (err && err.status === 404) {
        return {
          exists: false,
          code: 'FAKE_TXID_BLOCKED',
          message: 'Transaction hash does not exist on Pi Mainnet Horizon. Screenshot or TxID rejected.'
        };
      }
      throw err;
    }
  }
}

export class PollerHealth {
  constructor(pollIntervalSeconds = 15) {
    this.baseIntervalSeconds = pollIntervalSeconds;
    this.state = 'IDLE'; // IDLE | SYNCED | HORIZON_DEGRADED
    this.lastAttemptUtc = null;
    this.lastSuccessUtc = null;
    this.lastError = null;
    this.consecutiveFailures = 0;
    this.nextPollDelaySeconds = pollIntervalSeconds;
    this.nextPollAtMs = 0;
  }

  setBaseInterval(seconds) {
    this.baseIntervalSeconds = Math.max(3, Math.min(300, Number(seconds) || 15));
    if (this.consecutiveFailures === 0) {
      this.nextPollDelaySeconds = this.baseIntervalSeconds;
    }
  }

  recordSuccess(nowMs = Date.now()) {
    const iso = new Date(nowMs).toISOString();
    this.state = 'SYNCED';
    this.lastAttemptUtc = iso;
    this.lastSuccessUtc = iso;
    this.lastError = null;
    this.consecutiveFailures = 0;
    this.nextPollDelaySeconds = this.baseIntervalSeconds;
    this.nextPollAtMs = nowMs + this.nextPollDelaySeconds * 1000;
  }

  recordFailure(error, nowMs = Date.now()) {
    const iso = new Date(nowMs).toISOString();
    this.state = 'HORIZON_DEGRADED';
    this.lastAttemptUtc = iso;
    this.consecutiveFailures += 1;
    this.lastError = error instanceof Error ? error.message : String(error);
    const exponent = Math.min(this.consecutiveFailures, 6);
    this.nextPollDelaySeconds = Math.min(300, this.baseIntervalSeconds * (2 ** exponent));
    this.nextPollAtMs = nowMs + this.nextPollDelaySeconds * 1000;
  }

  snapshot() {
    return {
      state: this.state,
      degraded: this.state === 'HORIZON_DEGRADED',
      lastAttemptUtc: this.lastAttemptUtc,
      lastSuccessUtc: this.lastSuccessUtc,
      lastError: this.lastError,
      consecutiveFailures: this.consecutiveFailures,
      baseIntervalSeconds: this.baseIntervalSeconds,
      nextPollDelaySeconds: this.nextPollDelaySeconds,
      nextPollAtUtc: this.nextPollAtMs ? new Date(this.nextPollAtMs).toISOString() : null
    };
  }
}
