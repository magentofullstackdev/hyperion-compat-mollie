<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Test\Unit\Etc;

use Magentofullstackdev\HyperionCheckout\Model\Payment\RendererPool;
use Magentofullstackdev\HyperionCompatMollie\Model\Hyperion\MethodOptions;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

/**
 * The renderer registration: one entry, and the method codes its pattern serves.
 */
class DiConfigTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../../..';

    public function testRegistersOneRedirectEntryForTheMethodFamily(): void
    {
        self::assertSame(
            [
                'mollie_methods' => [
                    'pattern' => 'mollie_methods_(?!(?:applepay|pointofsale|expresscomponents|paymentlink|reorder)$)'
                        . '[a-z0-9]+',
                    'type' => 'redirect',
                    'redirect_route' => 'mollie/checkout/redirect',
                    'options_provider' => MethodOptions::class,
                    'api_version' => '1',
                    'sort_order' => '100',
                ],
            ],
            $this->renderers()
        );
    }

    public function testConfiguresNothingButTheRendererPool(): void
    {
        $nodes = $this->xpath()->query('/config/*');
        self::assertInstanceOf(\DOMNodeList::class, $nodes);
        self::assertCount(1, $nodes);
        $type = $nodes->item(0);
        self::assertInstanceOf(\DOMElement::class, $type);
        self::assertSame('type', $type->nodeName);
        self::assertSame(RendererPool::class, $type->getAttribute('name'));
    }

    /**
     * @return array<string, array{string}>
     */
    public static function servedCodes(): array
    {
        return [
            'iDEAL' => ['mollie_methods_ideal'],
            'cards' => ['mollie_methods_creditcard'],
            'Bancontact' => ['mollie_methods_bancontact'],
            'bank transfer' => ['mollie_methods_banktransfer'],
            'Satispay' => ['mollie_methods_satispay'],
            'Pay by Bank' => ['mollie_methods_paybybank'],
            'a code with a digit' => ['mollie_methods_in3'],
            'a code that ends with digits' => ['mollie_methods_przelewy24'],
            'Google Pay' => ['mollie_methods_googlepay'],
            'PayPal' => ['mollie_methods_paypal'],
            'a code that only starts with an excluded name' => ['mollie_methods_applepaydirect'],
            'a code that only ends with an excluded name' => ['mollie_methods_xreorder'],
        ];
    }

    /**
     * @param string $code
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('servedCodes')]
    public function testThePatternServes(string $code): void
    {
        self::assertTrue($this->matchesWhole($code));
    }

    /**
     * @return array<string, array{string}>
     */
    public static function refusedCodes(): array
    {
        return [
            'Apple Pay' => ['mollie_methods_applepay'],
            'Point of Sale' => ['mollie_methods_pointofsale'],
            'Express Components' => ['mollie_methods_expresscomponents'],
            'payment link' => ['mollie_methods_paymentlink'],
            'reorder' => ['mollie_methods_reorder'],
            'the bare prefix' => ['mollie_methods_'],
            'a hyphen' => ['mollie_methods_ideal-x'],
            'an upper-case letter' => ['mollie_methods_Ideal'],
            'text before the prefix' => ['xmollie_methods_ideal'],
            'an excluded code and a space' => ['mollie_methods_applepay '],
            'an excluded code and a line break' => ["mollie_methods_applepay\n"],
            'a served code and a line break' => ["mollie_methods_ideal\n"],
            'an offline method' => ['checkmo'],
            'another provider' => ['stripe_payments'],
            'an empty code' => [''],
        ];
    }

    /**
     * @param string $code
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('refusedCodes')]
    public function testThePatternRefuses(string $code): void
    {
        self::assertFalse($this->matchesWhole($code));
    }

    public function testHyperionAcceptsTheEntryWithoutALogLine(): void
    {
        $lines = [];
        $pool = $this->pool($this->renderers(), $lines);
        $entry = $pool->getEntries()['mollie_methods'] ?? null;

        self::assertSame([], $lines);
        self::assertNotNull($entry);
        self::assertSame(RendererPool::TYPE_REDIRECT, $entry['type']);
        self::assertSame('mollie/checkout/redirect', $entry['redirect_route']);
        self::assertSame((string)RendererPool::API_MAJOR, $entry['api_version']);
        self::assertSame(100, $entry['sort_order']);
    }

    public function testHyperionMatchesTheSameCodes(): void
    {
        $lines = [];
        $pool = $this->pool($this->renderers(), $lines);

        foreach (self::servedCodes() as $case => [$code]) {
            self::assertTrue($pool->isSupported($code), $case);
        }
        foreach (self::refusedCodes() as $case => [$code]) {
            self::assertFalse($pool->isSupported($code), $case);
        }
    }

    /**
     * The two tests above are only worth something if the pool they build refuses a bad entry.
     */
    public function testHyperionRefusesAPatternTheBrowserCannotCompile(): void
    {
        $renderers = $this->renderers();
        $renderers['mollie_methods']['pattern'] = 'mollie_methods_[a-z0-9]++';
        $renderers['mollie_methods']['unknown'] = 'x';
        $lines = [];
        $pool = $this->pool($renderers, $lines);

        self::assertSame([], $pool->getEntries());
        self::assertCount(2, $lines);
        self::assertStringContainsString('the key "unknown" is not known', $lines[0]);
        self::assertStringContainsString('is not a regular expression both PCRE and the browser compile', $lines[1]);
    }

    /**
     * Hyperion anchors a pattern as `^(?:pattern)$`, the end being the very end of the code.
     *
     * @param string $code
     * @return bool
     */
    private function matchesWhole(string $code): bool
    {
        return preg_match('/^(?:' . $this->renderers()['mollie_methods']['pattern'] . ')\z/u', $code) === 1;
    }

    /**
     * The renderer pool with its own rules, and every line it logs.
     *
     * @param array<string, array<string, string>> $renderers
     * @param list<string> $lines
     * @return RendererPool
     */
    private function pool(array $renderers, array &$lines): RendererPool
    {
        if (!class_exists(RendererPool::class)) {
            self::markTestSkipped('The Hyperion checkout is not installed.');
        }
        $logger = $this->createStub(LoggerInterface::class);
        $logger->method('log')->willReturnCallback(
            static function (mixed $level, string|\Stringable $message) use (&$lines): void {
                $lines[] = (string)$message;
            }
        );
        $pool = $this->build(RendererPool::class, $logger, ['renderers' => $renderers]);
        self::assertInstanceOf(RendererPool::class, $pool);

        return $pool;
    }

    /**
     * An object of a Hyperion class: its Hyperion collaborators are real, everything else is a stub.
     *
     * @param class-string $class
     * @param LoggerInterface $logger
     * @param array<string, mixed> $arguments
     * @return object
     */
    private function build(string $class, LoggerInterface $logger, array $arguments = []): object
    {
        $parameters = (new \ReflectionClass($class))->getConstructor()?->getParameters() ?? [];
        foreach ($parameters as $parameter) {
            $type = $parameter->getType();
            if (isset($arguments[$parameter->getName()]) || !$type instanceof \ReflectionNamedType) {
                continue;
            }
            $name = $type->getName();
            if ($name === LoggerInterface::class) {
                $arguments[$parameter->getName()] = $logger;
            } elseif (class_exists($name) && str_starts_with($name, 'Magentofullstackdev\\')) {
                $arguments[$parameter->getName()] = $this->build($name, $logger);
            } elseif (interface_exists($name) || class_exists($name)) {
                $arguments[$parameter->getName()] = $this->createStub($name);
            }
        }

        return new $class(...$arguments);
    }

    /**
     * The entries of the pool, as text.
     *
     * @return array<string, array<string, string>>
     */
    private function renderers(): array
    {
        $xpath = $this->xpath();
        $keys = $xpath->query(sprintf(
            '/config/type[@name="%s"]/arguments/argument[@name="renderers"]/item/item',
            RendererPool::class
        ));
        self::assertInstanceOf(\DOMNodeList::class, $keys);
        $renderers = [];
        foreach ($keys as $key) {
            self::assertInstanceOf(\DOMElement::class, $key);
            $entry = $key->parentNode;
            self::assertInstanceOf(\DOMElement::class, $entry);
            $renderers[$entry->getAttribute('name')][$key->getAttribute('name')] = $key->textContent;
        }

        return $renderers;
    }

    /**
     * @return \DOMXPath
     */
    private function xpath(): \DOMXPath
    {
        $document = new \DOMDocument();
        self::assertTrue($document->load(self::MODULE_DIR . '/etc/frontend/di.xml'));

        return new \DOMXPath($document);
    }
}
