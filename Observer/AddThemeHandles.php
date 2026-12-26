<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Observer;

use Magento\Framework\Event\Observer;
use Magento\Framework\Event\ObserverInterface;
use Magento\Framework\View\LayoutInterface;
use Magentofullstackdev\HyperionCore\Model\Design\ThemeScope;

/**
 * Adapts two pages of Mollie's module to the Hyperion theme, and to that theme only.
 *
 * A layout file named after a page is merged for every theme of the store. A store view on
 * another theme must keep Mollie's own waiting page and the stylesheet of its buttons, so the
 * instructions live in handles of this module, added here when the theme of the request is
 * Hyperion or a child of it.
 *
 * Observes `layout_load_before`, which the layout builder dispatches right before it loads
 * the handles: a handle added then joins the update after the page's own handles.
 */
class AddThemeHandles implements ObserverInterface
{
    /** Full action name of a page => the handle that adapts it. */
    public const HANDLES = [
        'catalog_product_view' => 'hyperion_compat_mollie_product',
        'mollie_checkout_processingwait' => 'hyperion_compat_mollie_wait',
    ];

    /**
     * @param ThemeScope $themeScope
     */
    public function __construct(private readonly ThemeScope $themeScope)
    {
    }

    /**
     * Add the handle of the page when its layout is about to load under the Hyperion theme.
     *
     * @param Observer $observer
     * @return void
     */
    public function execute(Observer $observer): void
    {
        $handle = self::HANDLES[(string) $observer->getData('full_action_name')] ?? null;
        $layout = $observer->getData('layout');
        if ($handle === null || !$layout instanceof LayoutInterface || !$this->themeScope->isHyperionActive()) {
            return;
        }

        $layout->getUpdate()->addHandle($handle);
    }
}
