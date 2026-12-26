<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatMollie\Test\Unit;

use PHPUnit\Framework\TestCase;

/**
 * The package manifest, the module declaration and the phrase catalogs agree with the code.
 */
class PackageTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../..';
    private const MODULE_NAME = 'Magentofullstackdev_HyperionCompatMollie';

    public function testThePackageTakesItsVersionFromTheTag(): void
    {
        $manifest = $this->manifest();

        self::assertArrayNotHasKey('version', $manifest);
        self::assertSame('magento2-module', $manifest['type']);
    }

    public function testThePackageRequiresBothModules(): void
    {
        $require = $this->manifest()['require'];

        // The patch releases of the line the upstream contract was read in.
        self::assertSame('~3.4.1', $require['mollie/magento2']);
        self::assertArrayHasKey('magentofullstackdev/module-hyperion-checkout', $require);
        // The observer names a class of Hyperion's core module: the package is required by name, with the
        // constraint of the checkout.
        self::assertSame(
            $require['magentofullstackdev/module-hyperion-checkout'],
            $require['magentofullstackdev/module-hyperion-core'] ?? null
        );
    }

    public function testThePackageRegistersAndAutoloadsTheModule(): void
    {
        $autoload = $this->manifest()['autoload'];

        self::assertSame(['registration.php'], $autoload['files']);
        self::assertSame(['Magentofullstackdev\\HyperionCompatMollie\\' => ''], $autoload['psr-4']);
        self::assertStringContainsString(
            "'" . self::MODULE_NAME . "'",
            (string)file_get_contents(self::MODULE_DIR . '/registration.php')
        );
    }

    public function testTheModuleLoadsAfterTheTwoItConnects(): void
    {
        $document = new \DOMDocument();
        self::assertTrue($document->load(self::MODULE_DIR . '/etc/module.xml'));
        $xpath = new \DOMXPath($document);
        $nodes = $xpath->query('/config/module[@name="' . self::MODULE_NAME . '"]/sequence/module/@name');
        self::assertInstanceOf(\DOMNodeList::class, $nodes);
        $sequence = [];
        foreach ($nodes as $node) {
            $sequence[] = $node->nodeValue;
        }

        self::assertSame(
            ['Magentofullstackdev_HyperionCore', 'Magentofullstackdev_HyperionCheckout', 'Mollie_Payment'],
            $sequence
        );
    }

    public function testTheCatalogsHaveTheSamePhrasesInTheSameOrder(): void
    {
        self::assertSame(array_keys($this->catalog('en_US')), array_keys($this->catalog('it_IT')));
    }

    /**
     * @return array<string, array{string}>
     */
    public static function catalogs(): array
    {
        return [
            'English' => ['en_US'],
            'Italian' => ['it_IT'],
        ];
    }

    /**
     * @param string $locale
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('catalogs')]
    public function testTheCatalogTranslatesEveryPhraseOfTheTemplates(string $locale): void
    {
        $catalog = $this->catalog($locale);
        foreach ($catalog as $source => $translation) {
            self::assertNotSame('', trim($translation), 'No translation for: ' . $source);
        }
        $phrases = $this->templatePhrases();

        self::assertNotEmpty($phrases);
        self::assertSame([], array_values(array_diff($phrases, array_keys($catalog))), 'Not in the catalog.');
        self::assertSame([], array_values(array_diff(array_keys($catalog), $phrases)), 'In no template.');
    }

    /**
     * The sources of every `__()` call in the templates.
     *
     * @return list<string>
     */
    private function templatePhrases(): array
    {
        $phrases = [];
        $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator(
            self::MODULE_DIR . '/view/frontend/templates',
            \FilesystemIterator::SKIP_DOTS
        ));
        foreach ($files as $file) {
            $template = (string)file_get_contents($file->getPathname());
            preg_match_all("/\b__\(\s*'((?:[^'\\\\]|\\\\.)*)'/", $template, $calls);
            self::assertSame(
                preg_match_all('/\b__\(/', $template),
                count($calls[1]),
                $file->getFilename() . ' has a phrase that is not a single-quoted text.'
            );
            array_push($phrases, ...array_map('stripslashes', $calls[1]));
        }

        return array_values(array_unique($phrases));
    }

    /**
     * @param string $locale
     * @return array<string, string> English source => translation
     */
    private function catalog(string $locale): array
    {
        $file = new \SplFileObject(self::MODULE_DIR . '/i18n/' . $locale . '.csv');
        $phrases = [];
        while (!$file->eof()) {
            $row = $file->fgetcsv(',', '"', '');
            if (!is_array($row) || $row === [null]) {
                continue;
            }
            self::assertCount(2, $row);
            self::assertArrayNotHasKey((string)$row[0], $phrases, 'Listed twice.');
            $phrases[(string)$row[0]] = (string)$row[1];
        }

        return $phrases;
    }

    /**
     * @return array<string, mixed>
     */
    private function manifest(): array
    {
        return json_decode(
            (string)file_get_contents(self::MODULE_DIR . '/composer.json'),
            true,
            512,
            JSON_THROW_ON_ERROR
        );
    }
}
