# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-28

First release. Works with Mollie's Magento module 3.4.1 and later 3.4 releases (verified with 3.4.1) and Hyperion 0.9.0-beta.11 or later.

### Added

- The payment methods `mollie_methods_*` of Mollie's module in the Hyperion checkout, as one redirect entry of Hyperion's public extension API: the shopper places the order and pays on Mollie's hosted page. Verified with Bancontact, bank transfer, cards, iDEAL, Pay by Bank and Satispay, for guests and signed-in customers, physical and virtual carts.
- Each payment row shows the logo of its method and, for bank transfer and Multibanco, the instructions of the store, as configured in Mollie's module.
- A failed, canceled or expired payment ends on the cart, or on the checkout when the module is configured so, with the cart restored and the module's message.
- An order whose answer never reaches the browser still sends the shopper to Mollie's page.
- Under the Hyperion theme, a waiting page in the store's design for a payment that is still open at the return, in place of the module's page, which needs RequireJS. Phrases in English and Italian.
- The module's stylesheet for its Luma payment rows is no longer loaded by the Hyperion checkout, nor on product pages under the Hyperion theme. A store view on another theme keeps the module's pages as they are.
- `scripts/check-public-api.mjs`, the gate that keeps the module on Hyperion's public API, and `e2e/pw-compat-mollie.mjs`, the live check against a Mollie test profile.

### Not included

- Mollie Components (the embedded card form), Apple Pay, the express buttons, saved payment methods and point of sale. See the README.
