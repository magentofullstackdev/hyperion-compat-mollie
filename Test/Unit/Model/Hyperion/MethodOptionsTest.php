<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Test\Unit\Model\Hyperion;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Quote\Api\Data\CartInterface;
use Magentofullstackdev\HyperionCompatMollie\Model\Hyperion\MethodOptions;
use PHPUnit\Framework\TestCase;

/**
 * The logo and the description of a row follow the settings of Mollie's module, per store view.
 */
class MethodOptionsTest extends TestCase
{
    private const STORE_ID = 3;
    private const TEXT = 'Please pay before we ship your order.';

    /**
     * @return array<string, array{string, string}>
     */
    public static function logos(): array
    {
        return [
            'iDEAL' => ['mollie_methods_ideal', 'Mollie_Payment::images/methods/ideal.svg'],
            'a name with digits' => ['mollie_methods_przelewy24', 'Mollie_Payment::images/methods/przelewy24.svg'],
        ];
    }

    /**
     * @param string $code
     * @param string $logo
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('logos')]
    public function testTheRowHasTheLogoOfItsMethod(string $code, string $logo): void
    {
        self::assertSame(['logo' => $logo], $this->row($code, ['payment/mollie_general/payment_images' => '1']));
    }

    public function testWithTheLogosSwitchedOffTheRowHasNone(): void
    {
        self::assertSame([], $this->row('mollie_methods_ideal', ['payment/mollie_general/payment_images' => '0']));
    }

    public function testTheRowOfAMethodPaidLaterHasTheInstructionsOfTheStore(): void
    {
        self::assertSame(['description' => self::TEXT], $this->row('mollie_methods_banktransfer', [
            'payment/mollie_methods_banktransfer/instructions_style' => 'info',
            'payment/mollie_methods_banktransfer/instructions' => "  " . self::TEXT . "\n",
            'payment/mollie_methods_multibanco/instructions' => 'Of another method.',
        ]));
    }

    /**
     * @return array<string, array{string|null}>
     */
    public static function stylesWithoutInstructions(): array
    {
        return [
            'switched off' => ['none'],
            'a method without the setting' => [null],
        ];
    }

    /**
     * @param string|null $style
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('stylesWithoutInstructions')]
    public function testInstructionsThatAreSwitchedOffAreNotShown(?string $style): void
    {
        self::assertSame([], $this->row('mollie_methods_banktransfer', [
            'payment/mollie_methods_banktransfer/instructions_style' => $style,
            'payment/mollie_methods_banktransfer/instructions' => self::TEXT,
        ]));
    }

    /**
     * The row of a method in a store with these settings.
     *
     * @param string $code
     * @param array<string, string|null> $settings
     * @return array<string, mixed>
     */
    private function row(string $code, array $settings): array
    {
        $read = static function (string $path, string $scope, int $storeId) use ($settings): ?string {
            self::assertSame(['store', self::STORE_ID], [$scope, $storeId], $path);

            return $settings[$path] ?? null;
        };
        $scopeConfig = $this->createStub(ScopeConfigInterface::class);
        $scopeConfig->method('getValue')->willReturnCallback($read);
        $scopeConfig->method('isSetFlag')->willReturnCallback(
            static fn (string $path, string $scope, int $storeId): bool => (bool)$read($path, $scope, $storeId)
        );
        $quote = $this->createStub(CartInterface::class);
        $quote->method('getStoreId')->willReturn((string)self::STORE_ID);

        return (new MethodOptions($scopeConfig))->getMethodOptions($quote, $code);
    }
}
