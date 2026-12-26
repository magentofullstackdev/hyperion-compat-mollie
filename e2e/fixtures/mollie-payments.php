<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
// Reads from Mollie what the store asked it to collect, for e2e/pw-compat-mollie.mjs. Runs inside php-fpm as www-data:
//   php /tmp/mollie-payments.php /var/www/html <ISO 8601 time>
//   php /tmp/mollie-payments.php /var/www/html --check     only the test mode check: {"mode": "test", "stores": n}
// Prints one JSON object: {"payments": [{id, status, method, amount, currency, description, order_id, created,
// webhook, checkout}, ...]} with every payment of the profile created at or after the time given, newest first (at
// most 250), or {"error": "..."}. `order_id` is the Magento order id the module stored in the payment's metadata,
// `webhook` says whether the payment was created with a webhook address, `checkout` is the address of Mollie's page
// while the payment can still be paid.
// The API key is read from the store's configuration; it is never printed and never leaves this process except in
// the request to api.mollie.com. Test mode only: Mollie's module decides the mode per store view, so every store
// view must be in test mode, whatever sets it (a row of any scope, env.php, config.php); a key that is not a test
// key is refused.
declare(strict_types=1);
$root = $argv[1] ?? '/var/www/html';
$since = (string) ($argv[2] ?? '');
require $root . '/app/bootstrap.php';
$bootstrap = \Magento\Framework\App\Bootstrap::create($root, $_SERVER);
$om = $bootstrap->getObjectManager();
$config = $om->get(\Magento\Framework\App\Config\ScopeConfigInterface::class);
$fail = static function (string $reason): void {
    echo json_encode(['error' => $reason]) . "\n";
    exit(1);
};
$notTest = [];
$stores = $om->get(\Magento\Store\Model\StoreManagerInterface::class)->getStores(true);
foreach ($stores as $store) {
    $mode = (string) $config->getValue(
        'payment/mollie_general/type',
        \Magento\Store\Model\ScopeInterface::SCOPE_STORE,
        $store->getCode()
    );
    if ($mode !== 'test') {
        $notTest[] = $store->getCode();
    }
}
if ($stores === [] || $notTest !== []) {
    $fail('not in Mollie test mode: store view ' . ($notTest === [] ? '(none found)' : implode(', ', $notTest)));
}
if ($since === '--check') {
    echo json_encode(['mode' => 'test', 'stores' => count($stores)]) . "\n";
    exit(0);
}
// The configuration reader decrypts this value itself (the module declares its backend model); a store that
// hands it over as stored is decrypted here.
$key = trim((string) $config->getValue('payment/mollie_general/apikey_test'));
if ($key !== '' && !preg_match('/^test_\w+$/', $key)) {
    $key = trim((string) $om->get(\Magento\Framework\Encryption\EncryptorInterface::class)->decrypt($key));
}
if (!preg_match('/^test_\w+$/', $key)) {
    $fail('no test API key in the configuration');
}
$handle = curl_init('https://api.mollie.com/v2/payments?limit=250');
curl_setopt_array($handle, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $key],
    CURLOPT_TIMEOUT => 30,
]);
$body = curl_exec($handle);
$status = (int) curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
if ($body === false || $status !== 200) {
    $fail('Mollie answered HTTP ' . $status);
}
$list = json_decode((string) $body, true);
$payments = [];
foreach ($list['_embedded']['payments'] ?? [] as $payment) {
    $created = (string) ($payment['createdAt'] ?? '');
    if ($since !== '' && strtotime($created) < strtotime($since)) {
        continue;
    }
    $metadata = is_array($payment['metadata'] ?? null) ? $payment['metadata'] : [];
    $payments[] = [
        'id' => (string) $payment['id'],
        'status' => (string) ($payment['status'] ?? ''),
        'method' => $payment['method'] ?? null,
        'amount' => (string) ($payment['amount']['value'] ?? ''),
        'currency' => (string) ($payment['amount']['currency'] ?? ''),
        'description' => (string) ($payment['description'] ?? ''),
        'order_id' => isset($metadata['order_id']) ? (string) $metadata['order_id'] : '',
        'created' => $created,
        'webhook' => ((string) ($payment['webhookUrl'] ?? '')) !== '',
        'checkout' => (string) ($payment['_links']['checkout']['href'] ?? ''),
    ];
}
echo json_encode(['payments' => $payments]) . "\n";
