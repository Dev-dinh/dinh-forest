/**
 * Per-provider concurrency + inter-request spacing limiter.
 *
 * Ensures Semantic Scholar (1 req/sec public limit without API key), OpenAlex,
 * Scopus, and Crossref requests do not burst into 429 rate-limit walls when
 * hydrating multiple tabs, multi-seed graphs, or external node batches.
 */
export class RateLimiter {
    constructor({
        minIntervalMs = 200,
        maxConcurrent = 2,
        now = Date.now,
    } = {}) {
        this.minIntervalMs = Math.max(0, Number(minIntervalMs) || 0);
        this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 1);
        this.now = now;
        this.active = 0;
        this.lastStartTime = 0;
        this.queue = [];
        this.timer = null;
    }

    schedule(fn, { signal, minIntervalMs } = {}) {
        if (typeof fn !== 'function') {
            return Promise.reject(new TypeError('RateLimiter.schedule requires a function'));
        }
        if (signal?.aborted) {
            return Promise.reject(abortError());
        }
        const effectiveInterval = minIntervalMs === undefined
            ? this.minIntervalMs
            : Math.max(0, Number(minIntervalMs) || 0);

        return new Promise((resolve, reject) => {
            const entry = {
                fn,
                signal,
                minIntervalMs: effectiveInterval,
                resolve,
                reject,
                settled: false,
                onAbort: null,
            };
            if (signal) {
                entry.onAbort = () => {
                    if (entry.settled) return;
                    entry.settled = true;
                    const idx = this.queue.indexOf(entry);
                    if (idx !== -1) this.queue.splice(idx, 1);
                    reject(abortError());
                };
                signal.addEventListener('abort', entry.onAbort, { once: true });
            }
            this.queue.push(entry);
            this.#drain();
        });
    }

    #drain() {
        if (this.timer) return;
        while (this.queue.length && this.active < this.maxConcurrent) {
            const next = this.queue[0];
            if (next.settled) {
                this.queue.shift();
                continue;
            }
            const elapsed = this.now() - this.lastStartTime;
            const waitMs = next.minIntervalMs > 0 && this.lastStartTime > 0
                ? Math.max(0, next.minIntervalMs - elapsed)
                : 0;
            if (waitMs > 0) {
                this.timer = setTimeout(() => {
                    this.timer = null;
                    this.#drain();
                }, waitMs);
                return;
            }
            this.queue.shift();
            if (next.onAbort && next.signal) {
                next.signal.removeEventListener('abort', next.onAbort);
            }
            this.active += 1;
            this.lastStartTime = this.now();
            Promise.resolve()
                .then(() => next.fn())
                .then(
                    value => {
                        this.active = Math.max(0, this.active - 1);
                        if (!next.settled) {
                            next.settled = true;
                            next.resolve(value);
                        }
                        this.#drain();
                    },
                    error => {
                        this.active = Math.max(0, this.active - 1);
                        if (!next.settled) {
                            next.settled = true;
                            next.reject(error);
                        }
                        this.#drain();
                    }
                );
        }
    }
}

export function createProviderRateLimiters({ now = Date.now } = {}) {
    return {
        openalex: new RateLimiter({ minIntervalMs: 120, maxConcurrent: 4, now }),
        semanticScholar: new RateLimiter({ minIntervalMs: 1050, maxConcurrent: 1, now }),
        scopus: new RateLimiter({ minIntervalMs: 180, maxConcurrent: 2, now }),
        crossref: new RateLimiter({ minIntervalMs: 100, maxConcurrent: 4, now }),
    };
}

function abortError() {
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    return error;
}
