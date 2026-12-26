<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Test\Unit\View;

use Magento\Framework\Escaper;
use Magento\Framework\View\Element\Template;
use PHPUnit\Framework\TestCase;

/**
 * The markup of the waiting page. The escaper marks what it was given, so the output shows
 * which of its methods each value went through.
 */
class ProcessingWaitTemplateTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../../..';
    private const TEMPLATE = self::MODULE_DIR . '/view/frontend/templates/checkout/processing-wait.phtml';
    private const STATUS_URL = '/rest/default/V1/mollie/get-order/by-hash/abc';
    private const REDIRECT_URL = 'https://shop.test/mollie/checkout/processingwaitredirect/token/abc/';

    public function testEscapesEachUrlForThePlaceItIsPrintedIn(): void
    {
        $html = $this->render(['status_url' => self::STATUS_URL, 'redirect_url' => self::REDIRECT_URL]);

        self::assertStringContainsString('data-status-url="{attr:' . self::STATUS_URL . '}"', $html);
        self::assertStringContainsString('data-redirect-url="{attr:' . self::REDIRECT_URL . '}"', $html);
        self::assertStringContainsString('href="{url:' . self::REDIRECT_URL . '}"', $html);
        // Nowhere else, so nowhere without an escaper.
        self::assertSame(1, substr_count($html, self::STATUS_URL));
        self::assertSame(2, substr_count($html, self::REDIRECT_URL));
    }

    public function testLoadsTheScriptAsAModule(): void
    {
        $html = $this->render(['status_url' => self::STATUS_URL, 'redirect_url' => self::REDIRECT_URL]);
        self::assertSame(1, preg_match('/<script type="module" src="\{url:static\/([^"]+)\}"><\/script>/', $html, $src));

        [$module, $file] = explode('::', $src[1]);
        self::assertSame('Magentofullstackdev_HyperionCompatMollie', $module);
        self::assertFileExists(self::MODULE_DIR . '/view/frontend/web/' . $file);
        self::assertSame(1, substr_count($html, '<script'), 'No inline script.');
    }

    public function testCarriesTheNamesTheScriptAndTheStatusNeed(): void
    {
        $html = $this->render(['status_url' => self::STATUS_URL, 'redirect_url' => self::REDIRECT_URL]);

        self::assertStringContainsString('data-hyperion-mollie-wait' . "\n", $html);
        self::assertStringContainsString('role="status"', $html);
        self::assertStringContainsString('{html:Continue without waiting}', $html);
    }

    public function testIsStyledByTheStylesheetOfTheModuleOnly(): void
    {
        $html = $this->render(['status_url' => self::STATUS_URL, 'redirect_url' => self::REDIRECT_URL]);
        $stylesheet = (string)file_get_contents(self::MODULE_DIR . '/view/frontend/web/css/processing-wait.css');

        self::assertSame(4, preg_match_all('/\bclass="([^"]*)"/', $html, $matches));
        foreach ($matches[1] as $classes) {
            // One class per element, of this module: a utility class of the theme's build exists only
            // while a template of the theme uses it.
            self::assertMatchesRegularExpression('/^hcm-wait(__[a-z]+)?$/', $classes);
            self::assertStringContainsString('.' . $classes . ' {', $stylesheet);
        }
    }

    public function testTheWayOutIsMarkedForTheScriptAndTheStylesheet(): void
    {
        $html = $this->render(['status_url' => self::STATUS_URL, 'redirect_url' => self::REDIRECT_URL]);
        $stylesheet = (string)file_get_contents(self::MODULE_DIR . '/view/frontend/web/css/processing-wait.css');
        $script = (string)file_get_contents(self::MODULE_DIR . '/view/frontend/web/js/processing-wait.js');

        self::assertMatchesRegularExpression(
            '/<p class="hcm-wait__continue" data-hyperion-mollie-wait-continue>\s*<a href="\{url:/',
            $html
        );
        self::assertStringContainsString("'[data-hyperion-mollie-wait-continue] a'", $script);
        // The link waits for its moment in the stylesheet, and the script can end the wait.
        self::assertMatchesRegularExpression(
            '/\.hcm-wait__continue \{[^}]*visibility: hidden;[^}]*animation: hcm-wait-show 0s linear 10s forwards;/',
            $stylesheet
        );
        self::assertStringContainsString('@keyframes hcm-wait-show', $stylesheet);
        self::assertStringContainsString("setAttribute('data-hyperion-mollie-wait-late', '')", $script);
        self::assertMatchesRegularExpression(
            '/\.hcm-wait\[data-hyperion-mollie-wait-late\] \.hcm-wait__continue \{[^}]*visibility: visible;/',
            $stylesheet
        );
    }

    public function testWithoutAStatusUrlTheWayOutIsStillPrinted(): void
    {
        $html = $this->render(['redirect_url' => self::REDIRECT_URL]);

        self::assertStringContainsString('data-status-url="{attr:}"', $html);
        self::assertStringContainsString('href="{url:' . self::REDIRECT_URL . '}"', $html);
    }

    /**
     * @return array<string, array{array<string, string|null>}>
     */
    public static function dataWithoutARedirectUrl(): array
    {
        return [
            'no data' => [[]],
            'an empty URL' => [['status_url' => self::STATUS_URL, 'redirect_url' => '']],
            'no URL' => [['status_url' => self::STATUS_URL, 'redirect_url' => null]],
        ];
    }

    /**
     * @param array<string, string|null> $data
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('dataWithoutARedirectUrl')]
    public function testWithoutARedirectUrlPrintsNothing(array $data): void
    {
        self::assertSame('', $this->render($data));
    }

    /**
     * @param array<string, string|null> $data
     * @return string
     */
    private function render(array $data): string
    {
        $block = $this->createStub(Template::class);
        $block->method('getData')->willReturnCallback(static fn (string $key): ?string => $data[$key] ?? null);
        $block->method('getViewFileUrl')->willReturnCallback(static fn (string $file): string => 'static/' . $file);
        $escaper = $this->createStub(Escaper::class);
        foreach (['escapeHtml' => 'html', 'escapeHtmlAttr' => 'attr', 'escapeUrl' => 'url'] as $method => $mark) {
            $escaper->method($method)->willReturnCallback(
                static fn (mixed $value): string => '{' . $mark . ':' . $value . '}'
            );
        }

        ob_start();
        try {
            (static function (Template $block, Escaper $escaper): void {
                include self::TEMPLATE;
            })($block, $escaper);
        } finally {
            $html = (string)ob_get_clean();
        }

        return $html;
    }
}
