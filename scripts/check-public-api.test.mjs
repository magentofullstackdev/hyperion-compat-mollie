// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

/**
 * The checker is only worth its place in CI if each of its checks fails on a
 * violation. Every test plants one in a throwaway copy of this module and
 * expects it found; the first one expects the unchanged copy to pass.
 *
 * Run: node --test scripts/check-public-api.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkApiMarkers, checkScripts, checkXml, shippedScripts } from './check-public-api.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = join(ROOT, 'scripts', 'check-public-api.mjs');
const SCRIPT = 'view/frontend/web/js/processing-wait.js';
const POOL_CONFIG = 'etc/frontend/di.xml';
const scratch = mkdtempSync(join(tmpdir(), 'compat-check-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A Hyperion tree with the public classes the module names and one internal class. */
const HYPERION = {
    'HyperionCheckout/registration.php': "<?php\n// Magentofullstackdev_HyperionCheckout\n",
    'HyperionCheckout/Api/PaymentMethodOptionsProviderInterface.php': "<?php\n/**\n * The rows of a family.\n *\n * @api\n */\ninterface PaymentMethodOptionsProviderInterface {}\n",
    // As Hyperion ships it: the class is internal, the arguments a di.xml gives its constructor are public.
    'HyperionCheckout/Model/Payment/RendererPool.php': "<?php\n/**\n * The pool.\n *\n * @internal\n */\nclass RendererPool\n{\n"
        + '    /**\n     * @api\n     * @param array $renderers\n     */\n    public function __construct(private readonly array $renderers = []) {}\n}\n',
    'HyperionCheckout/Model/Internal.php': "<?php\n/**\n * Internal.\n */\nclass Internal {}\n",
    'HyperionCore/registration.php': "<?php\n// Magentofullstackdev_HyperionCore\n",
    'HyperionCore/Model/Design/ThemeScope.php': "<?php\n/**\n * The theme of the request.\n *\n * @api\n */\nclass ThemeScope {}\n",
};
const TEMPLATE = 'view/frontend/templates/checkout/processing-wait.phtml';
const LAYOUT = 'view/frontend/layout/hyperion_checkout_index.xml';

let counter = 0;

function write(root, files) {
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
    }
}

/** A copy of the files this module ships, with `files` written over it, next to the small Hyperion tree. */
function plant(files = {}) {
    const root = join(scratch, `case-${counter += 1}`);
    const module = join(root, 'module');
    const hyperion = join(root, 'hyperion');
    for (const path of ['registration.php', 'etc', 'i18n', 'view', 'Model', 'Observer', 'Test']) {
        // dereference: in a checkout whose directories are links, a copy of the link would let a test write into the module itself.
        if (existsSync(join(ROOT, path))) cpSync(join(ROOT, path), join(module, path), { recursive: true, dereference: true });
    }
    write(module, files);
    write(hyperion, HYPERION);
    return { module, hyperion };
}

function shipped(path) {
    return readFileSync(join(ROOT, path), 'utf8');
}

/** The shipped pool configuration with one more key in its entry. */
function withEntryKey(item) {
    const source = shipped(POOL_CONFIG);
    const planted = source.replace(/<item name="type"/, `${item}\n                    <item name="type"`);
    assert.notEqual(planted, source);
    return { [POOL_CONFIG]: planted };
}

function run(module, hyperion) {
    return spawnSync(process.execPath, [CHECKER, '--root', module, '--hyperion', hyperion], { encoding: 'utf8' });
}

test('the module as shipped passes every check', () => {
    const { module, hyperion } = plant();
    assert.deepEqual(shippedScripts(module), [SCRIPT]);
    assert.deepEqual(checkScripts(module), []);
    assert.deepEqual(checkXml(module), []);
    assert.deepEqual(checkApiMarkers(module, hyperion), []);
});

test('the command says what it read and exits 0 on the module as shipped', () => {
    const { module, hyperion } = plant();
    const { status, stdout } = run(module, hyperion);
    assert.equal(status, 0, stdout);
    assert.match(stdout, /no frontend\/ directory: XML, PHP and shipped scripts only/);
    assert.match(stdout, /every shipped script and inline script stands alone \(1 scripts and 1 templates read\)/);
    assert.match(stdout, /@api \([1-9]\d* PHP and [1-9]\d* XML files read\)/);
    assert.match(stdout, /Hyperion classes used: .*PaymentMethodOptionsProviderInterface, .*RendererPool, .*ThemeScope/);
});

test('the command exits 1 and names the place of a violation', () => {
    const { module, hyperion } = plant({ [SCRIPT]: "import './other.js';\n" });
    const { status, stdout } = run(module, hyperion);
    assert.equal(status, 1);
    assert.match(stdout, /FAIL {2}scripts/);
    assert.match(stdout, /processing-wait\.js:1: an import declaration/);
});

test('the command refuses an argument it does not know', () => {
    assert.equal(spawnSync(process.execPath, [CHECKER, '--hyperoin', 'x']).status, 2);
});

const LOADS = {
    'an import for its effect': "import './other.js';",
    'a named import': "import { x } from '@magentofullstackdev/hyperion-checkout/extension-api';",
    'a default import': 'import x from "./other.js";',
    'a namespace import': "import * as x from './other.js';",
    'a default and a named import over several lines': "import x, {\n    y,\n} from './other.js';",
    'a minified import': 'import{x}from"./other.js";',
    'an export from another module': "export { x } from './other.js';",
    'an export of everything of another module': "export * from './other.js';",
    'a dynamic import': "const x = await import('./other.js');",
    'a dynamic import of a computed path': 'import (path).then(run);',
    'a require call': "const x = require('jquery');",
    'a RequireJS call': "window.require(['jquery'], run);",
    'an AMD module': "define(['jquery'], run);",
};
for (const [title, line] of Object.entries(LOADS)) {
    test(`${title} in a shipped script is found`, () => {
        const { module } = plant({ [SCRIPT]: `${shipped(SCRIPT)}\n${line}\n` });
        const problems = checkScripts(module);
        assert.equal(problems.length, 1, problems.join('\n'));
        assert.match(problems[0], /must stand alone/);
    });
}

test('a second script, and one of another area, are read too', () => {
    const { module } = plant({
        'view/frontend/web/js/deep/other.js': "import '../processing-wait.js';\n",
        'view/base/web/other.mjs': "import '../processing-wait.js';\n",
    });
    assert.equal(checkScripts(module).length, 2);
});

test('the word import in a sentence, import.meta and a local export are not violations', () => {
    const { module } = plant({
        [SCRIPT]: "// No import and no build step: the module's file is served as written.\n"
            + "export const url = import.meta.url;\nconst from = 'x';\nexport { from };\n",
    });
    assert.deepEqual(checkScripts(module), []);
});

for (const identifier of ['checkoutConfig', 'getStore', 'flowActions', 'firstParty']) {
    test(`the identifier ${identifier} in a shipped script is found`, () => {
        const { module } = plant({ [SCRIPT]: `const value = window.${identifier};\n` });
        const problems = checkScripts(module);
        assert.equal(problems.length, 1);
        assert.match(problems[0], new RegExp(identifier));
    });
}

test('a package source directory is refused, because its imports would go unseen', () => {
    const { module, hyperion } = plant({ 'frontend/src/index.js': "import 'x';\n" });
    assert.match(checkScripts(module)[0], /^frontend\/:/);
    assert.doesNotMatch(run(module, hyperion).stdout, /no frontend\/ directory/);
});

for (const [title, name] of [
    ['a plugin on a Hyperion class', 'Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool'],
    ['a plugin on a Hyperion class with a leading backslash', '\\Magentofullstackdev\\HyperionCheckout\\Model\\Internal'],
]) {
    test(`${title} is found`, () => {
        const { module } = plant({
            'etc/di.xml': `<config><type name="${name}"><plugin name="mine" type="Vendor\\Module\\Plugin\\Pool"/></type></config>\n`,
        });
        const problems = checkXml(module);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /a plugin on the Hyperion class Magentofullstackdev/);
    });
}

test('a plugin on another class next to a Hyperion type is not a violation', () => {
    const { module } = plant({
        'etc/di.xml': '<config><type name="Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool"/>'
            + '<type name="Vendor\\Module\\Thing"><plugin name="mine" type="Vendor\\Module\\Plugin"/></type></config>\n',
    });
    assert.deepEqual(checkXml(module), []);
});

test('a plugin implemented by a Hyperion class is found', () => {
    const { module } = plant({
        'etc/di.xml': '<config><type name="Vendor\\Module\\Thing">'
            + '<plugin name="mine" type="Magentofullstackdev\\HyperionCheckout\\Model\\Internal"/></type></config>\n',
    });
    assert.match(checkXml(module)[0], /implemented by a Hyperion class/);
});

test('a preference for a Hyperion class is found', () => {
    const { module } = plant({
        'etc/di.xml': '<config><preference for="Magentofullstackdev\\HyperionCheckout\\Model\\Internal" type="Vendor\\Module\\Mine"/></config>\n',
    });
    const problems = checkXml(module);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /preference/);
});

test('a preference inside an XML comment is not a violation', () => {
    const { module } = plant({
        'etc/di.xml': '<config><!-- <preference for="Magentofullstackdev\\HyperionCheckout\\Model\\Internal" type="X"/> --></config>\n',
    });
    assert.deepEqual(checkXml(module), []);
});

for (const key of ['internal', 'builtin', 'firstParty']) {
    test(`a pool entry with the reserved key ${key} is found`, () => {
        const { module } = plant(withEntryKey(`<item name="${key}" xsi:type="boolean">true</item>`));
        const problems = checkXml(module);
        assert.equal(problems.length, 1);
        assert.match(problems[0], new RegExp(`"${key}" is reserved`));
    });
}

test('a pool entry with a key the documentation does not list is found', () => {
    const { module } = plant(withEntryKey("<item xsi:type='string' name='redirect_url'>x</item>"));
    const problems = checkXml(module);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /di\.xml:\d+: "redirect_url" is not a documented key/);
});

test('the names below a documented key are free', () => {
    const { module } = plant(withEntryKey(
        '<item name="phrases" xsi:type="array"><item name="anything" xsi:type="string">Text</item></item>',
    ));
    assert.deepEqual(checkXml(module), []);
});

test('a Hyperion class that is not marked @api is found, in PHP, in a template and in XML', () => {
    const name = 'Magentofullstackdev\\HyperionCheckout\\Model\\Internal';
    for (const files of [
        { 'Model/Options.php': `<?php\nuse ${name};\n` },
        { 'view/frontend/templates/other.phtml': `<?php /** @var \\${name} $x */ ?>\n` },
        { 'etc/di.xml': `<config><type name="${name}"/></config>\n` },
    ]) {
        const { module, hyperion } = plant(files);
        const problems = checkApiMarkers(module, hyperion);
        assert.equal(problems.length, 1, Object.keys(files)[0]);
        assert.match(problems[0], /Internal is not marked @api/);
    }
});

const POOL = 'Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool';

test('a class whose constructor alone is public may get arguments in a di.xml, and a test may name it', () => {
    const { module, hyperion } = plant();
    assert.match(shipped(POOL_CONFIG), /<type name="Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool">/);
    assert.ok(existsSync(join(module, 'Test/Unit/Etc/DiConfigTest.php')));
    assert.deepEqual(checkApiMarkers(module, hyperion), []);
});

for (const [where, path, content] of [
    ['the code of the module', 'Model/Other.php', `<?php\nuse ${POOL};\n`],
    ['a template', 'view/frontend/templates/other.phtml', `<?php /** @var \\${POOL} $pool */ ?>\n`],
    ['another XML file', 'etc/frontend/other.xml', `<config><event name="x"><observer name="y" instance="${POOL}"/></event></config>\n`],
]) {
    test(`a class whose constructor alone is public is found in ${where}`, () => {
        const { module, hyperion } = plant({ [path]: content });
        const problems = checkApiMarkers(module, hyperion);
        assert.equal(problems.length, 1);
        assert.match(problems[0], new RegExp(`^${path.replaceAll('.', '\\.')}:\\d+: .*RendererPool is public for the arguments a di\\.xml gives it only`));
    });
}

for (const [what, xml] of [
    ['injected into another class', `<type name="X"><arguments><argument name="y" xsi:type="object">${POOL}</argument></arguments></type>`],
    ['the base of a virtual type', `<virtualType name="X" type="${POOL}"><arguments><argument name="renderers" xsi:type="array"/></arguments></virtualType>`],
    ['given another lifetime', `<type name="${POOL}" shared="false"/>`],
    ['given a plugin next to its arguments', `<type name="${POOL}"><arguments><argument name="renderers" xsi:type="array"/></arguments><plugin name="p" type="X"/></type>`],
    ['given arguments in one place and injected in another', `<type name="${POOL}"><arguments><argument name="renderers" xsi:type="array"/></arguments></type><type name="X"><arguments><argument name="y" xsi:type="object">${POOL}</argument></arguments></type>`],
]) {
    test(`a class whose constructor alone is public is found in a di.xml when it is ${what}`, () => {
        const { module, hyperion } = plant({ [POOL_CONFIG]: `<config>${xml}</config>\n` });
        const problems = checkApiMarkers(module, hyperion);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /^etc\/frontend\/di\.xml:1: .*RendererPool is public for the arguments a di\.xml gives it only/);
    });
}

test('a mark on another method than the constructor does not count', () => {
    const { module, hyperion } = plant({ 'etc/frontend/other.xml': '<config><type name="Magentofullstackdev\\HyperionCheckout\\Model\\Internal"/></config>\n' });
    write(hyperion, {
        'HyperionCheckout/Model/Internal.php': '<?php\n/**\n * Internal.\n */\nclass Internal\n{\n'
            + '    /**\n     * @api\n     */\n    public function hit(): bool { return true; }\n\n'
            + '    /**\n     * Starts empty.\n     */\n    public function __construct() {}\n}\n',
    });
    const problems = checkApiMarkers(module, hyperion);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Internal is not marked @api/);
});

test('a Hyperion class that does not exist is found', () => {
    const { module, hyperion } = plant({
        'Model/Options.php': "<?php\nuse Magentofullstackdev\\HyperionCheckout\\Api\\Gone;\n",
    });
    assert.match(checkApiMarkers(module, hyperion)[0], /Gone was not found/);
});

test('the @api check refuses to pass without the Hyperion modules', () => {
    const { module } = plant();
    assert.equal(checkApiMarkers(module, join(scratch, 'nowhere')).length, 1);
    assert.equal(checkApiMarkers(module, null).length, 1);
});

test('the classes of this module itself are not taken for Hyperion classes', () => {
    const { module, hyperion } = plant({
        'Model/Options.php': "<?php\nnamespace Magentofullstackdev\\HyperionCompatMollie\\Model;\nclass Options {}\n",
    });
    assert.deepEqual(checkApiMarkers(module, hyperion), []);
});

for (const [title, script] of [
    ['an import', "<script type=\"module\">\n    import { flow } from '/static/checkout/chunk.js';\n</script>"],
    ['a dynamic import()', "<script type=\"module\">\n    const chunk = await import('/static/checkout/chunk.js');\n</script>"],
    ['a require() call', "<script>\n    require(['jquery'], function ($) {});\n</script>"],
]) {
    test(`${title} in an inline script of a template is found`, () => {
        const { module } = plant({ [TEMPLATE]: `${shipped(TEMPLATE)}\n${script}\n` });
        const problems = checkScripts(module);
        assert.equal(problems.length, 1, problems.join('\n'));
        assert.match(problems[0], new RegExp(`^${TEMPLATE.replaceAll('.', '\\.')}:\\d+: `));
        assert.match(problems[0], /an inline script must stand alone/);
    });
}

test('a template that reads the internals of the checkout is found', () => {
    const { module } = plant({ [TEMPLATE]: `${shipped(TEMPLATE)}\n<script>\n    const config = window.checkoutConfig;\n</script>\n` });
    const problems = checkScripts(module);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /"checkoutConfig" reaches into the checkout's internals/);
});

test('a script element that only names its source, and PHP that requires a file, are not violations', () => {
    const { module } = plant({
        [TEMPLATE]: `<?php require __DIR__ . '/part.phtml'; ?>\n${shipped(TEMPLATE)}\n<script type="module" src="/static/own.js"></script>\n`,
    });
    assert.deepEqual(checkScripts(module), []);
});

for (const [title, instruction] of [
    ['a new template for the checkout block', '<referenceBlock name="hyperion.checkout" template="Vendor_Module::checkout.phtml"/>'],
    ['a block of the theme removed', "<referenceBlock name='hyperion.header.search' remove=\"true\"/>"],
    ['a container of the theme referenced', '<referenceContainer name="hyperion.footer.columns"><block name="own.block"/></referenceContainer>'],
    ['a block of the theme moved', '<move element="hyperion.product.tabs" destination="content"/>'],
    ['a block moved into a place the documentation does not name', '<move element="own.block" destination="hyperion.checkout"/>'],
]) {
    test(`${title} is found`, () => {
        const { module } = plant({ [LAYOUT]: shipped(LAYOUT).replace('</page>', `    <body>\n        ${instruction}\n    </body>\n</page>`) });
        const problems = checkXml(module);
        assert.equal(problems.length, 1, problems.join('\n'));
        assert.match(problems[0], new RegExp(`^${LAYOUT.replaceAll('.', '\\.')}:\\d+: .* is not a documented place of the layout`));
    });
}

test('a block added to a documented place of the layout is not a violation', () => {
    const { module } = plant({
        [LAYOUT]: shipped(LAYOUT).replace('</page>', '    <body>\n        <referenceBlock name="hyperion.express.checkout"><block name="own.block"/></referenceBlock>\n        <move element="own.block" destination="hyperion.product.info.extra"/>\n    </body>\n</page>'),
    });
    assert.deepEqual(checkXml(module), []);
});

test('the observer names a public class of Hyperion, and the check sees it', () => {
    const { module, hyperion } = plant();
    assert.deepEqual(checkApiMarkers(module, hyperion), []);
    const unmarked = plant();
    write(unmarked.hyperion, { 'HyperionCore/Model/Design/ThemeScope.php': "<?php\n/**\n * The theme of the request.\n */\nclass ThemeScope {}\n" });
    const problems = checkApiMarkers(unmarked.module, unmarked.hyperion);
    assert.ok(problems.some((problem) => /ThemeScope/.test(problem) && /@api/.test(problem)), problems.join('\n'));
});
