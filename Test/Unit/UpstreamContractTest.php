<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Test\Unit;

use Magento\Framework\Component\ComponentRegistrar;
use PHPUnit\Framework\TestCase;

/**
 * What the adapter relies on in Mollie's module, read from the installed copy.
 *
 * The adapter names routes, a block, a stylesheet and method codes of that module and no
 * class of it, so a release that renames one of them would break nothing at compile time.
 */
class UpstreamContractTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../..';

    private const EXCLUDED = [
        'mollie_methods_applepay',
        'mollie_methods_expresscomponents',
        'mollie_methods_paymentlink',
        'mollie_methods_pointofsale',
        'mollie_methods_reorder',
    ];

    /** The settings Mollie's methods share, stored like a method. */
    private const SHARED_SETTINGS = 'mollie_methods_general';

    /**
     * Every code the pool entry serves, the shared settings included. A release of Mollie's module that adds a
     * method fails here first: someone then decides whether the redirect entry may serve it.
     */
    private const SERVED = [
        'alma', 'bancomatpay', 'bancontact', 'banktransfer', 'belfius', 'billie', 'billink', 'bizum', 'blik',
        'creditcard', 'directdebit', 'eps', 'general', 'giftcard', 'googlepay', 'ideal', 'in3', 'kbc', 'klarna',
        'klarnapaylater', 'klarnapaynow', 'klarnasliceit', 'mbway', 'mobilepay', 'multibanco', 'mybank',
        'paybybank', 'payconiq', 'paypal', 'paysafecard', 'przelewy24', 'riverty', 'satispay', 'sofort', 'swish',
        'trustly', 'twint', 'vipps', 'voucher', 'wero',
    ];

    /** @var string */
    private string $upstream;

    protected function setUp(): void
    {
        $path = class_exists(ComponentRegistrar::class)
            ? (new ComponentRegistrar())->getPath(ComponentRegistrar::MODULE, 'Mollie_Payment')
            : null;
        $path ??= getcwd() . '/vendor/mollie/magento2';
        if (!is_file($path . '/etc/config.xml')) {
            self::markTestSkipped('Mollie\'s module (mollie/magento2) is not installed.');
        }
        $this->upstream = $path;
    }

    public function testEveryMethodCodeIsServedOrExcludedOnPurpose(): void
    {
        $pattern = $this->xpath(self::MODULE_DIR . '/etc/frontend/di.xml')
            ->evaluate('string(//item[@name="mollie_methods"]/item[@name="pattern"])');
        $refused = [];
        $served = [];
        foreach ($this->methodCodes() as $code) {
            if (preg_match('/^(?:' . $pattern . ')\z/u', $code) === 1) {
                $served[] = $code;
            } else {
                $refused[] = $code;
            }
        }
        sort($refused);
        sort($served);

        // Both ways: no other code is refused, and every excluded one still exists.
        self::assertSame(self::EXCLUDED, $refused);
        self::assertSame(
            array_map(static fn (string $name): string => 'mollie_methods_' . $name, self::SERVED),
            $served
        );
    }

    public function testTheSharedSettingsAreNotAMethodAShopperIsOffered(): void
    {
        // The pattern accepts this code too, which is harmless as long as nothing activates it.
        self::assertContains(self::SHARED_SETTINGS, $this->methodCodes());
        self::assertSame(
            0.0,
            $this->xpath($this->upstream . '/etc/config.xml')
                ->evaluate('count(/config/default/payment/' . self::SHARED_SETTINGS . '/active)')
        );
    }

    public function testEveryMethodAShopperIsOfferedHasALogo(): void
    {
        $defaults = $this->xpath($this->upstream . '/etc/config.xml');
        $images = $this->upstream . '/view/frontend/web/images/methods/';
        $checked = 0;
        foreach (self::SERVED as $name) {
            // What no setting can switch on (a retired method, the shared settings) needs none.
            if (!is_file($this->upstream . '/etc/adminhtml/methods/' . $name . '.xml')) {
                continue;
            }
            self::assertFileExists($images . $name . '.svg');
            ++$checked;
        }

        self::assertSame(35, $checked);
        self::assertSame('1', $defaults->evaluate('string(/config/default/payment/mollie_general/payment_images)'));
    }

    public function testTheInstructionsOfAMethodAreSettingsOfMolliesModule(): void
    {
        $defaults = $this->xpath($this->upstream . '/etc/config.xml');
        $methods = [];
        $nodes = $defaults->query('/config/default/payment/*[instructions_style]');
        self::assertInstanceOf(\DOMNodeList::class, $nodes);
        foreach ($nodes as $node) {
            $methods[] = $node->nodeName;
            self::assertSame('none', $defaults->evaluate('string(instructions_style)', $node));
            self::assertSame(1.0, $defaults->evaluate('count(instructions)', $node));
        }

        self::assertSame(['mollie_methods_banktransfer', 'mollie_methods_multibanco'], $methods);
    }

    public function testTheRedirectRouteExists(): void
    {
        self::assertSame(
            'mollie',
            $this->xpath($this->upstream . '/etc/frontend/routes.xml')
                ->evaluate('string(/config/router[@id="standard"]/route[module/@name="Mollie_Payment"]/@frontName)')
        );
        self::assertFileExists($this->upstream . '/Controller/Checkout/ProcessingWaitRedirect.php');
    }

    public function testTheRedirectRouteFindsTheOrderInTheSessionWithoutAPaymentToken(): void
    {
        // The pool entry opens the route without a parameter: the checkout does not know the module's token.
        $controller = $this->source('Controller/Checkout/Redirect.php');

        self::assertStringContainsString("getParam('paymentToken')", $controller);
        self::assertStringContainsString('$this->orderAwaitingPaymentFromSession->execute()', $controller);
    }

    public function testTheWaitingPageHasTheBlockTheAdapterReferences(): void
    {
        $layout = $this->xpath($this->upstream . '/view/frontend/layout/mollie_checkout_processingwait.xml');

        self::assertSame(1.0, $layout->evaluate('count(//block[@name="mollie.processing.wait"])'));
    }

    public function testTheWaitingPageControllerSetsBothUrlsOnTheBlock(): void
    {
        $controller = $this->source('Controller/Checkout/ProcessingWait.php');

        self::assertStringContainsString("getBlock('mollie.processing.wait')", $controller);
        self::assertMatchesRegularExpression('/setData\(\s*\'status_url\'/', $controller);
        self::assertMatchesRegularExpression('/setData\(\s*\'redirect_url\'/', $controller);
        self::assertStringContainsString("/V1/mollie/get-order/by-hash/'", $controller);
        self::assertStringContainsString("'mollie/checkout/processingwaitredirect'", $controller);
    }

    public function testTheStatusRouteAnswersAnAnonymousPost(): void
    {
        $routes = $this->xpath($this->upstream . '/etc/webapi.xml');

        self::assertSame(1.0, $routes->evaluate(
            'count(/routes/route[@url="/V1/mollie/get-order/by-hash/:hash" and @method="POST"]'
            . '[resources/resource/@ref="anonymous"])'
        ));
    }

    public function testTheStateThatIsNotFinalIsStillCalledPending(): void
    {
        self::assertStringContainsString("return 'pending';", $this->source('Webapi/GetCustomerOrder.php'));
    }

    public function testTheStatusRouteAnswersAListWhoseFirstEntryHasTheStatus(): void
    {
        // The script of the waiting page reads answer[0].status: another shape would make every wait last a minute.
        self::assertMatchesRegularExpression(
            '/return \[\s*\[[^\]]*\'status\' =>[^\]]*\],\s*\];/',
            $this->source('Webapi/GetCustomerOrder.php')
        );
    }

    /**
     * The page of Mollie's module that links the stylesheet, and the handle of this module that removes it there.
     *
     * @return array<string, array{string, string}>
     */
    public static function layoutsWithTheStylesheet(): array
    {
        return [
            'checkout' => ['checkout_index_index', 'hyperion_checkout_index'],
            'product page' => ['catalog_product_view', 'hyperion_compat_mollie_product'],
        ];
    }

    /**
     * @param string $page
     * @param string $handle
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('layoutsWithTheStylesheet')]
    public function testTheStylesheetTheAdapterRemovesIsStillAdded(string $page, string $handle): void
    {
        $directory = '/view/frontend/layout/';
        $removed = $this->xpath(self::MODULE_DIR . $directory . $handle . '.xml')
            ->evaluate('string(/page/head/remove/@src)');

        self::assertNotSame('', $removed);
        self::assertSame(
            1.0,
            $this->xpath($this->upstream . $directory . $page . '.xml')
                ->evaluate('count(/page/head/css[@src="' . $removed . '"])')
        );
    }

    public function testThePagesTheObserverAdaptsAreTheOnesOfMolliesModule(): void
    {
        $pages = array_keys(\Magentofullstackdev\HyperionCompatMollie\Observer\AddThemeHandles::HANDLES);

        // The waiting page is named after the module's route, controller and action.
        self::assertContains('mollie_checkout_processingwait', $pages);
        self::assertFileExists($this->upstream . '/view/frontend/layout/mollie_checkout_processingwait.xml');
        self::assertFileExists($this->upstream . '/Controller/Checkout/ProcessingWait.php');
    }

    /**
     * The payment method codes the module declares defaults for.
     *
     * @return list<string>
     */
    private function methodCodes(): array
    {
        $nodes = $this->xpath($this->upstream . '/etc/config.xml')
            ->query('/config/default/payment/*[starts-with(name(), "mollie_methods_")]');
        self::assertInstanceOf(\DOMNodeList::class, $nodes);
        $codes = [];
        foreach ($nodes as $node) {
            $codes[] = (string)$node->nodeName;
        }

        return $codes;
    }

    /**
     * @param string $file
     * @return string
     */
    private function source(string $file): string
    {
        self::assertFileExists($this->upstream . '/' . $file);

        return (string)file_get_contents($this->upstream . '/' . $file);
    }

    /**
     * @param string $file
     * @return \DOMXPath
     */
    private function xpath(string $file): \DOMXPath
    {
        self::assertFileExists($file);
        $document = new \DOMDocument();
        self::assertTrue($document->load($file));

        return new \DOMXPath($document);
    }
}
