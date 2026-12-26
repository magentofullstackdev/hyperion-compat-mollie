// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

/**
 * The waiting page after the return from Mollie.
 *
 * Mollie's module answers a POST to its status route with `[{ status }]`, where `pending`
 * means that Mollie has not confirmed the payment yet. Any other answer is final for this
 * page: the module's redirect route then decides where the shopper goes (the success page, or
 * the cart with the module's message and the cart given back). After a minute without a final
 * answer the same route is opened, as the module's own page does.
 *
 * The link of the page opens that route too. The stylesheet shows it after a while, and at once
 * when a state could not be read. A shopper who follows it, or leaves in any other way, ends the
 * wait: the route is never opened twice, which would print the module's message twice.
 *
 * No import and no build step: the file is served as written.
 */

export const FIRST_DELAY_MS = 1000;
export const LONGEST_DELAY_MS = 3000;
export const GIVE_UP_AFTER_MS = 60000;
/** One request may take this long: the module asks Mollie on every call, and a connection can hang. */
export const REQUEST_LIMIT_MS = 10000;

/**
 * Reads the state of the order once.
 *
 * @param {string} statusUrl
 * @param {typeof fetch} request
 * @param {AbortSignal} [signal] ends a request that takes too long
 * @returns {Promise<string>} the state, or an empty string when it could not be read
 */
export async function readStatus(statusUrl, request, signal) {
    try {
        const response = await request(statusUrl, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: '{}',
            signal,
        });
        if (!response.ok) return '';
        const answer = await response.json();
        const status = Array.isArray(answer) ? answer[0]?.status : undefined;
        return typeof status === 'string' ? status : '';
    } catch {
        // Offline, the time limit, an answer that is not JSON: the next attempt may succeed.
        return '';
    }
}

/**
 * Waits for a final state, then opens the module's redirect route. Resolves with the reason.
 *
 * @param {{ statusUrl: string, redirectUrl: string }} urls
 * @param {{
 *     request?: typeof fetch,
 *     navigate?: (url: string) => void,
 *     sleep?: (ms: number) => Promise<void>,
 *     now?: () => number,
 *     limit?: (ms: number) => AbortSignal | undefined,
 *     left?: () => boolean,
 *     onUnknown?: () => void,
 * }} [environment] `left` says that the shopper is leaving the page already; `onUnknown` is told
 *     about every state that could not be read
 * @returns {Promise<'final' | 'timeout' | 'no-status-url' | 'left'>}
 */
export async function waitForPayment({ statusUrl, redirectUrl }, environment = {}) {
    const {
        request = (...args) => fetch(...args),
        navigate = (url) => window.location.assign(url),
        sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
        now = () => Date.now(),
        limit = (ms) => (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined),
        left = () => false,
        onUnknown = () => {},
    } = environment;
    if (statusUrl === '') {
        navigate(redirectUrl);
        return 'no-status-url';
    }
    const deadline = now() + GIVE_UP_AFTER_MS;
    let delay = FIRST_DELAY_MS;
    while (now() < deadline) {
        // A request that never answers must not hold the page past the deadline.
        const status = await readStatus(statusUrl, request, limit(Math.min(REQUEST_LIMIT_MS, Math.max(1, deadline - now()))));
        if (left()) return 'left';
        if (status !== '' && status !== 'pending') {
            navigate(redirectUrl);
            return 'final';
        }
        if (status === '') onUnknown();
        await sleep(Math.min(delay, Math.max(0, deadline - now())));
        if (left()) return 'left';
        delay = Math.min(LONGEST_DELAY_MS, delay + 500);
    }
    navigate(redirectUrl);
    return 'timeout';
}

if (typeof document !== 'undefined') {
    const root = document.querySelector('[data-hyperion-mollie-wait]');
    const redirectUrl = root?.getAttribute('data-redirect-url') ?? '';
    if (root && redirectUrl !== '') {
        let gone = false;
        const leave = () => { gone = true; };
        root.querySelector('[data-hyperion-mollie-wait-continue] a')?.addEventListener('click', leave);
        window.addEventListener('pagehide', leave);
        // A page the browser restores as it was left (Back from the cart) has stopped asking: load it again.
        window.addEventListener('pageshow', (event) => { if (event.persisted) window.location.reload(); });
        void waitForPayment({ statusUrl: root.getAttribute('data-status-url') ?? '', redirectUrl }, {
            left: () => gone,
            onUnknown: () => root.setAttribute('data-hyperion-mollie-wait-late', ''),
        });
    }
}
