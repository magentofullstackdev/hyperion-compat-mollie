<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Test\Unit\Observer;

use Magento\Framework\Event\Observer;
use Magento\Framework\View\Layout\ProcessorInterface;
use Magento\Framework\View\LayoutInterface;
use Magentofullstackdev\HyperionCompatMollie\Observer\AddThemeHandles;
use Magentofullstackdev\HyperionCore\Model\Design\ThemeScope;
use PHPUnit\Framework\TestCase;

/**
 * The pages of Mollie's module are adapted under the Hyperion theme, and only there.
 */
class AddThemeHandlesTest extends TestCase
{
    /**
     * @return array<string, array{string, string}>
     */
    public static function adaptedPages(): array
    {
        return [
            'product page' => ['catalog_product_view', 'hyperion_compat_mollie_product'],
            'waiting page' => ['mollie_checkout_processingwait', 'hyperion_compat_mollie_wait'],
        ];
    }

    /**
     * @param string $action
     * @param string $handle
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('adaptedPages')]
    public function testAddsTheHandleOfThePageUnderTheHyperionTheme(string $action, string $handle): void
    {
        self::assertSame([$handle], $this->handlesAdded($action, true));
    }

    /**
     * @param string $action
     * @param string $handle
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('adaptedPages')]
    public function testAddsNothingUnderAnotherTheme(string $action, string $handle): void
    {
        self::assertNotSame('', $handle);
        self::assertSame([], $this->handlesAdded($action, false));
    }

    public function testAddsNothingToAnyOtherPage(): void
    {
        foreach (['checkout_index_index', 'cms_index_index', 'mollie_checkout_pointofsale', ''] as $action) {
            self::assertSame([], $this->handlesAdded($action, true), $action);
        }
    }

    public function testTheThemeIsNotAskedForAnotherPage(): void
    {
        $themeScope = $this->createMock(ThemeScope::class);
        $themeScope->expects(self::never())->method('isHyperionActive');

        (new AddThemeHandles($themeScope))->execute(
            new Observer(['full_action_name' => 'cms_index_index', 'layout' => $this->createStub(LayoutInterface::class)])
        );
    }

    public function testAnEventWithoutALayoutIsLeftAlone(): void
    {
        $themeScope = $this->createStub(ThemeScope::class);
        $themeScope->method('isHyperionActive')->willReturn(true);

        (new AddThemeHandles($themeScope))->execute(new Observer(['full_action_name' => 'catalog_product_view']));

        // Reaching this line is the proof: nothing was called on a layout that is not there.
        self::assertCount(2, AddThemeHandles::HANDLES);
    }

    /**
     * @param string $action
     * @param bool $hyperionTheme
     * @return string[]
     */
    private function handlesAdded(string $action, bool $hyperionTheme): array
    {
        $added = [];
        $update = $this->createStub(ProcessorInterface::class);
        $update->method('addHandle')->willReturnCallback(
            static function ($handle) use (&$added, $update) {
                $added[] = $handle;

                return $update;
            }
        );
        $layout = $this->createStub(LayoutInterface::class);
        $layout->method('getUpdate')->willReturn($update);
        $themeScope = $this->createStub(ThemeScope::class);
        $themeScope->method('isHyperionActive')->willReturn($hyperionTheme);

        (new AddThemeHandles($themeScope))->execute(new Observer(['full_action_name' => $action, 'layout' => $layout]));

        return $added;
    }
}
