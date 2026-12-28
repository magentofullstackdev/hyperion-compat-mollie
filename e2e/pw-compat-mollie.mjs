#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
// Live check of Mollie's payment methods in the Hyperion checkout, against a Mollie test profile.
// Usage: node e2e/pw-compat-mollie.mjs <baseUrl> <installDir> [--only <part,...>] [--shots dir] [--webhooks self|mollie]
// <installDir> is the Magento install directory (Docker Compose project with the services php-fpm and db).
//
//   methods     what the checkout offers per display currency and country (notes), every offered row served by the
//               one pool entry with the logo of its method, nothing requested from Mollie and no stylesheet of the
//               module on the storefront
//   guest       every method the test profile offers, as a guest: paid on Mollie's test page, the success page, one
//               order, one payment of the same amount and currency, the order paid once the webhook is processed
//   customer    the same as a signed-in customer, one method
//   outcomes    failed, canceled and expired on Mollie's page: back in the cart with the module's message, announced
//               once, the cart given back, the order canceled by the webhook; then the same cart pays
//   back        the browser's Back button on Mollie's page, and Mollie's own "Previous page" link
//   wait        a payment still open at the return: the waiting page of the adapter, which moves on by itself once
//               Mollie reports the payment, and its link for a shopper who does not wait
//   totals      a coupon and another shipping method after the method was selected: Mollie is asked for the new total
//   currency    a display currency other than the base currency
//   virtual     a cart without shipping, as a guest and as a signed-in customer: the paid order is complete
//   reload      a reload with the method selected
//   agreements  a checkout agreement: Place Order waits for the box, the order request carries it
//   network     the order request fails before it reaches the store (a message, then the order goes through), and
//               its answer is lost after the store placed the order (the shopper is sent to Mollie all the same)
//   settings    settings of the module: the embedded card form switched on (the hosted card page still pays), the
//               logos switched off, the instructions of a method, and "redirect to the checkout" after a failed payment
//   a11y        the rows by name and by keyboard, a 320 px viewport
//
// Webhooks. Mollie refuses a payment whose webhook address it cannot reach, and only the webhook (or the module's
// cron job, half an hour later) moves an order out of "pending payment": the module's return route sends the shopper
// on and changes nothing. On a host Mollie can reach, run with `--webhooks mollie`: the script waits for Mollie. On
// any other host (the default for `.local`, `.test`, `localhost` and IP addresses) it switches the module's webhooks
// off for the run (`payment/mollie_general/use_webhooks` = `disabled`, a setting the module honors in test mode only),
// sends the store the request Mollie would send (`POST mollie/checkout/webhook`, the payment id) and runs the module's
// queue consumer. The module then asks Mollie for the state of the payment, as it does for a real webhook: what is
// proven is the store's side, not Mollie's delivery.
//
// Needs: Mollie's module enabled in test mode with a test API key, the adapter, a customer login without a CAPTCHA,
// and a checkout of the Hyperion repository for the helpers of its own e2e scripts: HYPERION_E2E=<hyperion>/frontend/e2e
// (default: ../hyperion beside this repository). The orders stay, with the stock they took; the customer, the coupons
// and the agreement of the run are removed at the end. Settings changed for a part are put back as they were found,
// also when the run is interrupted.
// Prints numbered PASS / FAIL / SKIP lines, NOTE lines for observed facts, KNOWN lines for behavior of Mollie's module
// the adapter cannot change (README, "Known limits"), and a JSON summary; exit code 1 on a
// failure, 2 when the install is refused before the first order (the modules are not both enabled, a store view is
// not in test mode, a website or store view row overrides a setting the script switches).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HYPERION_E2E = path.resolve(process.env.HYPERION_E2E ?? path.join(HERE, '..', '..', 'hyperion', 'frontend', 'e2e'));
if (!existsSync(path.join(HYPERION_E2E, 'lib', 'harness.mjs'))) {
    console.error(`No Hyperion e2e helpers at ${HYPERION_E2E}: set HYPERION_E2E=<hyperion checkout>/frontend/e2e`);
    process.exit(2);
}
const { createHarness, sleep } = await import(path.join(HYPERION_E2E, 'lib', 'harness.mjs'));
const { ADDRESSES, createCheckoutJourney } = await import(path.join(HYPERION_E2E, 'lib', 'checkout-journey.mjs'));

const PARTS = ['methods', 'guest', 'customer', 'outcomes', 'back', 'wait', 'totals', 'currency', 'virtual', 'reload', 'agreements', 'network', 'settings', 'a11y'];
const h = await createHarness({ usage: `<baseUrl> <installDir> [--only ${PARTS.join(',')}] [--shots dir] [--webhooks self|mollie]`, parts: PARTS });
const { base, check, skip, compose, sql, quote, copyToPhp, onCleanup, withConfig, newJourney, shot, runScenarios } = h;
const c = createCheckoutJourney(h);
const note = (text) => console.log(`NOTE       ${text}`);
const knownLimits = [];
const known = (name, detail) => {
    knownLimits.push(`${name}: ${detail}`);
    console.log(`KNOWN      ${name}  -- ${detail}`);
};

const RUN = String(Date.now()).slice(-8);
const STARTED = new Date(Date.now() - 60000).toISOString();
const PREFIX = 'mollie_methods_';
// The pattern of the pool entry, read from the module itself: a copy here would only be compared with itself.
const FAMILY = (() => {
    const pattern = readFileSync(path.join(HERE, '..', 'etc', 'frontend', 'di.xml'), 'utf8').match(/<item name="pattern" xsi:type="string">([^<]+)<\/item>/)?.[1];
    if (!pattern) throw new Error('etc/frontend/di.xml has no pattern');
    return new RegExp(`^(?:${pattern})$`);
})();
const PRODUCT = '/fusion-backpack.html';
const PRODUCT_NAME = 'Fusion Backpack';
// https://docs.mollie.com/reference/testing
const CARD = { number: '4543474002249996', expiry: '1230', cvc: '123', holder: 'Gateway Checker' };
const CUSTOMER = { email: `mollie.customer.${RUN}@example.com`, password: `Mollie-${RUN}-pay` };
const guestEmail = (name) => `mollie.${name}.${RUN}@example.com`;
const mask = (text) => String(text).replace(/\btr_[A-Za-z0-9]{6}[A-Za-z0-9]*/g, (id) => `${id.slice(0, 9)}...`);

// ------------------------------------------------------------ the install
const configured = (configPath, fallback = '') => {
    const value = sql(`select ifnull(value, '') from core_config_data where scope = 'default' and path = ${quote(configPath)}`);
    return value === '' ? fallback : value;
};
const enabled = (() => {
    try {
        return (h.magento('module:status Mollie_Payment Magentofullstackdev_HyperionCompatMollie').match(/Module is enabled/g) ?? []).length === 2;
    } catch {
        return false;
    }
})();
/** The run would prove nothing, or is not safe: say why and stop with a code no caller takes for a pass. */
const refuse = (reason) => {
    console.error(`pw-compat-mollie: ${reason}`);
    h.runCleanups();
    process.exit(2);
};
if (!enabled) refuse("Mollie's module and the adapter are not both enabled in this install");
if (configured('payment/mollie_general/enabled') !== '1') refuse("Mollie's module is not enabled in the default scope, where this script reads and switches its settings");
// The script reads and switches these in the default scope: a website or store view row would make a part test
// something else than it says (the mode itself is checked per store view by the fixture, below).
const SETTINGS = ['enabled', 'type', 'use_webhooks', 'currency', 'enable_methods_api', 'process_transactions_in_the_queue', 'redirect_when_transaction_fails_to', 'payment_images']
    .map((name) => `payment/mollie_general/${name}`)
    .concat(['creditcard/use_components', 'banktransfer/instructions', 'banktransfer/instructions_style'].map((name) => `payment/mollie_methods_${name}`));
const scoped = h.scopedOverrides(SETTINGS);
if (scoped.length > 0) refuse(`a website or store view row overrides a setting this script reads or switches in the default scope: ${scoped.join('; ')}`);
const part = (run) => run;
const HOST = new URL(base).hostname;
const SELF = (h.valueOf('--webhooks') ?? (/(\.local|\.test|\.localhost)$|^localhost$|^[0-9.]+$/.test(HOST) ? 'self' : 'mollie')) === 'self';
// With "Use Base Currency" (the module's default) Mollie is asked for the base total, otherwise for the order total.
const CHARGES_BASE = configured('payment/mollie_general/currency', '1') === '1';
copyToPhp(path.join(HERE, 'fixtures', 'mollie-payments.php'));
onCleanup('fixture files', () => compose('php-fpm', 'rm -f /tmp/mollie-payments.php /tmp/customer-fixture.php /tmp/checkout-flow-fixture.php'));
// Before any order: every store view in test mode, read where the module reads it (rows of any scope, env.php,
// config.php). A live store view would get real payments created.
try {
    compose('php-fpm', 'php /tmp/mollie-payments.php /var/www/html --check', 'www-data');
} catch (error) {
    const said = String(error?.stdout ?? '').trim().split('\n').pop() ?? '';
    refuse(`this install is not safe to test against (${/^\{.*"error"/.test(said) ? JSON.parse(said).error : 'the test mode check did not run'})`);
}
if (SELF && configured('payment/mollie_general/use_webhooks', 'enabled') !== 'disabled') {
    withConfig("the module's webhooks switched off for the run", { 'payment/mollie_general/use_webhooks': 'disabled' });
}
note(SELF
    ? `webhooks: ${HOST} is not reachable for Mollie, so the script sends the webhook request itself and runs the queue consumer`
    : 'webhooks: the script waits for Mollie to call the store');
const lastJson = (output) => JSON.parse(output.trim().split('\n').pop());
/** Every payment the test profile created since the run began. */
const payments = () => {
    const answer = lastJson(compose('php-fpm', `php /tmp/mollie-payments.php /var/www/html ${STARTED}`, 'www-data'));
    if (answer.error) throw new Error(`Mollie could not be read: ${answer.error}`);
    return answer.payments;
};
const paymentsOf = (order) => payments().filter((payment) => payment.order_id === String(order.id));

const orders = (email) => {
    const rows = sql(`select concat_ws('|', o.entity_id, o.increment_id, o.state, o.status, o.grand_total, o.order_currency_code, o.base_grand_total, o.base_currency_code, ifnull(o.mollie_transaction_id, ''), p.method, o.quote_id, ifnull(o.coupon_code, ''), ifnull(o.shipping_method, ''), ifnull(o.total_paid, 0), o.customer_is_guest) from sales_order o join sales_order_payment p on p.parent_id = o.entity_id where o.customer_email = ${quote(email)} order by o.entity_id`);
    return rows === '' ? [] : rows.split('\n').map((row) => {
        const [id, increment, state, status, total, currency, baseTotal, baseCurrency, transaction, method, quoteId, coupon, shipping, paid, guest] = row.split('|');
        return { id: Number(id), increment, state, status, total: Number(total), currency, baseTotal: Number(baseTotal), baseCurrency, transaction, method, quoteId: Number(quoteId), coupon, shipping, paid: Number(paid), guest: guest === '1' };
    });
};
const waitForOrder = async (email, test, timeout = 60000) => {
    const deadline = Date.now() + timeout;
    let order = null;
    do {
        order = orders(email).at(-1) ?? null;
        if (order && test(order)) return order;
        await sleep(1500);
    } while (Date.now() < deadline);
    return order;
};
const activeCartItems = (quoteId) => Number(sql(`select count(*) from quote q join quote_item i on i.quote_id = q.entity_id and i.parent_item_id is null where q.entity_id = ${Number(quoteId)} and q.is_active = 1`));
/** What Mollie must have been asked for an order. */
const asked = (order) => (CHARGES_BASE ? { amount: order.baseTotal, currency: order.baseCurrency } : { amount: order.total, currency: order.currency });

// ------------------------------------------------------------ the webhook
const QUEUE = 'mollie.transaction.processor';
const queued = () => Number(sql(`select count(*) from queue_message_status s join queue q on q.id = s.queue_id where q.name = '${QUEUE}' and s.status = 2`));
/** The module queues what its return route and its webhook route receive; nothing consumes the queue on a host without cron. */
const drainQueue = () => {
    const waiting = queued();
    if (waiting > 0) compose('php-fpm', `cd /var/www/html && timeout 240 bin/magento queue:consumers:start ${QUEUE} --max-messages=${waiting}`, 'www-data');
};
let courier = null;
/**
 * The store learns about the payment: from Mollie, or from the request Mollie would send (the payment id, no
 * cookie). The module answers both by asking Mollie for the state of that payment.
 */
async function storeIsTold(order) {
    if (!SELF) return;
    if (order.transaction === '') throw new Error(`order ${order.increment} has no Mollie payment id`);
    courier ??= await newJourney();
    await courier.ctx.clearCookies();
    const response = await courier.ctx.request.post(`${base}/mollie/checkout/webhook/`, { form: { id: order.transaction }, failOnStatusCode: false });
    if (response.status() !== 200) throw new Error(`the webhook route answered HTTP ${response.status()}`);
    drainQueue();
}

// ------------------------------------------------------------ the page
const MOLLIE_HOST = /(^|\.)mollie\.com$/;
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
const mollieRequests = (j) => j.requests.filter((r) => MOLLIE_HOST.test(hostOf(r.url)));
const journeyWithConsole = async (options) => {
    const j = await newJourney(options);
    j.consoleErrors = [];
    j.page.on('console', (message) => {
        if (message.type() !== 'error' || !j.page.url().startsWith(base)) return;
        const text = message.text();
        // A policy violation is counted by the harness. A request the part cuts off on purpose is the browser's own line.
        if (/Content Security Policy/.test(text) || (j.expectsFailedRequest && /Failed to load resource|net::ERR_/.test(text))) return;
        j.consoleErrors.push(text.slice(0, 200));
    });
    return j;
};
/** Mollie's pages have errors and policies of their own: only what happened on the store's pages counts. */
const clean = (j, label) => {
    const foreign = j.problems.filter((problem) => /https?:\/\//.test(problem.replace(base, '')));
    const own = [...j.problems.filter((problem) => !foreign.includes(problem)), ...j.consoleErrors];
    if (foreign.length) note(`${label}: reported on pages that are not the store's: ${[...new Set(foreign)].slice(0, 3).join(' | ').slice(0, 300)}`);
    return check(`${label}: no page error, HTTP 5xx, Content Security Policy violation or console error on the store's pages`, own.length === 0, own.slice(0, 4).join(' | '));
};
/**
 * Chrome routes a click by the positions of the last drawn frame. A click sent in the same instant as the
 * scroll that brings Place Order into view can land on what was at that point before. A shopper cannot click
 * that fast, so the scroll settles first.
 */
async function placeOrder(page) {
    await page.locator('[data-hyperion-place-order] button').scrollIntoViewIfNeeded();
    await sleep(300);
    await c.pressPlaceOrder(page);
}
const MORE_ADDRESSES = {
    IT: { firstname: 'Gateway', lastname: 'Checker', country: 'IT', street: 'Via Roma 1', postcode: '00184', city: 'Roma', region: 'Roma', telephone: '065550123' },
    DE: { firstname: 'Gateway', lastname: 'Checker', country: 'DE', street: 'Unter den Linden 1', postcode: '10117', city: 'Berlin', region: 'Berlin', telephone: '0305550123' },
};
async function guestAtPayment(name, { address = ADDRESSES.NL, product = PRODUCT, journey = {}, currency = '' } = {}) {
    const j = await journeyWithConsole(journey);
    if (currency !== '' && currency !== configured('currency/options/base')) await j.page.goto(`${base}/directory/currency/switch/?currency=${currency}`, { waitUntil: 'load' });
    await c.addToCart(j, product);
    await c.openCheckout(j);
    await c.fillEmail(j, guestEmail(name));
    await c.fillAddress(j, address);
    return j;
}
const mollieRows = async (page) => (await c.offeredRows(page)).filter((code) => code.startsWith(PREFIX));
/** The method a part pays with when it does not matter which: the shortest way through Mollie's pages first. */
const pick = (rows) => ['ideal', 'bancontact', 'satispay', 'creditcard'].map((name) => PREFIX + name).find((code) => rows.includes(code)) ?? rows[0] ?? null;
async function choose(j, method, label) {
    const rows = await c.offeredRows(j.page);
    if (!check(`${label}: ${method} is offered`, method !== null && rows.includes(method), rows.join(', '))) return false;
    await c.selectPayment(j, method);
    return check(`${label}: Place Order is usable with the method selected`, await c.gateOpens(j.page), await c.visibleErrors(j.page));
}
const shownUrl = (page) => mask(page.url().replace(base, '').replace(/token\/[^/]+/, 'token/...').replace(/payment_token=[^&]+/, 'payment_token=...').replace(/(mollie\.com\/checkout\/[a-z-]+).*/, '$1/...'));
const onMollie = (page, timeout = 60000) => page.waitForURL((url) => MOLLIE_HOST.test(url.host), { timeout }).then(() => true, () => false);
const onStore = (page, timeout = 60000) => page.waitForURL((url) => url.toString().startsWith(base), { timeout }).then(() => true, () => false);
const onCartPage = (page, timeout = 60000) => page.waitForURL((url) => /\/checkout\/cart/.test(url.toString()), { timeout }).then(() => true, () => false);
const pageMessages = (page) => page.evaluate(() => [...new Set([...document.querySelectorAll('hyperion-messages [data-tone], [role="alert"], [data-error-banner]')]
    .map((e) => e.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean))].join(' | ')).catch(() => '');
/** The live regions that carry a text, counted without the regions that only wrap another one. */
const announcedIn = (page, text) => page.evaluate((wanted) => [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], [role="status"], [aria-live="polite"]')]
    .filter((e) => e.textContent.includes(wanted) && ![...e.querySelectorAll('[role="alert"], [role="status"], [aria-live]')].some((inner) => inner.textContent.includes(wanted)))
    .map((e) => e.getAttribute('role') ?? e.getAttribute('aria-live')), text);

/** What the row of a method shows besides its radio: the name, the text the radio is described by, the logo. */
const rowFacts = (page, code) => page.evaluate(async (id) => {
    const label = document.querySelector(`label[for="${id}"]`);
    const image = label?.querySelector('img') ?? null;
    if (image && !image.complete) {
        await new Promise((resolve) => {
            image.addEventListener('load', resolve, { once: true });
            image.addEventListener('error', resolve, { once: true });
            setTimeout(resolve, 8000);
        });
    }
    return {
        name: label?.textContent.replace(/\s+/g, ' ').trim() ?? '',
        described: (document.getElementById(id)?.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
            .map((part) => document.getElementById(part)?.textContent.replace(/\s+/g, ' ').trim() ?? '').join(' '),
        logo: image && { loaded: image.naturalWidth > 0, alt: image.getAttribute('alt'), path: new URL(image.currentSrc || image.src).pathname },
    };
}, `hc-pay-${code}`);

/** Selects the method, presses Place Order and follows the module's route to Mollie's page. */
async function orderAndLeave(j, label) {
    // A second attempt in the same browser has been on Mollie's pages before: only what followed this checkout load counts.
    const before = mollieRequests({ requests: j.requestsSince(j.checkoutMark ?? { requests: 0, bodies: 0 }) });
    check(`${label}: nothing is requested from Mollie before the order`, before.length === 0, `${before.length} requests, first ${before[0]?.url.slice(0, 80)}`);
    await placeOrder(j.page);
    const away = await onMollie(j.page);
    check(`${label}: the shopper is sent to Mollie's page`, away, `${shownUrl(j.page)} ${away ? '' : `${await c.visibleErrors(j.page).catch(() => '')} ${await pageMessages(j.page)}`}`);
    if (!away) await shot(j.page, `no-redirect-${label}`);
    return away;
}
/**
 * Mollie's pages in test mode end on a page that asks for the final state of the payment. Before it: a list of
 * banks for some methods (any of them), the card form for a card.
 */
async function toStatePage(page, timeout = 90000) {
    const deadline = Date.now() + timeout;
    let typed = false;
    while (Date.now() < deadline) {
        if (!MOLLIE_HOST.test(hostOf(page.url()))) return false;
        if (await page.locator('input[name="final_state"]').count().catch(() => 0) > 0) return true;
        const bank = page.locator('button[name="issuer"]').first();
        if (await bank.count().catch(() => 0) > 0) {
            await bank.click().catch(() => {});
            await page.waitForLoadState('domcontentloaded').catch(() => {});
            continue;
        }
        const card = page.frames().find((frame) => /\/components\/card\//.test(frame.url()));
        if (card && !typed && await card.locator('#cardNumber').count().catch(() => 0) > 0) {
            for (const [field, value] of [['#cardNumber', CARD.number], ['#cardExpiryDate', CARD.expiry], ['#cardCvv', CARD.cvc], ['#cardHolder', CARD.holder]]) {
                await card.locator(field).click();
                await card.locator(field).pressSequentially(value, { delay: 30 });
            }
            typed = true;
            await card.getByRole('button', { name: /pay/i }).click();
            continue;
        }
        await sleep(500);
    }
    return false;
}
const statesOffered = (page) => page.evaluate(() => [...document.querySelectorAll('input[name="final_state"]')].map((e) => e.value));
/** Chooses the final state on Mollie's test page; Mollie then sends the shopper to the module's return route. */
async function answerMollie(page, state) {
    await page.locator(`input[name="final_state"][value="${state}"]`).check();
    await page.locator('button[name="submit"]').click();
    return onStore(page);
}
/** From the selected method to the store again, with the payment in the state given. */
async function payAtMollie(j, label, state = 'paid') {
    if (!await orderAndLeave(j, label)) return false;
    const reached = await toStatePage(j.page);
    const offered = reached ? await statesOffered(j.page) : [];
    if (!check(`${label}: Mollie's test page offers the state "${state}"`, reached && offered.includes(state), `${shownUrl(j.page)} ${offered.join(', ')}`)) {
        await shot(j.page, `mollie-page-${label}`);
        return false;
    }
    return check(`${label}: Mollie sends the shopper back to the store`, await answerMollie(j.page, state), shownUrl(j.page));
}

/** The requests of the browser for the return address, as Mollie's page gave it. */
const returnsOf = (j) => j.requests.map((request) => request.url).filter((url) => /\/mollie\/checkout\/process\/?\?/.test(url));
/** One order of the email, paid: the checks every successful case shares. */
async function expectPaid(label, j, email, { ordersBefore = 0, method = null, finalState = null } = {}) {
    const arrived = await c.onSuccessPage(j.page, 90000);
    const returns = returnsOf(j);
    // The browser may give up its first request and ask again; the module sends that one to the cart.
    if (!arrived && /\/checkout\/cart/.test(j.page.url()) && returns.filter((url) => url === returns.at(-1)).length > 1) known(`${label}: the browser asked twice for the return address`, 'the module sends the second request to the cart, the order is paid all the same');
    else check(`${label}: the shopper lands on the success page`, arrived, `${shownUrl(j.page)} ${arrived ? '' : await pageMessages(j.page)}`);
    let order = orders(email).at(-1) ?? null;
    const all = orders(email);
    check(`${label}: exactly one order${method ? `, placed with ${method}` : ''}`, all.length === ordersBefore + 1 && (method === null || order?.method === method), `${all.length} orders, method ${order?.method}`);
    if (!order) return null;
    // The return route sends the shopper on and leaves the order alone.
    if (SELF) check(`${label}: the order waits for Mollie's webhook after the return (pending payment)`, order.state === 'pending_payment', `state ${order.state}, status ${order.status}`);
    await storeIsTold(order);
    // An invoiced order with nothing to ship is complete at once.
    const paidStates = finalState ? [finalState] : ['processing', 'complete'];
    order = await waitForOrder(email, (o) => paidStates.includes(o.state), SELF ? 5000 : 90000);
    check(`${label}: the order is ${paidStates.join(' or ')} once the webhook is processed`, paidStates.includes(order.state) && Math.abs(order.paid - order.total) < 0.005, `state ${order.state}, status ${order.status}, paid ${order.paid} of ${order.total} ${order.currency}`);
    const found = paymentsOf(order);
    const paid = found.filter((payment) => payment.status === 'paid');
    check(`${label}: exactly one payment at Mollie for order ${order.increment}, paid`, found.length === 1 && paid.length === 1, found.map((payment) => `${mask(payment.id)} ${payment.status}`).join(', ') || 'none');
    const payment = paid[0] ?? found[0];
    if (payment) {
        const wanted = asked(order);
        check(`${label}: Mollie collected the ${CHARGES_BASE ? 'base' : 'order'} total in the ${CHARGES_BASE ? 'base' : 'order'} currency`, Math.abs(Number(payment.amount) - wanted.amount) < 0.005 && payment.currency === wanted.currency,
            `Mollie ${payment.amount} ${payment.currency}, order ${wanted.amount} ${wanted.currency}`);
        const transactions = sql(`select group_concat(concat(txn_type, ' ', txn_id) separator ', ') from sales_payment_transaction where order_id = ${order.id}`);
        check(`${label}: the order carries the payment id, also as its transaction`, order.transaction === payment.id && transactions.includes(payment.id), mask(`order ${order.transaction || 'empty'}, transactions ${transactions}`));
        if (!SELF) check(`${label}: the payment was created with a webhook address`, payment.webhook === true);
    }
    const invoices = sql(`select concat(count(*), ' ', ifnull(sum(grand_total), 0)) from sales_invoice where order_id = ${order.id} and state = 2`);
    check(`${label}: one paid invoice of the order total`, invoices === `1 ${order.total.toFixed(4)}`, invoices);
    clean(j, label);
    return order;
}
/** A payment that did not go through: the module's message on the cart page, the cart back, the order canceled. */
async function expectNotPaid(label, j, email, state, { ordersBefore = 0 } = {}) {
    const back = await onCartPage(j.page, 60000);
    await c.quiet(j, 1500);
    const messages = await pageMessages(j.page);
    await shot(j.page, `not-paid-${label}`);
    check(`${label}: the shopper is back on the cart page with the module's message`, back && messages !== '', `${shownUrl(j.page)} ${messages.slice(0, 160)}`);
    const first = messages.split(' | ')[0] ?? '';
    const regions = first === '' ? [] : await announcedIn(j.page, first);
    check(`${label}: the message is written into exactly one live region`, regions.length === 1, `${regions.length} regions: ${regions.join(', ')}`);
    const all = orders(email);
    let order = all.at(-1) ?? null;
    check(`${label}: exactly one order for this attempt`, all.length === ordersBefore + 1, `${all.length} orders`);
    if (!order) return null;
    const shown = await j.page.evaluate(() => (document.querySelector('main, #maincontent') ?? document.body).innerText);
    check(`${label}: the cart is given back`, activeCartItems(order.quoteId) === 1 && shown.includes(PRODUCT_NAME), `${activeCartItems(order.quoteId)} items in the active cart, the page ${shown.includes(PRODUCT_NAME) ? 'lists' : 'does not list'} ${PRODUCT_NAME}`);
    if (SELF) check(`${label}: the order still waits after the return (pending payment)`, order.state === 'pending_payment', `state ${order.state}`);
    await storeIsTold(order);
    order = await waitForOrder(email, (o) => o.state === 'canceled', SELF ? 5000 : 90000);
    check(`${label}: the order is canceled once the webhook is processed`, order.state === 'canceled', `state ${order.state}, status ${order.status}`);
    const found = paymentsOf(order);
    check(`${label}: one payment at Mollie, ${state}, nothing collected`, found.length === 1 && found[0].status === state, found.map((payment) => `${mask(payment.id)} ${payment.status}`).join(', ') || 'none');
    check(`${label}: the cart is still there after the order was canceled`, activeCartItems(order.quoteId) === 1, `${activeCartItems(order.quoteId)} items`);
    clean(j, label);
    return order;
}

// ------------------------------------------------------------ fixtures
const hyperionFixture = (name, args) => {
    copyToPhp(path.join(HYPERION_E2E, 'fixtures', name));
    return lastJson(compose('php-fpm', `php /tmp/${name} /var/www/html ${args}`, 'www-data'));
};
const withCustomer = () => {
    onCleanup('customer of the run', () => hyperionFixture('customer-fixture.php', `${CUSTOMER.email} --remove`));
    return hyperionFixture('customer-fixture.php', `${CUSTOMER.email} '${CUSTOMER.password}' --apply`).customer_id;
};
const AGREEMENT = 'Hyperion Mollie e2e agreement';
const removeAgreement = () => sql(`delete a, s from checkout_agreement a left join checkout_agreement_store s on s.agreement_id = a.agreement_id where a.name = '${AGREEMENT}'`);

// ------------------------------------------------------------ scenarios
await runScenarios({
    methods: part(async () => {
        // The command lists every store view: a code is counted once.
        const active = new Set((h.magento('hyperion:checkout:payments').match(/mollie_methods_[a-z0-9]+\s*\|[^\n]*\|\s*redirect\s*\|[^\n]*supported/g) ?? [])
            .map((row) => row.match(/mollie_methods_[a-z0-9]+/)[0])).size;
        const baseCurrency = configured('currency/options/base');
        const allowed = configured('currency/options/allow').split(',').filter(Boolean);
        const other = allowed.find((code) => code !== baseCurrency);
        const cases = [[baseCurrency, ADDRESSES.NL], [baseCurrency, MORE_ADDRESSES.IT], [baseCurrency, MORE_ADDRESSES.DE], [baseCurrency, ADDRESSES.BE], [baseCurrency, ADDRESSES.US], ...(other ? [[other, ADDRESSES.NL]] : [])];
        let first = true;
        for (const [currency, address] of cases) {
            const j = await guestAtPayment(`methods-${currency}-${address.country}`.toLowerCase(), { currency, address });
            const rows = await mollieRows(j.page);
            note(`methods: display currency ${currency}, country ${address.country}: ${rows.map((code) => code.replace(PREFIX, '')).join(', ') || 'none'}`);
            if (first) {
                first = false;
                check('methods: the checkout offers methods of Mollie', rows.length > 0, (await c.offeredRows(j.page)).join(', '));
                check('methods: every offered code belongs to the family the pool entry serves', rows.every((code) => FAMILY.test(code)), rows.filter((code) => !FAMILY.test(code)).join(', '));
                note(`methods: ${active} methods of Mollie are active in the configuration and served by the entry; the module asks Mollie which of them this cart can use and the checkout lists ${rows.length}`);
                const bodies = [];
                for (const code of rows) {
                    await c.selectPayment(j, code);
                    bodies.push(await j.page.evaluate((id) => {
                        const row = document.getElementById(id)?.closest('div');
                        const label = document.querySelector(`label[for="${id}"]`)?.textContent.replace(/\s+/g, ' ').trim() ?? '';
                        return { label, generic: row?.querySelector('hc-payment-redirect') !== null, controls: row?.querySelectorAll('[data-payment-body] a, [data-payment-body] button, [data-payment-body] input, [data-payment-body] select').length ?? -1 };
                    }, `hc-pay-${code}`));
                }
                check('methods: every row has a name and is drawn by the checkout\'s own redirect renderer, without a field to fill', bodies.length > 0 && bodies.every((row) => row.label !== '' && row.generic && row.controls === 0), JSON.stringify(bodies).slice(0, 300));
                const facts = [];
                for (const code of rows) facts.push({ code, ...await rowFacts(j.page, code) });
                const wrong = facts.filter(({ code, logo }) => !(logo?.loaded && logo.alt === '' && logo.path.endsWith(`/Mollie_Payment/images/methods/${code.replace(PREFIX, '')}.svg`)));
                check('methods: every row shows the logo of its method, a file of the store, as decoration', facts.length > 0 && wrong.length === 0, JSON.stringify(wrong).slice(0, 300));
                await shot(j.page, 'methods');
                check('methods: nothing is requested from Mollie while the shopper chooses', mollieRequests(j).length === 0, `${mollieRequests(j).length} requests, first ${mollieRequests(j)[0]?.url.slice(0, 80)}`);
                const sheet = j.requests.filter((r) => /Mollie_Payment\/css\//.test(r.url));
                check('methods: the product page and the checkout do not load the module\'s stylesheet', sheet.length === 0, sheet[0]?.url.slice(-60));
                clean(j, 'methods');
            }
            await j.close();
        }
    }),

    guest: part(async () => {
        const probe = await guestAtPayment('guest-list');
        const rows = await mollieRows(probe.page);
        await probe.close();
        // MOLLIE_E2E_METHODS=ideal,creditcard limits the run to some of them.
        const wanted = (process.env.MOLLIE_E2E_METHODS ?? '').split(',').filter(Boolean).map((name) => PREFIX + name);
        const list = rows.filter((code) => wanted.length === 0 || wanted.includes(code));
        check('guest: the test profile offers methods to pay with', list.length > 0, rows.join(', '));
        for (const method of list) {
            const name = method.replace(PREFIX, '');
            const email = guestEmail(`guest-${name}`);
            const j = await guestAtPayment(`guest-${name}`);
            if (await choose(j, method, name) && await payAtMollie(j, name)) {
                await expectPaid(name, j, email, { method });
                if (name === list[0].replace(PREFIX, '')) await shot(j.page, 'guest-success');
            }
            await j.close();
        }
    }),

    customer: part(async () => {
        withCustomer();
        const j = await journeyWithConsole();
        await c.signIn(j, CUSTOMER);
        await c.addToCart(j, PRODUCT);
        await c.openCheckout(j);
        const method = pick(await mollieRows(j.page));
        if (!await choose(j, method, 'customer') || !await payAtMollie(j, 'customer')) return;
        const order = await expectPaid('customer', j, CUSTOMER.email, { method });
        if (!order) return;
        check('customer: the order belongs to the customer', order.guest === false);
        await j.page.goto(returnsOf(j).at(-1), { waitUntil: 'load' });
        drainQueue();
        const later = orders(CUSTOMER.email).at(-1);
        check('customer: the return address opened a second time leaves the order as it is', later.id === order.id && later.state === order.state, `state ${later.state}, ${shownUrl(j.page)}`);
        if (/\/checkout\/cart/.test(j.page.url())) known('customer: a second request for the return address', 'the module sends it to the cart');
        else note(`customer: a second request for the return address ends on ${shownUrl(j.page)}`);
    }),

    outcomes: part(async () => {
        for (const state of ['failed', 'canceled', 'expired']) {
            const email = guestEmail(state);
            const j = await guestAtPayment(state);
            const method = PREFIX + 'ideal';
            if (!await choose(j, method, state) || !await payAtMollie(j, state, state)) { await j.close(); continue; }
            const first = await expectNotPaid(state, j, email, state);
            if (state === 'failed' && first) {
                // The same shopper, the cart that was given back: the checkout opens with it and pays.
                j.checkoutMark = j.mark();
                await c.openCheckout(j);
                const draft = await j.page.locator('#hc-contact-email').inputValue().catch(() => '');
                note(`failed, again: the checkout opens with the cart${draft === email ? ' and the address typed before' : ''}`);
                if (draft !== email) { await c.fillEmail(j, email); await c.fillAddress(j, ADDRESSES.NL); }
                if (await choose(j, method, 'failed, again') && await payAtMollie(j, 'failed, again')) {
                    const second = await expectPaid('failed, again', j, email, { ordersBefore: 1, method });
                    if (second) check('failed, again: the second attempt is a new order, the first one stays canceled', second.increment !== first.increment && orders(email)[0].state === 'canceled', `${first.increment} ${orders(email)[0].state}, ${second.increment} ${second.state}`);
                }
            }
            await j.close();
        }
    }),

    back: part(async () => {
        const method = PREFIX + 'ideal';
        // The browser's Back button on Mollie's page.
        const email = guestEmail('back');
        const j = await guestAtPayment('back');
        if (await choose(j, method, 'Back') && await orderAndLeave(j, 'Back')) {
            await j.page.goBack({ waitUntil: 'load' }).catch(() => {});
            await onStore(j.page, 30000);
            await c.quiet(j, 4000);
            const order = orders(email).at(-1);
            const found = order ? paymentsOf(order) : [];
            note(`Back: the shopper is on ${shownUrl(j.page)}, the order is ${order?.state}, ${activeCartItems(order?.quoteId ?? 0)} item in the active cart, the payment at Mollie is ${found.map((payment) => payment.status).join(', ') || 'missing'}, messages: ${(await pageMessages(j.page)).slice(0, 120) || 'none'}`);
            check('Back: the shopper is not shown a success page and nothing was collected', !/onepage\/success/.test(j.page.url()) && found.every((payment) => payment.status !== 'paid'), shownUrl(j.page));
            // The page the browser shows again may be the one it kept: what counts is the checkout the shopper gets on a fresh load.
            await j.page.goto(`${base}/checkout/`, { waitUntil: 'load' });
            const mounted = await j.page.waitForSelector('[data-hyperion-place-order] button', { timeout: 40000 }).then(() => true, () => false);
            check('Back: the checkout opens again with the cart, ready for another attempt', mounted && activeCartItems(order?.quoteId ?? 0) === 1, `${shownUrl(j.page)}, ${activeCartItems(order?.quoteId ?? 0)} items in the active cart`);
            clean(j, 'Back');
        }
        await j.close();

        // Mollie's own way back: its "Previous page" link cancels the payment and returns through the module.
        const second = guestEmail('previous');
        const k = await guestAtPayment('previous');
        if (await choose(k, method, 'Previous page') && await orderAndLeave(k, 'Previous page')) {
            await k.page.getByRole('button', { name: /previous page/i }).first().click();
            check('Previous page: Mollie sends the shopper back to the store', await onStore(k.page), shownUrl(k.page));
            await expectNotPaid('Previous page', k, second, 'canceled');
        }
        await k.close();
    }),

    wait: part(async () => {
        const method = PREFIX + 'ideal';
        const email = guestEmail('wait');
        const j = await guestAtPayment('wait');
        if (!await choose(j, method, 'wait') || !await payAtMollie(j, 'wait', 'open')) return;
        const waiting = await j.page.waitForURL(/\/mollie\/checkout\/processingwait\//, { timeout: 30000 }).then(() => true, () => false);
        check('wait: a payment still open at the return leads to the waiting page', waiting, shownUrl(j.page));
        if (!waiting) return;
        await c.quiet(j, 2500);
        const facts = await j.page.evaluate(() => {
            const root = document.querySelector('[data-hyperion-mollie-wait]');
            const status = root?.querySelector('[role="status"]');
            const link = root?.querySelector('a[href]');
            return {
                heading: document.querySelector('h1')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
                status: status?.textContent.replace(/\s+/g, ' ').trim() ?? '',
                link: link?.textContent.replace(/\s+/g, ' ').trim() ?? '',
                target: link?.getAttribute('href') ?? '',
                requireCalls: [...document.scripts].filter((s) => /\brequire\s*\(\s*\[/.test(s.textContent)).length,
                breadcrumbs: document.querySelectorAll('nav[aria-label*="readcrumb"], .breadcrumbs').length,
            };
        });
        check('wait: the page says what it waits for, in a status region, and offers a link to go on', facts.heading !== '' && facts.status !== '' && facts.link !== '' && /\/mollie\/checkout\/processingwaitredirect\//.test(facts.target), JSON.stringify({ ...facts, target: facts.target.replace(/token\/.*/, 'token/...') }));
        check('wait: nothing of the module\'s RequireJS page is left', facts.requireCalls === 0 && facts.breadcrumbs === 0, `${facts.requireCalls} require() calls, ${facts.breadcrumbs} breadcrumb trails`);
        const styled = await j.page.evaluate(() => {
            const root = document.querySelector('[data-hyperion-mollie-wait]');
            const card = root?.firstElementChild;
            return { width: Math.round(root?.getBoundingClientRect().width ?? 0), padding: card ? getComputedStyle(card).paddingLeft : '', border: card ? getComputedStyle(card).borderTopWidth : '' };
        });
        check('wait: the card is drawn by the stylesheet of the module', styled.width > 0 && styled.width <= 512 && styled.padding === '32px' && styled.border === '1px', JSON.stringify(styled));
        // The way out is held back: followed while the payment is open it ends in a failure message.
        const linkShown = () => j.page.evaluate(() => getComputedStyle(document.querySelector('[data-hyperion-mollie-wait-continue]')).visibility === 'visible');
        const early = await linkShown();
        const appeared = await j.page.waitForFunction(() => getComputedStyle(document.querySelector('[data-hyperion-mollie-wait-continue]')).visibility === 'visible', null, { timeout: 15000 }).then(() => true, () => false);
        check('wait: the link to go on is held back at first and shown after about ten seconds', !early && appeared, `shown at arrival: ${early}, shown later: ${appeared}`);
        const asks = j.requests.filter((r) => r.method === 'POST' && /\/V1\/mollie\/get-order\/by-hash\//.test(r.url));
        check('wait: the page asks the module for the state of the order', asks.length > 0 && j.requests.some((r) => /HyperionCompatMollie\/js\/processing-wait(\.min)?\.js/.test(r.url)), `${asks.length} requests`);
        await j.page.setViewportSize({ width: 320, height: 640 });
        await sleep(400);
        const width = await j.page.evaluate(() => document.documentElement.scrollWidth);
        check('wait: at 320 px the page does not scroll sideways', width <= 320, `${width} px`);
        await shot(j.page, 'wait-320');
        await j.page.setViewportSize({ width: 1366, height: 1000 });
        const order = orders(email).at(-1);
        const open = order ? paymentsOf(order)[0] : null;
        check('wait: one order, pending, one open payment at Mollie', orders(email).length === 1 && order?.state === 'pending_payment' && open?.status === 'open', `state ${order?.state}, payment ${open?.status}`);
        // The shopper's bank confirms a moment later: here, Mollie's page of the same payment in another browser.
        if (open?.checkout) {
            const bank = await journeyWithConsole();
            await bank.page.goto(open.checkout, { waitUntil: 'load' });
            const again = await toStatePage(bank.page, 45000);
            if (again && (await statesOffered(bank.page)).includes('paid')) {
                await answerMollie(bank.page, 'paid');
                await bank.close();
                const moved = await c.onSuccessPage(j.page, 30000);
                check('wait: once Mollie reports the payment the page moves on by itself, to the success page', moved, shownUrl(j.page));
                if (moved) await expectPaid('wait', j, email, { method });
            } else {
                await bank.close();
                skip('wait: the page moves on by itself', `Mollie's page of an open payment cannot be opened again (${shownUrl(bank.page)})`);
            }
        } else {
            skip('wait: the page moves on by itself', 'Mollie gives no page address for the open payment');
        }
        await j.close();

        // A shopper who does not wait: the link asks the module once more, which gives the cart back with its message.
        const second = guestEmail('wait-link');
        const k = await guestAtPayment('wait-link');
        if (!await choose(k, method, 'no waiting') || !await payAtMollie(k, 'no waiting', 'open')) return;
        // The state cannot be read here (an answer that is not JSON; a failed request would be a console error of
        // the run's own making): the page then shows the way out at once.
        await k.page.route('**/V1/mollie/get-order/by-hash/**', (route) => route.fulfill({ status: 200, contentType: 'text/plain', body: 'not a state' }));
        if (!await k.page.waitForURL(/\/mollie\/checkout\/processingwait\//, { timeout: 30000 }).then(() => true, () => false)) return check('no waiting: the waiting page opens', false, shownUrl(k.page));
        const atOnce = await k.page.waitForFunction(() => getComputedStyle(document.querySelector('[data-hyperion-mollie-wait-continue]')).visibility === 'visible', null, { timeout: 5000 }).then(() => true, () => false);
        check('no waiting: when the state cannot be read the link is shown at once', atOnce);
        await k.page.unroute('**/V1/mollie/get-order/by-hash/**');
        await k.page.locator('[data-hyperion-mollie-wait] a[href]').click();
        const back = await onCartPage(k.page, 30000);
        await c.quiet(k, 1500);
        const order2 = orders(second).at(-1);
        check('no waiting: the module gives the cart back with a message while the payment is open', back && await pageMessages(k.page) !== '' && activeCartItems(order2?.quoteId ?? 0) === 1, `${shownUrl(k.page)} ${(await pageMessages(k.page)).slice(0, 120)}`);
        note(`no waiting: the order stays ${order2?.state} and the payment ${order2 ? paymentsOf(order2).map((payment) => payment.status).join(', ') : 'unknown'}: a shopper who pays later at the bank gets this order paid by the webhook, and can meanwhile place another one from the cart`);
        clean(k, 'no waiting');
    }),

    totals: part(async () => {
        onCleanup('coupons of the run', () => hyperionFixture('checkout-flow-fixture.php', '--remove'));
        hyperionFixture('checkout-flow-fixture.php', '--apply');
        const email = guestEmail('totals');
        // An address with two shipping methods on the sample data (flat rate and table rate).
        const j = await guestAtPayment('totals', { address: ADDRESSES.US });
        const method = pick(await mollieRows(j.page));
        if (!await choose(j, method, 'totals')) return;
        const total = () => j.page.evaluate(() => document.querySelector('[data-hyperion-place-order] button')?.textContent.replace(/\s+/g, ' ').trim() ?? '');
        const first = await total();
        if (await j.page.locator('coupon-form input[name="coupon_code"]').count() === 0) await j.page.locator('coupon-form button').first().click();
        await j.page.fill('coupon-form input[name="coupon_code"]', 'HYPFLOW60');
        await j.page.locator('coupon-form hc-button[variant="primary"] button').click();
        await j.page.waitForFunction(() => document.querySelector('coupon-form code') !== null, null, { timeout: 30000 }).catch(() => {});
        await c.quiet(j, 1500);
        const afterCoupon = await total();
        check('totals: the coupon changes the total with the method selected', afterCoupon !== first, `${first} -> ${afterCoupon}`);
        const other = j.page.locator('input[id^="hc-ship-"]:not(:checked):not([disabled])').first();
        if (await other.count() > 0) {
            await other.check();
            await c.quiet(j, 2000);
            check('totals: another shipping method changes the total again', await total() !== afterCoupon, `${afterCoupon} -> ${await total()}`);
        } else {
            skip('totals: another shipping method', 'the store offers one shipping method for this address');
        }
        const still = await j.page.locator(`#hc-pay-${method}`).isChecked().catch(() => false);
        check('totals: the method is still selected and Place Order usable after the changes', still && await c.gateOpens(j.page), `${method} ${still ? 'selected' : 'not selected'} ${await c.visibleErrors(j.page)}`);
        if (!still) await c.selectPayment(j, method);
        const shown = await total();
        if (!await payAtMollie(j, 'totals')) return;
        // expectPaid() compares what Mollie collected with the order total.
        const order = await expectPaid('totals', j, email, { method });
        if (order) check('totals: the order carries the coupon and the total the button showed', order.coupon === 'HYPFLOW60' && shown.replace(',', '.').includes(order.total.toFixed(2)), `coupon ${order.coupon}, shipping ${order.shipping}, total ${order.total}, button "${shown}"`);
    }),

    currency: part(async () => {
        const baseCurrency = configured('currency/options/base');
        const other = configured('currency/options/allow').split(',').find((code) => code !== '' && code !== baseCurrency);
        if (!other) return skip('every check', 'the store allows one currency only');
        const email = guestEmail('currency');
        const j = await guestAtPayment('currency', { currency: other });
        const rows = await mollieRows(j.page);
        const method = pick(rows);
        if (method === null) return skip('every check', `the module offers no method for a cart shown in ${other}`);
        if (!await choose(j, method, 'currency') || !await payAtMollie(j, 'currency')) return;
        // expectPaid() compares what Mollie collected with the total the module's currency setting names.
        const order = await expectPaid('currency', j, email, { method });
        if (!order) return;
        check(`currency: the order is in ${other}, the base currency is ${baseCurrency}`, order.currency === other && order.baseCurrency === baseCurrency && order.baseTotal !== order.total, `order ${order.total} ${order.currency}, base ${order.baseTotal} ${order.baseCurrency}`);
        note(`currency: with the module's "Use Base Currency" ${CHARGES_BASE ? 'on (its default)' : 'off'} Mollie collected ${CHARGES_BASE ? `${order.baseTotal} ${order.baseCurrency}` : `${order.total} ${order.currency}`} for an order shown as ${order.total} ${order.currency}`);
    }),

    virtual: part(async () => {
        const productPath = sql("select request_path from url_rewrite where entity_type = 'product' and redirect_type = 0 and metadata is null and entity_id = (select min(entity_id) from catalog_product_entity where type_id = 'virtual') order by url_rewrite_id limit 1");
        if (productPath === '') return skip('every check', 'the catalog has no virtual product');
        const email = guestEmail('virtual');
        const j = await journeyWithConsole();
        await c.addToCart(j, `/${productPath}`);
        await c.openCheckout(j);
        await c.fillEmail(j, email);
        await c.fillAddress(j, ADDRESSES.NL, 'billing');
        const method = pick(await mollieRows(j.page));
        if (!await choose(j, method, 'virtual') || !await payAtMollie(j, 'virtual')) return;
        const order = await expectPaid('virtual', j, email, { method, finalState: 'complete' });
        if (order) check('virtual: the order has no shipping', order.shipping === '', order.shipping);
        await j.close();

        withCustomer();
        const k = await journeyWithConsole();
        await c.signIn(k, CUSTOMER);
        await c.addToCart(k, `/${productPath}`);
        await c.openCheckout(k);
        const method2 = pick(await mollieRows(k.page));
        const before = orders(CUSTOMER.email).length;
        if (!await choose(k, method2, 'virtual, customer') || !await payAtMollie(k, 'virtual, customer')) return;
        await expectPaid('virtual, customer', k, CUSTOMER.email, { ordersBefore: before, method: method2, finalState: 'complete' });
    }),

    reload: part(async () => {
        const email = guestEmail('reload');
        const j = await guestAtPayment('reload');
        const method = pick(await mollieRows(j.page));
        if (!await choose(j, method, 'reload')) return;
        await j.page.reload({ waitUntil: 'load' });
        await j.page.waitForSelector('[data-hyperion-place-order] button', { timeout: 40000 });
        await c.quiet(j, 2000);
        const restored = await j.page.locator(`#hc-pay-${method}`).isChecked().catch(() => false);
        note(`reload: the method is ${restored ? 'still selected' : 'not selected'} after the reload`);
        if (!restored) await c.selectPayment(j, method);
        check('reload: Place Order is usable after the reload', await c.gateOpens(j.page), await c.visibleErrors(j.page));
        if (!await payAtMollie(j, 'reload')) return;
        await expectPaid('reload', j, email, { method });
    }),

    agreements: part(async () => {
        onCleanup('agreement of the run', removeAgreement);
        removeAgreement();
        sql(`insert into checkout_agreement (name, content, checkbox_text, is_active, is_html, mode) values ('${AGREEMENT}', 'Terms used by e2e/pw-compat-mollie.mjs. Safe to delete.', 'I agree to the e2e terms', 1, 0, 1)`);
        const id = sql(`select agreement_id from checkout_agreement where name = '${AGREEMENT}' order by agreement_id desc limit 1`);
        sql(`insert into checkout_agreement_store (agreement_id, store_id) values (${id}, 0)`);
        withConfig('checkout agreements on', { 'checkout/options/enable_agreements': '1' });
        const email = guestEmail('agreements');
        const j = await guestAtPayment('agreements');
        const method = pick(await mollieRows(j.page));
        const rows = await c.offeredRows(j.page);
        if (!check(`agreements: ${method} is offered`, method !== null && rows.includes(method), rows.join(', '))) return;
        await c.selectPayment(j, method);
        const box = j.page.locator(`#hc-agreement-${id}`);
        check('agreements: the box is shown and Place Order waits for it', await box.count() === 1 && !await c.gateOpens(j.page, 3000), await c.visibleErrors(j.page));
        await box.check();
        check('agreements: Place Order is usable once the box is ticked', await c.gateOpens(j.page), await c.visibleErrors(j.page));
        const mark = j.mark();
        if (!await payAtMollie(j, 'agreements')) return;
        const sent = j.bodiesSince(mark).find((b) => /payment-information/.test(b.url))?.body?.paymentMethod;
        check('agreements: the order request carries the method, the agreement and nothing else of the payment', sent?.method === method && String(sent?.extension_attributes?.agreement_ids ?? '') === String(id) && Object.keys(sent?.additional_data ?? {}).length === 0, JSON.stringify(sent ?? null));
        await expectPaid('agreements', j, email, { method });
    }),

    network: part(async () => {
        const isOrderPost = (request) => request.method() === 'POST' && /\/payment-information(\?|$)/.test(request.url());
        const matcher = /\/payment-information(\?|$)/;

        // The order request never reaches the store.
        const email = guestEmail('network');
        const j = await guestAtPayment('network');
        j.expectsFailedRequest = true;
        const method = pick(await mollieRows(j.page));
        if (!await choose(j, method, 'network')) return;
        let cut = 0;
        const refuse = (route) => (isOrderPost(route.request()) && cut++ === 0 ? route.abort('connectionreset') : route.fallback());
        await j.page.route(matcher, refuse);
        await placeOrder(j.page);
        const said = await j.page.waitForFunction(() => [...document.querySelectorAll('[data-error-banner], [role="alert"]')].some((e) => e.textContent.trim() !== ''), null, { timeout: 60000 }).then(() => true, () => false);
        await c.quiet(j, 1500);
        check('network: an order request that fails on the way leaves a message and no order', said && cut === 1 && orders(email).length === 0 && /\/checkout\/?(#.*)?$/.test(j.page.url()), `${shownUrl(j.page)}, ${orders(email).length} orders, ${(await c.visibleErrors(j.page)).slice(0, 120)}`);
        await j.page.unroute(matcher, refuse);
        check('network: Place Order is usable again', await c.gateOpens(j.page, 60000), await c.visibleErrors(j.page));
        if (await payAtMollie(j, 'network, again')) await expectPaid('network, again', j, email, { method });
        await j.close();

        // The store places the order and the answer is lost on its way back.
        const second = guestEmail('lost-answer');
        const k = await guestAtPayment('lost-answer');
        k.expectsFailedRequest = true;
        if (!await choose(k, method, 'lost answer')) return;
        let lost = 0;
        const lose = async (route) => {
            if (!isOrderPost(route.request()) || lost++ > 0) return route.fallback();
            await route.fetch({ timeout: 120000 });
            return route.abort('connectionreset');
        };
        await k.page.route(matcher, lose);
        await placeOrder(k.page);
        const away = await onMollie(k.page, 90000);
        check('lost answer: the shopper is sent to Mollie all the same, with one order', lost === 1 && away && orders(second).length === 1, `${shownUrl(k.page)}, ${orders(second).length} orders`);
        if (away && check('lost answer: the payment is made on Mollie\'s page', await toStatePage(k.page) && await answerMollie(k.page, 'paid'), shownUrl(k.page))) {
            await expectPaid('lost answer', k, second, { method });
        }
    }),

    settings: part(async () => {
        // The embedded card form is not built by this adapter: with it switched on, the card method must still pay.
        const restoreCard = withConfig('the embedded card form on', { 'payment/mollie_methods_creditcard/use_components': '1' });
        const j = await guestAtPayment('settings-card');
        const card = PREFIX + 'creditcard';
        if ((await mollieRows(j.page)).includes(card)) {
            if (await choose(j, card, 'embedded card form on')) {
                check('embedded card form on: no script of Mollie is loaded into the checkout', mollieRequests(j).length === 0, `${mollieRequests(j).length} requests`);
                await placeOrder(j.page);
                const away = await onMollie(j.page);
                check('embedded card form on: the order goes through without a card token and the shopper types the card on Mollie\'s page', away && /\/checkout\/credit-card/.test(j.page.url()), shownUrl(j.page));
                clean(j, 'embedded card form on');
            }
        } else {
            skip('embedded card form on', 'the test profile does not offer cards');
        }
        await j.close();
        restoreCard();

        // The rows follow the two settings the module has for them: its logos, and a text for a method paid later.
        const instructions = 'Please pay before we ship your order. <b>Name the order number.</b>';
        const restoreRows = withConfig('the logos off, instructions for bank transfer', {
            'payment/mollie_general/payment_images': '0',
            'payment/mollie_methods_banktransfer/instructions_style': 'info',
            'payment/mollie_methods_banktransfer/instructions': instructions,
        });
        const rowsOf = async (page) => {
            const rows = [];
            for (const code of await mollieRows(page)) rows.push({ code, ...await rowFacts(page, code) });
            return rows;
        };
        const r = await guestAtPayment('settings-rows');
        const shown = await rowsOf(r.page);
        check('logos switched off in the module: no row shows one', shown.length > 0 && shown.every((row) => row.name !== '' && row.logo === null), shown.filter((row) => row.logo !== null).map((row) => row.code).join(', '));
        const transfer = shown.find((row) => row.code === PREFIX + 'banktransfer');
        if (transfer) {
            check('instructions of a method: its row shows them as plain text, tied to the radio, and no other row does', transfer.described === instructions && shown.filter((row) => row.described !== '').length === 1, JSON.stringify(shown.filter((row) => row.described !== '')).slice(0, 300));
            await shot(r.page, 'instructions');
        } else {
            skip('instructions of a method', 'the test profile does not offer bank transfer');
        }
        clean(r, 'settings of the rows');
        await r.close();
        restoreRows();

        // The style decides whether the text is shown.
        const restoreStyle = withConfig('instructions for bank transfer, switched off', {
            'payment/mollie_methods_banktransfer/instructions_style': 'none',
            'payment/mollie_methods_banktransfer/instructions': instructions,
        });
        const n = await guestAtPayment('settings-none');
        const silent = await rowsOf(n.page);
        check('instructions switched off in the module: no row shows a text', silent.length > 0 && silent.every((row) => row.name !== '' && row.described === ''), JSON.stringify(silent.filter((row) => row.described !== '')).slice(0, 300));
        await n.close();
        restoreStyle();

        // The module can send the shopper to the checkout instead of the cart after a failed payment.
        const restoreTarget = withConfig('failed payments return to the checkout', { 'payment/mollie_general/redirect_when_transaction_fails_to': 'redirect_to_checkout_payment' });
        const email = guestEmail('settings-target');
        const k = await guestAtPayment('settings-target');
        const method = PREFIX + 'ideal';
        if (await choose(k, method, 'return to the checkout') && await payAtMollie(k, 'return to the checkout', 'failed')) {
            const mounted = await k.page.waitForSelector('[data-hyperion-place-order] button', { timeout: 40000 }).then(() => true, () => false);
            await c.quiet(k, 2000);
            const order = orders(email).at(-1);
            check('return to the checkout: the checkout opens with the cart given back, ready for another attempt', mounted && /\/checkout\/?(#.*)?$/.test(k.page.url()) && activeCartItems(order?.quoteId ?? 0) === 1,
                `${shownUrl(k.page)}, ${activeCartItems(order?.quoteId ?? 0)} items in the active cart`);
            const here = await pageMessages(k.page);
            check('return to the checkout: the module\'s message is shown in the checkout', /fail|declin|try again/i.test(here), here.slice(0, 160));
            const regions = here === '' ? [] : await announcedIn(k.page, here.split(' | ')[0]);
            check('return to the checkout: the message is written into exactly one live region', regions.length === 1, `${regions.length} regions: ${regions.join(', ')}`);
            await shot(k.page, 'return-to-checkout');
            clean(k, 'return to the checkout');
        }
        await k.close();
        restoreTarget();
    }),

    a11y: part(async () => {
        const j = await guestAtPayment('a11y');
        const rows = await mollieRows(j.page);
        const method = pick(rows);
        if (!check('a11y: a method of Mollie is offered', method !== null, (await c.offeredRows(j.page)).join(', '))) return;
        const group = await j.page.evaluate((prefix) => {
            const radios = [...document.querySelectorAll(`input[id^="hc-pay-${prefix}"]`)];
            return {
                names: radios.map((radio) => (radio.labels?.[0]?.textContent ?? radio.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim()),
                sameGroup: new Set(radios.map((radio) => radio.name)).size === 1,
                grouped: radios.every((radio) => radio.closest('fieldset, [role="radiogroup"], [role="group"]') !== null),
            };
        }, PREFIX);
        check('names: every row is a radio button with a name, all in one named group', group.names.length === rows.length && group.names.every((name) => name !== '') && group.sameGroup && group.grouped, JSON.stringify(group).slice(0, 300));
        // Keyboard only: Space selects, Tab reaches Place Order, Enter places the order.
        await j.page.focus(`#hc-pay-${method}`);
        await j.page.keyboard.press('Space');
        await c.quiet(j, 1500);
        const selected = await j.page.locator(`#hc-pay-${method}`).isChecked();
        const where = () => j.page.evaluate(() => {
            const e = document.activeElement;
            if (!e || e === document.body) return 'body';
            return e.closest('[data-hyperion-place-order]') ? 'place-order' : `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}`;
        });
        const walk = [];
        for (let i = 0; i < 25 && walk.at(-1) !== 'place-order'; i += 1) { await j.page.keyboard.press('Tab'); walk.push(await where()); }
        check('keyboard: Space selects the row and Tab reaches Place Order without a stop inside the row', selected && walk.at(-1) === 'place-order' && !walk.some((stop) => stop.startsWith('hc-payment-redirect')), walk.join(' > '));
        await c.gateOpens(j.page);
        await j.page.keyboard.press('Enter');
        check('keyboard: Enter on Place Order sends the shopper to Mollie', await onMollie(j.page), shownUrl(j.page));
        await j.close();

        const phone = await guestAtPayment('a11y-320', { journey: { viewport: { width: 320, height: 800 } } });
        if (!await choose(phone, method, '320 px')) return;
        const layout = await phone.page.evaluate((id) => {
            const label = document.querySelector(`label[for="${id}"]`);
            const box = label.getBoundingClientRect();
            return { page: document.documentElement.scrollWidth, left: Math.round(box.left), right: Math.round(box.right), clipped: label.scrollWidth > label.clientWidth + 1 };
        }, `hc-pay-${method}`);
        check('320 px: the page does not scroll sideways and the row fits', layout.page <= 320 && layout.left >= 0 && layout.right <= 320 && !layout.clipped, JSON.stringify(layout));
        await shot(phone.page, 'a11y-320');
        clean(phone, '320 px');
    }),
}, () => ({ webhooks: SELF ? 'sent by the script' : 'sent by Mollie', known: knownLimits }));
