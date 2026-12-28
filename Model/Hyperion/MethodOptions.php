<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Model\Hyperion;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Quote\Api\Data\CartInterface;
use Magento\Store\Model\ScopeInterface;
use Magentofullstackdev\HyperionCheckout\Api\PaymentMethodOptionsProviderInterface;

/**
 * What the row of a Mollie method shows besides its title, by the settings
 * Mollie's module has for the rows of its own checkout: the logo of the
 * method, a static file of that module, and the payment instructions of the
 * store. Everything is read from the configuration, Mollie is not asked.
 */
class MethodOptions implements PaymentMethodOptionsProviderInterface
{
    private const METHOD_PREFIX = 'mollie_methods_';

    private const PATH_LOGOS = 'payment/mollie_general/payment_images';
    private const LOGO = 'Mollie_Payment::images/methods/%s.svg';

    /** Two methods have these settings, the ones the shopper pays later: bank transfer and Multibanco. */
    private const PATH_INSTRUCTIONS = 'payment/%s/instructions';
    private const PATH_INSTRUCTIONS_STYLE = 'payment/%s/instructions_style';
    private const STYLE_NONE = 'none';

    /**
     * @param ScopeConfigInterface $scopeConfig
     */
    public function __construct(private readonly ScopeConfigInterface $scopeConfig)
    {
    }

    /**
     * @inheritDoc
     */
    public function getMethodOptions(CartInterface $quote, string $methodCode): array
    {
        $storeId = (int)$quote->getStoreId();
        $row = [];
        if ($this->scopeConfig->isSetFlag(self::PATH_LOGOS, ScopeInterface::SCOPE_STORE, $storeId)) {
            $row['logo'] = sprintf(self::LOGO, substr($methodCode, strlen(self::METHOD_PREFIX)));
        }
        $style = $this->getValue(self::PATH_INSTRUCTIONS_STYLE, $methodCode, $storeId);
        if ($style !== '' && $style !== self::STYLE_NONE) {
            $row['description'] = $this->getValue(self::PATH_INSTRUCTIONS, $methodCode, $storeId);
        }

        return $row;
    }

    /**
     * A setting of the method in the scope of the store, as trimmed text.
     *
     * @param string $path
     * @param string $methodCode
     * @param int $storeId
     * @return string
     */
    private function getValue(string $path, string $methodCode, int $storeId): string
    {
        return trim((string)$this->scopeConfig->getValue(
            sprintf($path, $methodCode),
            ScopeInterface::SCOPE_STORE,
            $storeId
        ));
    }
}
