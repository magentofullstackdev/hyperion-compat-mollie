# Upstream protocol

What this adapter relies on in Mollie's module, read from the installed code
of `mollie/magento2` 3.4.1 (with `mollie/mollie-api-php` 3.18.0) and checked
against running stores with a Mollie test profile in December 2026. These are
the points an update of Mollie's module can break: read them again before
raising the version constraint. `Test/Unit/UpstreamContractTest.php` asserts
the ones a file can show.

The adapter contains no code of Mollie's module. It uses the module's
storefront routes, one REST route, one block of its layout, the names of two
of its pages, its configuration paths and its logo files.

## Methods and flow

- One method code per payment method, `mollie_methods_<name>` (`etc/config.xml`
  of 3.4.1 declares 45 such groups; `mollie_methods_general` holds shared
  settings and is never active).
  The pool entry serves the family by pattern and leaves five codes out:
  `applepay` (the module offers it on every device and its Luma renderer
  hides it in browsers without Apple Pay, a check the redirect type cannot
  make), `pointofsale` (the shopper must choose a terminal before the order),
  `expresscomponents` (the express checkout component), `paymentlink` and
  `reorder` (admin only).
- Which of the active methods a cart can use is decided by the module: a
  plugin on Magento's payment method list asks Mollie's Methods API with the
  amount, the currency and the billing country
  (`payment/mollie_general/enable_methods_api`, on by default). The checkout
  renders what Magento lists, so the adapter has no filter of its own.
- The order request carries the method code and nothing else. The data the
  Luma renderers can add is optional for the family: without
  `selected_issuer` (KBC, gift cards) Mollie's page asks for it, and without
  `card_token` (the embedded card form,
  `payment/mollie_methods_creditcard/use_components`) the shopper types the
  card on Mollie's page.
- Placing the order creates no payment at Mollie. The module leaves the order
  in `pending_payment`; the payment is created by the redirect route below.
- The module adds its messages for the shopper through Magento's message
  manager (the `mage-messages` cookie), which the cart and the checkout of
  Hyperion show, and records them a second time for its Luma renderer
  (`checkoutConfig.payment.mollie.messages`), which is not used here.
- The title of a method (`payment/mollie_methods_<name>/title`) reaches the
  row through Magento's payment method list. The logo of a method is a static
  file of the module, `view/frontend/web/images/methods/<name>.svg`; the row
  names it by its file id (`Mollie_Payment::images/methods/<name>.svg`).
  Bank transfer and Multibanco have instructions, a plain text the module
  prints escaped, with its line breaks; the row shows it as its description,
  one paragraph without them.
- The pool entry opens the redirect route without a parameter; the route then
  finds the order in the session. It is therefore the right page also when the
  browser never got the answer of the order request.

## Routes

| Route | Use | What it does |
|---|---|---|
| `mollie/checkout/redirect` | the `redirect_route` of the pool entry, opened once the order exists, without a parameter | finds the order as the last order of the checkout session that waits for a payment, creates the payment at Mollie (Payments API) and redirects to Mollie's page. When Mollie refuses: a message, the cart given back, a redirect to the cart or to the checkout (the setting below) |
| `mollie/checkout/process` | Mollie's return address (`order_id`, `payment_token`) | reads the state of the payment at Mollie. Paid, authorized or pending (and open, for bank transfer and Pay by Bank): `checkout/onepage/success`. Open: the waiting page. Canceled, failed, expired: the cart given back, a message, a redirect to the cart or to the checkout. It never moves the order out of `pending_payment` (see below) |
| `mollie/checkout/processingwait/token/<token>` | the waiting page; the adapter replaces its template | the controller sets `status_url` and `redirect_url` on the layout block `mollie.processing.wait` |
| `POST /rest/<store>/V1/mollie/get-order/by-hash/<token>` | asked by the script of the waiting page | `[{ id, increment_id, created_at, grand_total, status }]`; `status` is `pending`, `processing`, `canceled` or `complete`, from the state Mollie reports at that moment |
| `mollie/checkout/processingwaitredirect/token/<token>` | where the waiting page ends, by itself or through its link | reads the payment once more: the success page, or the cart given back with a message |
| `mollie/checkout/webhook` (`id` = the payment id) | called by Mollie | asks Mollie for the state of that payment and updates its orders: paid means an invoice and `processing` (`complete` with nothing to ship), failed, canceled or expired means a canceled order |

The redirect route depends on the session cookie. The return route checks
the pair of order id and payment token, the two token routes carry the
encrypted order id.

## Who updates the order

Only a call of type `webhook`: Mollie's webhook, or the module's cron job
`mollie_process_pending_orders` (every 30 minutes while
`payment/mollie_general/enable_pending_order_cron` is on, for orders between
30 minutes and 10 days old that carry a payment id), which asks Mollie itself.

With `payment/mollie_general/process_transactions_in_the_queue` on (the
default) the webhook route and the return route do not process anything
themselves: each puts a message on the queue `mollie.transaction.processor`,
which Magento's cron consumer runner works off. The message of the webhook
updates the order; the message of the return route has the type `success`,
which leaves the state of the order alone. A store without cron therefore
keeps its paid orders in `pending_payment`. The cron job above does not use
the queue.

Mollie refuses to create a payment whose webhook address it cannot reach
("The webhook URL is invalid because it is unreachable from Mollie's point of
view"); the shopper is then back in the cart with that sentence. On a local
host set `payment/mollie_general/use_webhooks` to `disabled` (honored in test
mode only), or to `custom_url` with `custom_webhook_url` pointing at a tunnel.

## Configuration paths

| Path | Values | Relevance |
|---|---|---|
| `payment/mollie_general/enabled`, `type`, `apikey_test` | `1`, `test` or `live`, the key | the e2e script runs in test mode only |
| `payment/mollie_general/use_webhooks` | `enabled` (default), `custom_url`, `disabled` | see above |
| `payment/mollie_general/process_transactions_in_the_queue` | `1` (default), `0` | see above |
| `payment/mollie_general/enable_methods_api` | `1` (default), `0` | off: every active method is offered, also the ones the profile lacks |
| `payment/mollie_general/redirect_when_transaction_fails_to` | `redirect_to_cart` (default), `redirect_to_checkout_shipping`, `redirect_to_checkout_payment` | where a failed payment returns to; both pages show the message at once |
| `payment/mollie_general/payment_images` | `1` (default), `0` | the logo in every payment row |
| `payment/mollie_methods_banktransfer/instructions_style`, `instructions` (also `mollie_methods_multibanco`) | `none` (default), `plain`, `info`, `warning`, `success`; a text | the description of the row, unless the style is `none` |
| `payment/mollie_general/currency` | `1` (default): Mollie is asked for the base total in the base currency; `0`: the order total | the amount the e2e script expects |
| `payment/mollie_methods_creditcard/use_components` | `0` (default), `1` | on: the hosted card page still pays |

## What the module prints on a storefront without RequireJS

- `Mollie_Payment::css/styles.css` on the checkout and on product pages
  (styles of its Luma rows and buttons): removed in the handle of the
  Hyperion checkout, and on the product page under the Hyperion theme.
- The waiting page (`mollie_checkout_processingwait`), which polls with
  RequireJS: under the Hyperion theme its template is replaced. The module's
  page has no link; it waits for a minute and then opens its redirect route.
- Not adapted, all off or unreachable by default: the terminal waiting page
  (`mollie_checkout_pointofsale`), the Apple Pay buttons of the product page
  and the mini cart, the express components, the saved cards page of the
  customer account.
- The module's checkout config provider asks Mollie for the issuer lists of
  KBC and gift cards while those methods are active in the configuration; on
  a profile without them it writes Mollie's refusal (HTTP 403) into
  `var/log/mollie.log` on every checkout load. The checkout is not affected.
- Point of sale (`mollie_methods_pointofsale`) is active in the module's
  defaults and has no entry here, so Hyperion reports it as a hidden method
  until it is switched off.
- The module's Content Security Policy entries (`js.mollie.com` and others)
  serve its embedded forms. With this adapter the browser requests nothing
  from a Mollie host on the storefront: the shopper is redirected. The server
  still talks to Mollie while the checkout loads (the Methods API, the issuer
  lists above).
