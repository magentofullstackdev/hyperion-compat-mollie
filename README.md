# Hyperion compatibility: Mollie

Makes Mollie's official Magento module ([`mollie/magento2`](https://github.com/mollie/magento2)) work in the checkout of [Hyperion](https://github.com/magentofullstackdev/hyperion), the Magento 2 storefront built on Tailwind, Lit and htmx.

Mollie's module ships its payment rows for the Luma checkout. Hyperion's checkout is a different application and hides every payment method nobody wrote a renderer for. This module registers Mollie's payment methods with Hyperion: the shopper selects one, places the order and pays on Mollie's hosted page.

It works with Mollie's module, it does not replace it: the payment, the order, the webhooks, refunds and the admin stay with Mollie's module. This project is independent and is not affiliated with, endorsed by or sponsored by Mollie.

## What it does

- One entry in Hyperion's payment renderer pool serves the whole family `mollie_methods_*` as a redirect method, through Hyperion's public extension API only. No rebuild of Hyperion, no plugin, no preference, no Mollie class named in PHP, no JavaScript in the checkout.
- 35 of the methods the module's admin lists are served this way and none of them needed code of its own: iDEAL, cards, Bancontact, bank transfer, PayPal, Klarna, Satispay and the others. Four are left out on purpose, see "Not in this release".
- Which methods a cart is offered is decided by Mollie's module, which asks Mollie for the amount, the currency and the billing country of the cart. The adapter adds no filter.
- Each row shows the title and the logo of its method and, for bank transfer and Multibanco, the payment instructions of the store, all as configured in Mollie's module. The logos are files of that module, served by the store.
- The browser requests nothing from Mollie while the shopper is in the checkout. The payment is created after the order, by the module's own route.
- A failed, canceled or expired payment brings the shopper back to the cart (or to the checkout, a setting of the module), with the cart restored and the module's message.
- The module's page that waits for a payment still open at the return is replaced under the Hyperion theme: the original polls with RequireJS, which the theme does not load. The replacement is a small page in the store's design with a status message, the same polling and, after ten seconds, a link to go on.
- The module's stylesheet for its Luma rows is no longer loaded by the Hyperion checkout, nor on product pages under the Hyperion theme.
- A store view on another theme, or with the Hyperion checkout switched off, keeps the pages of Mollie's module as they are.
- Guests and signed-in customers, physical and virtual carts.
- Phrases in English and Italian (`i18n/`) for the waiting page; the messages of a failed payment are the module's own.

## Requirements

| | |
|---|---|
| Hyperion | `0.9.0-beta.11` or later (`magentofullstackdev/module-hyperion-checkout`) |
| Mollie's module | `mollie/magento2` 3.4.1 or a later 3.4 release (verified with 3.4.1) |
| Platform | Magento Open Source 2.4.8 / 2.4.9, Mage-OS 3.6 / 4.x |
| PHP | 8.3, 8.4, 8.5 |

## Installation

| Package | Source |
|---|---|
| this module | Packagist |
| Mollie's module | Packagist |
| Hyperion | `https://repo.hyperionfront.dev` (see Hyperion's installation guide) |

With Hyperion and Mollie's module installed and working on their own:

```bash
composer require magentofullstackdev/module-hyperion-compat-mollie
bin/magento module:enable Magentofullstackdev_HyperionCompatMollie
bin/magento setup:upgrade
bin/magento setup:di:compile
bin/magento setup:static-content:deploy
bin/magento cache:flush
```

While Hyperion publishes beta releases only, a project whose `minimum-stability` is `stable` has to allow them (`composer config minimum-stability beta` and `composer config prefer-stable true`), as for Hyperion itself.

A project that resolves packages from `repo.magento.com` (Magento Open Source, Adobe Commerce) finds Mollie's module there too, in older releases only (up to 3.1.4 when this was written). Composer treats that repository as canonical and then ignores the releases on Packagist, so the 3.4 release cannot be resolved until the package is excluded from it in the project's `composer.json`:

```json
{
    "type": "composer",
    "url": "https://repo.magento.com/",
    "exclude": ["mollie/magento2"]
}
```

A Mage-OS project is not affected.

## Configuration of Mollie's module

The adapter has no settings and changes none of the module's. What matters on a Hyperion storefront:

| Setting (Stores > Configuration > Mollie) | What to know |
|---|---|
| Use webhooks | Required, as with the Luma checkout. The page the shopper returns to never updates the order: the order becomes "Processing" (or is canceled) when Mollie's webhook arrives. Mollie refuses to create a payment for a store it cannot reach, so a local environment needs a tunnel and a custom webhook URL, or, in test mode only, webhooks disabled. |
| Cron | With "Process transactions in the queue" on (the module's default) the webhook only queues the update; Magento's cron runs the consumer `mollie.transaction.processor`. Without cron a paid order stays in "Pending Payment". |
| Order Management > Fallback > Redirect user when redirect fails | Where a failed payment returns to, the cart (the default) or the checkout: on both the shopper finds the cart restored and reads the module's message at once. The two checkout targets open the same page. |
| Show Icons | On by default: every payment row shows the logo of its method. |
| Bank transfer and Multibanco > Instructions style, Instructions | The text is shown under the title of the row, as one paragraph of plain text. The style decides only whether it is shown ("No instructions" or any other): the colors of a message are not used. |
| Credit card > Use Mollie Components | Not supported in this release. With it on, the shopper still pays: the order is placed without a card token and the card is typed on Mollie's page. |
| Enable the methods API | Keep it on (the default). With it off every active method is offered, also the ones your Mollie profile lacks. |
| Payment Methods > Point Of Sale | Switch it off. The module ships it active and this adapter does not serve it, so Hyperion reports it as a hidden payment method (in its admin list and in the log) until you do. |

`bin/magento hyperion:checkout:payments` lists every payment method and whether a renderer serves it; the admin shows the hidden ones under Hyperion's checkout settings.

## What was verified

`e2e/pw-compat-mollie.mjs` runs these cases against a Mollie test profile, as a guest unless noted. Each successful case checks: one order, one payment at Mollie of the same amount and currency, the order waiting after the return and paid once the webhook is processed, the payment id on the order, one paid invoice, no request to a Mollie host before the order, no Content Security Policy violation, no page or console error on the store's pages.

| Case | Result |
|---|---|
| Each method the test profile offers: Bancontact, bank transfer, card (typed on Mollie's page), iDEAL, Pay by Bank, Satispay | paid |
| iDEAL, signed-in customer | paid, the order belongs to the customer |
| Payment failed, canceled or expired on Mollie's page | back on the cart with the cart restored and the module's message, announced once; the order canceled once the webhook is processed |
| A failed payment, then a second attempt in the same browser | a new order, paid; the first one stays canceled |
| The browser's Back button on Mollie's page | the checkout again, with the cart; nothing collected |
| "Previous page" on Mollie's page | the cart, the message, the order canceled |
| A payment still open at the return | the waiting page, which moves on to the success page by itself once Mollie reports the payment; its link is held back for ten seconds, and shown at once when the state cannot be read |
| Coupon and another shipping method after the method was selected | the new total is collected |
| A display currency other than the base currency | Mollie collects the base total in the base currency (the module's default) |
| Virtual cart, guest and signed-in customer | paid, order complete |
| Reload with the method selected | still selected, pays |
| Terms and conditions | Place Order waits for the box; the order carries the agreement |
| An order request that fails on the way | a message, no order; the next attempt pays |
| The order is placed and its answer never reaches the browser | the shopper is sent to Mollie's page all the same and pays; one order |
| A failed payment with the module set to return to the checkout | the checkout with the cart and the module's message, announced once |
| Logos and instructions of the rows, on and off | as configured, a logo is decoration for a screen reader, the instructions are the description of the row's radio button |
| "Use Mollie Components" enabled | no script of Mollie in the checkout, the card is typed on Mollie's page |
| Names of the rows, keyboard, 320 px viewport | pass |

Platforms of the run: Mage-OS 4.2 (PHP 8.5) and Magento Open Source 2.4.9 (PHP 8.4), Mollie's module 3.4.1.

The stores of the run are local hosts Mollie cannot reach. The script therefore switched the module's webhooks off for the run (the module's test mode option), sent the webhook request itself and ran the queue consumer: what the module does with a webhook is covered, its delivery by Mollie is not.

## Not in this release

- **Mollie Components** (the card form embedded in the checkout): cards are paid on Mollie's page.
- **Apple Pay**: not offered. The module lists it on every device and its Luma row hides itself where Apple Pay is missing; that needs a renderer of its own, as does the direct integration.
- **Express buttons** (Apple Pay on the product page and in the mini cart, the express components): they depend on RequireJS, which a Hyperion storefront does not load. Leave them off.
- **Saved payment methods** and the saved cards page of the customer account.
- **Point of sale**: the shopper has to choose a terminal before the order.
- **Methods the test profile lacked**: every other method runs through the same code path and was not each verified. Two notes from reading the module: Billie needs a company name in the billing address, which the Luma row checks before the order and this checkout does not, so a payment without it is left to Mollie to refuse; KBC and gift cards are placed without an issuer, which is then chosen on Mollie's page.
- **Payment links, orders created in the admin, Multishipping and the module's subscriptions add-on** are outside the Hyperion checkout or were not verified.

## Known limits

- A payment row has no issuer list: the bank or the gift card brand is chosen on Mollie's page.
- An order exists before the shopper pays. One that is abandoned on Mollie's page (the Back button, a closed browser) stays in "Pending Payment" until Mollie's webhook reports the payment as expired, as in the Luma checkout.
- "Continue without waiting" on the waiting page, while the payment is still open, ends as the module decides: the cart is given back with its "Transaction failed" message, as at the end of the minute the page waits by itself. A shopper who then completes the payment at the bank still gets that order paid by the webhook. The link is therefore shown only after ten seconds, or when the state of the payment cannot be read.
- Mollie's module sends the first request to its return address to the success page and any later request for the same payment to the cart. A browser that asks twice (a reload, or a first request it gave up on) leaves a shopper who paid on the cart page; the order is paid all the same. This is the module's behavior on any theme; it came up twice by itself in the test runs.

## How it works

[`docs/upstream-protocol.md`](docs/upstream-protocol.md) is the one page note on what the adapter relies on in Mollie's module: its routes, the block of its waiting page, its configuration paths. The adapter itself is one renderer entry (`etc/frontend/di.xml`), one class that reads the logo and the instructions of a row from the module's settings, one observer that adds two layout handles under the Hyperion theme, three layout files, one template with its script and stylesheet. Read it again when Mollie's module changes; `Test/Unit/UpstreamContractTest.php` checks the same points against the installed module.

## Development

The tests need neither a store nor a Mollie account:

```bash
node --test "scripts/*.test.mjs" "Test/Js/*.test.mjs"
node scripts/check-public-api.mjs --hyperion <hyperion>/app/code/Magentofullstackdev
```

`scripts/check-public-api.mjs` is the gate that keeps the module on Hyperion's public API: no plugin or preference on a Hyperion class, documented renderer keys and layout places only, every Hyperion class used is marked `@api`, the shipped script and any script written into a template stand alone. CI (`.github/workflows/ci.yml`) runs these, `composer validate --strict`, a check of the package archive, and PHPUnit, phpstan (level 5) and phpcs (Magento2) against Mage-OS 4.2 on PHP 8.3 to 8.5 and Mage-OS 3.6, with Hyperion installed. Mollie's module is installed on one of those legs, where the tests that read its routes, layouts and method codes run. CI places no order: the live check is the script below.

The live check needs a store with both modules, a Mollie test profile (it stops before the first order unless every store view is in test mode) and a checkout of the Hyperion repository for its e2e helpers:

```bash
HYPERION_E2E=<hyperion>/frontend/e2e node e2e/pw-compat-mollie.mjs https://<store> <install directory>
```

On a host Mollie can reach, add `--webhooks mollie` to wait for Mollie's own webhooks. The run signs a customer in: a store that protects the login with reCAPTCHA needs it relaxed for the run.

## License

MIT, see [LICENSE](LICENSE). Mollie's module has its own license; none of its code is part of this repository.

Author: Sergiu Ro, [ropot.dev](https://ropot.dev), <sergiu@ropot.dev>.
