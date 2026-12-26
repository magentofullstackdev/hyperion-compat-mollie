// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

/**
 * The script of the waiting page, with a clock and a network of its own: one
 * test only, of the page itself, waits a real second.
 *
 * Run: node --test Test/Js/processing-wait.test.mjs
 */
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../../view/frontend/web/js/processing-wait.js');
const STATUS_URL = 'https://shop.test/rest/default/V1/mollie/get-order/by-hash/abc';
const REDIRECT_URL = 'https://shop.test/mollie/checkout/processingwaitredirect/token/abc/';

const scratch = mkdtempSync(join(tmpdir(), 'processing-wait-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

let copies = 0;

/** A fresh evaluation of the script. The .mjs name makes it a module on every Node version. */
async function load() {
    const copy = join(scratch, `processing-wait-${copies += 1}.mjs`);
    copyFileSync(SCRIPT, copy);
    return import(pathToFileURL(copy).href);
}

const { FIRST_DELAY_MS, GIVE_UP_AFTER_MS, LONGEST_DELAY_MS, REQUEST_LIMIT_MS, readStatus, waitForPayment } = await load();

const answer = (body, ok = true) => ({ ok, json: async () => body });
const state = (status) => answer([{ status }]);

/** Runs the wait: `reply(n)` answers the nth request, each sleep moves the clock. */
async function run(reply, urls = {}, more = {}) {
    const calls = { requests: [], visited: [], delays: [] };
    let clock = 5000;
    const reason = await waitForPayment({ statusUrl: STATUS_URL, redirectUrl: REDIRECT_URL, ...urls }, {
        ...more,
        request: async (...args) => {
            calls.requests.push(args);
            return reply(calls.requests.length);
        },
        navigate: (url) => calls.visited.push(url),
        sleep: async (ms) => {
            calls.delays.push(ms);
            clock += ms;
        },
        now: () => clock,
    });
    const settled = calls.requests.length;
    await new Promise((done) => { setImmediate(done); });
    assert.equal(calls.requests.length, settled, 'a request was sent after the wait ended');
    return { reason, ...calls };
}

for (const status of ['processing', 'canceled', 'complete']) {
    test(`the final state "${status}" opens the redirect route once, without waiting`, async () => {
        const { reason, visited, requests, delays } = await run(() => state(status));
        assert.equal(reason, 'final');
        assert.deepEqual(visited, [REDIRECT_URL]);
        assert.equal(requests.length, 1);
        assert.deepEqual(delays, []);
    });
}

test('a pending payment is asked again until it is final', async () => {
    const { reason, visited, requests, delays } = await run((n) => state(n < 4 ? 'pending' : 'processing'));
    assert.equal(reason, 'final');
    assert.deepEqual(visited, [REDIRECT_URL]);
    assert.equal(requests.length, 4);
    assert.equal(delays.length, 3);
});

test('a payment that stays pending opens the redirect route once at the deadline', async () => {
    const { reason, visited, requests, delays } = await run(() => state('pending'));
    assert.equal(reason, 'timeout');
    assert.deepEqual(visited, [REDIRECT_URL]);
    assert.equal(requests.length, delays.length);
    assert.equal(delays.reduce((sum, ms) => sum + ms, 0), GIVE_UP_AFTER_MS);
});

test('the delay grows from the first to the longest one and never exceeds it', async () => {
    const { delays } = await run(() => state('pending'));
    // The last delay is cut at the deadline.
    const full = delays.slice(0, -1);
    assert.equal(full[0], FIRST_DELAY_MS);
    assert.equal(full.at(-1), LONGEST_DELAY_MS);
    assert.ok(full.every((ms, i) => i === 0 || ms > full[i - 1] || ms === LONGEST_DELAY_MS), full.join(', '));
    assert.ok(delays.every((ms) => ms > 0 && ms <= LONGEST_DELAY_MS), delays.join(', '));
});

const UNREADABLE = {
    'a request that fails': () => { throw new TypeError('Failed to fetch'); },
    'a response that is not OK': () => answer([{ status: 'processing' }], false),
    'an answer that is not JSON': () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }),
    'an answer that is not a list': () => answer({ status: 'processing' }),
    'an empty list': () => answer([]),
    'a list of null': () => answer([null]),
    'a state that is not text': () => answer([{ status: 1 }]),
    'the answer null': () => answer(null),
};
for (const [title, reply] of Object.entries(UNREADABLE)) {
    test(`${title} is not known yet: the next attempt decides`, async () => {
        const { reason, visited, requests, delays } = await run((n) => (n === 1 ? reply() : state('complete')));
        assert.equal(reason, 'final');
        assert.deepEqual(visited, [REDIRECT_URL]);
        assert.equal(requests.length, 2);
        assert.deepEqual(delays, [FIRST_DELAY_MS]);
    });
}

test('a state that can never be read ends at the deadline', async () => {
    const { reason, visited } = await run(() => { throw new TypeError('Failed to fetch'); });
    assert.equal(reason, 'timeout');
    assert.deepEqual(visited, [REDIRECT_URL]);
});

test('a request that never answers is cut at its own time limit, and the wait still ends at the deadline', async () => {
    const calls = { signals: [], visited: [], limits: [] };
    let clock = 0;
    const reason = await waitForPayment({ statusUrl: STATUS_URL, redirectUrl: REDIRECT_URL }, {
        // A connection that hangs: it only ever ends through the signal it was given.
        request: (url, options) => new Promise((resolve, reject) => {
            calls.signals.push(options.signal);
            options.signal?.addEventListener('abort', () => reject(options.signal.reason));
        }),
        navigate: (url) => calls.visited.push(url),
        sleep: async (ms) => { clock += ms; },
        now: () => clock,
        limit: (ms) => {
            calls.limits.push(ms);
            const controller = new AbortController();
            // The limit passes: the clock moves on and the request is cut.
            queueMicrotask(() => { clock += ms; controller.abort(new Error('time limit')); });
            return controller.signal;
        },
    });
    assert.equal(reason, 'timeout');
    assert.deepEqual(calls.visited, [REDIRECT_URL]);
    assert.ok(calls.signals.length >= 2, 'the state was asked again after a request was cut');
    assert.ok(calls.signals.every((signal) => signal instanceof AbortSignal), 'every request carries a signal');
    assert.ok(calls.limits.every((ms) => ms > 0 && ms <= REQUEST_LIMIT_MS), `limits ${calls.limits.join(', ')}`);
    assert.ok(clock <= GIVE_UP_AFTER_MS + LONGEST_DELAY_MS, `the wait ended at ${clock} ms`);
});

test('a request gets a time limit of its own by default, never longer than the time left', async () => {
    const { requests } = await run(() => state('processing'));
    assert.ok(requests[0][1].signal instanceof AbortSignal);
    assert.equal(requests[0][1].signal.aborted, false);
    assert.ok(REQUEST_LIMIT_MS < GIVE_UP_AFTER_MS);
});

test('a shopper who already left the page is not sent anywhere a second time', async () => {
    const visited = [];
    let requests = 0;
    let gone = false;
    const reason = await waitForPayment({ statusUrl: STATUS_URL, redirectUrl: REDIRECT_URL }, {
        // The shopper follows the link while this request is on its way; its answer is final.
        request: async () => {
            requests += 1;
            gone = true;
            return state('processing');
        },
        navigate: (url) => visited.push(url),
        sleep: async () => {},
        now: () => 0,
        left: () => gone,
    });
    assert.equal(reason, 'left');
    assert.deepEqual(visited, []);
    assert.equal(requests, 1);
});

test('a shopper who left stops the questions, also at the deadline', async () => {
    const visited = [];
    let requests = 0;
    let clock = 0;
    const reason = await waitForPayment({ statusUrl: STATUS_URL, redirectUrl: REDIRECT_URL }, {
        request: async () => {
            requests += 1;
            return state('pending');
        },
        navigate: (url) => visited.push(url),
        sleep: async (ms) => { clock += ms; },
        now: () => clock,
        left: () => requests >= 2,
    });
    assert.equal(reason, 'left');
    assert.deepEqual(visited, []);
    assert.equal(requests, 2);
});

test('a state that could not be read is reported, a pending one is not', async () => {
    const unknown = [];
    await run((n) => (n === 1 ? state('pending') : n === 2 ? answer({}, false) : state('processing')), {}, {
        onUnknown: () => unknown.push('unknown'),
    });
    assert.deepEqual(unknown, ['unknown']);
});

test('without a status URL the redirect route is opened at once', async () => {
    const { reason, visited, requests, delays } = await run(() => state('pending'), { statusUrl: '' });
    assert.equal(reason, 'no-status-url');
    assert.deepEqual(visited, [REDIRECT_URL]);
    assert.deepEqual(requests, []);
    assert.deepEqual(delays, []);
});

test('the state is read with a POST of the same origin that asks for JSON', async () => {
    const requests = [];
    const status = await readStatus(STATUS_URL, async (...args) => {
        requests.push(args);
        return state('pending');
    });
    assert.equal(status, 'pending');
    assert.equal(requests.length, 1);
    const [url, options] = requests[0];
    assert.equal(url, STATUS_URL);
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.headers.Accept, 'application/json');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.doesNotThrow(() => JSON.parse(options.body));
});

/** The globals of a page whose waiting block has `attributes`, or no such block for null. */
function page(attributes, reply = () => state('processing')) {
    const visited = [];
    const requests = [];
    const set = [];
    const listeners = { window: {}, link: {} };
    let reloads = 0;
    const link = { addEventListener: (type, listener) => { listeners.link[type] = listener; } };
    const root = attributes && {
        getAttribute: (name) => attributes[name] ?? null,
        setAttribute: (name) => set.push(name),
        querySelector: (selector) => (selector === '[data-hyperion-mollie-wait-continue] a' ? link : null),
    };
    globalThis.document = { querySelector: (selector) => (selector === '[data-hyperion-mollie-wait]' ? root : null) };
    globalThis.window = {
        location: { assign: (url) => visited.push(url), reload: () => { reloads += 1; } },
        addEventListener: (type, listener) => { listeners.window[type] = listener; },
    };
    globalThis.fetch = async (url) => {
        requests.push(url);
        return reply(requests.length);
    };
    return { visited, requests, set, listeners, reloads: () => reloads };
}

const originalFetch = globalThis.fetch;
afterEach(() => {
    delete globalThis.document;
    delete globalThis.window;
    globalThis.fetch = originalFetch;
});

const settle = () => new Promise((done) => { setTimeout(done, 0); });

test('on the page the script starts by itself with the URLs of the block', async () => {
    const { visited, requests } = page({ 'data-status-url': STATUS_URL, 'data-redirect-url': REDIRECT_URL });
    await load();
    await settle();
    assert.deepEqual(requests, [STATUS_URL]);
    assert.deepEqual(visited, [REDIRECT_URL]);
});

test('on a page without the block, or without a redirect URL, nothing starts', async () => {
    for (const attributes of [null, { 'data-status-url': STATUS_URL, 'data-redirect-url': '' }]) {
        const { visited, requests } = page(attributes);
        await load();
        await settle();
        assert.deepEqual(requests, []);
        assert.deepEqual(visited, []);
    }
});

test('on the page, a click on the link ends the wait: the script does not open the route a second time', async () => {
    let release;
    const { visited, requests, listeners } = page(
        { 'data-status-url': STATUS_URL, 'data-redirect-url': REDIRECT_URL },
        () => new Promise((resolve) => { release = () => resolve(state('processing')); }),
    );
    await load();
    await settle();
    assert.equal(requests.length, 1);
    listeners.link.click();
    release();
    await settle();
    assert.deepEqual(visited, []);
});

test('on the page, leaving it by any other way ends the wait too', async () => {
    let release;
    const { visited, listeners } = page(
        { 'data-status-url': STATUS_URL, 'data-redirect-url': REDIRECT_URL },
        () => new Promise((resolve) => { release = () => resolve(state('processing')); }),
    );
    await load();
    await settle();
    listeners.window.pagehide();
    release();
    await settle();
    assert.deepEqual(visited, []);
});

test('on the page, a state that cannot be read shows the way out at once', async () => {
    const { set, visited } = page({ 'data-status-url': STATUS_URL, 'data-redirect-url': REDIRECT_URL }, (n) => (n === 1 ? answer({}, false) : state('processing')));
    await load();
    await settle();
    assert.deepEqual(set, ['data-hyperion-mollie-wait-late']);
    assert.deepEqual(visited, []);
    // The page has no clock but the real one: the next question, a second later, ends the wait.
    await new Promise((done) => { setTimeout(done, FIRST_DELAY_MS + 250); });
    assert.deepEqual(visited, [REDIRECT_URL]);
});

test('a page restored from the back/forward cache is loaded again, a fresh one is not', async () => {
    const { listeners, reloads } = page({ 'data-status-url': STATUS_URL, 'data-redirect-url': REDIRECT_URL });
    await load();
    await settle();
    listeners.window.pageshow({ persisted: false });
    assert.equal(reloads(), 0);
    listeners.window.pageshow({ persisted: true });
    assert.equal(reloads(), 1);
});
