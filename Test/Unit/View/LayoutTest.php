<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Test\Unit\View;

use PHPUnit\Framework\TestCase;

/**
 * The layout files change what they are meant to change, and nothing else.
 *
 * None of them carries the name of a page: a store view on another theme, or with the
 * Hyperion checkout switched off, keeps the pages of Mollie's module as they are. One file
 * is the handle of the Hyperion checkout, the other two are handles the module's observer
 * adds under the Hyperion theme.
 */
class LayoutTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../../..';
    private const LAYOUT_DIR = self::MODULE_DIR . '/view/frontend/layout/';

    public function testShipsNoOtherLayoutFile(): void
    {
        $files = array_map(
            static fn (\SplFileInfo $file): string => $file->getFilename(),
            array_values(iterator_to_array(new \FilesystemIterator(self::LAYOUT_DIR)))
        );
        sort($files);

        self::assertSame(
            ['hyperion_checkout_index.xml', 'hyperion_compat_mollie_product.xml', 'hyperion_compat_mollie_wait.xml'],
            $files
        );
    }

    /**
     * @return array<string, array{string}>
     */
    public static function pagesWithoutTheStylesheet(): array
    {
        return [
            'checkout' => ['hyperion_checkout_index'],
            'product page' => ['hyperion_compat_mollie_product'],
        ];
    }

    /**
     * @param string $handle
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('pagesWithoutTheStylesheet')]
    public function testOnlyRemovesTheStylesheetOfMolliesModule(string $handle): void
    {
        $layout = $this->xpath($handle);

        self::assertSame('Mollie_Payment::css/styles.css', $layout->evaluate('string(/page/head/remove/@src)'));
        self::assertSame(2.0, $layout->evaluate('count(/page//*)'), 'The head and one instruction.');
    }

    public function testTheWaitingPageKeepsTheBlockAndSwapsItsTemplate(): void
    {
        $layout = $this->xpath('hyperion_compat_mollie_wait');
        $template = $layout->evaluate(
            'string(/page/body/referenceBlock[@name="mollie.processing.wait"]/@template)'
        );

        self::assertSame(
            'Magentofullstackdev_HyperionCompatMollie::checkout/processing-wait.phtml',
            $template
        );
        self::assertFileExists(
            self::MODULE_DIR . '/view/frontend/templates/' . substr($template, (int)strpos($template, '::') + 2)
        );
        // A second declaration of the block would replace the one the controller sets the URLs on.
        self::assertSame(0.0, $layout->evaluate('count(//block)'));
    }

    public function testTheWaitingPageHasOneColumnNoBreadcrumbsAndIsNotIndexed(): void
    {
        $layout = $this->xpath('hyperion_compat_mollie_wait');

        self::assertSame('1column', $layout->evaluate('string(/page/@layout)'));
        self::assertSame(
            'true',
            $layout->evaluate('string(/page/body/referenceBlock[@name="breadcrumbs"]/@remove)')
        );
        self::assertSame('NOINDEX,NOFOLLOW', $layout->evaluate('string(/page/head/meta[@name="robots"]/@content)'));
    }

    public function testTheWaitingPageLoadsTheStylesheetOfTheModule(): void
    {
        $source = $this->xpath('hyperion_compat_mollie_wait')->evaluate('string(/page/head/css/@src)');

        self::assertSame('Magentofullstackdev_HyperionCompatMollie::css/processing-wait.css', $source);
        self::assertFileExists(self::MODULE_DIR . '/view/frontend/web/' . substr($source, (int)strpos($source, '::') + 2));
    }

    public function testEveryHandleOfTheObserverHasItsFile(): void
    {
        foreach (\Magentofullstackdev\HyperionCompatMollie\Observer\AddThemeHandles::HANDLES as $handle) {
            self::assertFileExists(self::LAYOUT_DIR . $handle . '.xml');
        }
    }

    public function testTheObserverIsRegisteredForTheStorefrontOnly(): void
    {
        $document = new \DOMDocument();
        self::assertTrue($document->load(self::MODULE_DIR . '/etc/frontend/events.xml'));
        $xpath = new \DOMXPath($document);

        self::assertSame(
            \Magentofullstackdev\HyperionCompatMollie\Observer\AddThemeHandles::class,
            $xpath->evaluate('string(/config/event[@name="layout_load_before"]/observer/@instance)')
        );
        self::assertSame(1.0, $xpath->evaluate('count(/config/event)'));
        self::assertFileDoesNotExist(self::MODULE_DIR . '/etc/events.xml');
    }

    /**
     * @param string $handle
     * @return \DOMXPath
     */
    private function xpath(string $handle): \DOMXPath
    {
        $document = new \DOMDocument();
        self::assertTrue($document->load(self::LAYOUT_DIR . $handle . '.xml'));

        return new \DOMXPath($document);
    }
}
