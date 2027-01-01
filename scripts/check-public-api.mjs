#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

/**
 * Proves that this module uses nothing of Hyperion but its public extension
 * API. Three checks, all of them run by CI:
 *
 *   1. Shipped scripts: every script below `view/<area>/web/` stands alone. It
 *      loads no other module and names nothing that reaches into the
 *      checkout's internals.
 *   2. XML: no plugin and no preference on a Hyperion class; a payment
 *      renderer entry uses documented keys only, and no key reserved for
 *      Hyperion's own modules.
 *   3. PHP and XML: every Hyperion class or interface the module names is
 *      marked `@api`. A class whose constructor alone carries the mark is a
 *      di.xml contract: a di.xml may give it arguments, the code of the module
 *      may not name it.
 *
 * The module has no package source to check: a `frontend/` directory fails the
 * first check, because nothing here would read its imports.
 *
 * Usage:
 *   node scripts/check-public-api.mjs --hyperion <directory>
 *
 * `<directory>` holds the Hyperion modules: `app/code/Magentofullstackdev` of
 * a checkout of the Hyperion repository, or `vendor/magentofullstackdev` of a
 * store. `--root <directory>` checks another copy of this module.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Names that only exist inside the checkout application. */
const FORBIDDEN_IDENTIFIERS = ['checkoutConfig', 'getStore', 'flowActions', 'firstParty'];
const RENDERER_POOL = 'Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool';
/** Keys of a payment renderer entry, as the documentation of the extension pools lists them. */
const DOCUMENTED_ENTRY_KEYS = [
    'method', 'pattern', 'type', 'tag', 'module', 'redirect_route', 'redirect_config_path', 'redirect_hosts',
    'fallback_route', 'description', 'logo', 'fields', 'owns_place_order', 'eager', 'awaits_ready',
    'saves_on_selection', 'sort_order', 'options', 'options_provider', 'phrases', 'api_version',
];
/** Keys of a pool entry that Hyperion reserves for its own modules. */
const RESERVED_ENTRY_KEYS = ['internal', 'builtin', 'firstParty'];
const SHIPPED_SCRIPT = /^view\/[^/]+\/web\/.*\.(?:js|mjs|cjs|ts)$/;
const SHIPPED_TEMPLATE = /^view\/.*\.phtml$/;
/**
 * The blocks and containers of Hyperion its documentation offers to an extension (docs/extensions.md). A layout
 * instruction that names another `hyperion.*` element changes a page of Hyperion from the inside.
 */
const DOCUMENTED_LAYOUT_NAMES = [
    'hyperion.account.sidebar', 'hyperion.cart.free_shipping', 'hyperion.cart.totals.after',
    'hyperion.cart.totals.before', 'hyperion.dashboard.recently_viewed', 'hyperion.delivery.estimate',
    'hyperion.express.cart', 'hyperion.express.checkout', 'hyperion.express.minicart', 'hyperion.express.product',
    'hyperion.minicart.free_shipping', 'hyperion.product.form.additional', 'hyperion.product.info.after_addtocart',
    'hyperion.product.info.after_price', 'hyperion.product.info.before_addtocart', 'hyperion.product.info.extra',
    'hyperion.product.info.top', 'hyperion.product.media.after', 'hyperion.reorder.sidebar',
];
/** A layout instruction and the attributes of it that name an element of the page. */
const LAYOUT_REFERENCES = { referenceBlock: ['name'], referenceContainer: ['name'], move: ['element', 'destination'] };
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'vendor']);

/**
 * The ways a script loads another one. They are searched in the whole text,
 * comments and strings included: nothing can hide from the check, and a
 * comment that spells out an import has to be worded in another way.
 */
const MODULE_LOADS = [
    [/\bimport\s*\(/g, 'a dynamic import()'],
    [/\bimport\s*["'`{*]/g, 'an import declaration'],
    [/\bimport\b[^;"']*?\bfrom\s*["']/g, 'an import declaration'],
    [/\bexport\b[^;"']*?\bfrom\s*["']/g, 'an export from another module'],
    [/\brequire(?:js)?\s*\(/g, 'a require() call'],
    [/\bdefine\s*\(/g, 'a define() call'],
];

/** Every file under `root`, as paths relative to it with forward slashes. */
export function listFiles(root, directory = root) {
    const files = [];
    for (const name of readdirSync(directory)) {
        if (SKIPPED_DIRECTORIES.has(name)) continue;
        const path = join(directory, name);
        if (statSync(path).isDirectory()) files.push(...listFiles(root, path));
        else files.push(relative(root, path).split(sep).join('/'));
    }
    return files;
}

function lineOf(text, index) {
    return text.slice(0, index).split('\n').length;
}

/** The scripts a store serves from this module. */
export function shippedScripts(root) {
    return listFiles(root).filter((file) => SHIPPED_SCRIPT.test(file));
}

/** The templates a store renders from this module. */
export function shippedTemplates(root) {
    return listFiles(root).filter((file) => SHIPPED_TEMPLATE.test(file));
}

/** The places in `text` (from `start`, for `length` characters) where a script loads another one. */
function moduleLoads(text, start = 0, length = text.length) {
    const found = new Map();
    const part = text.slice(start, start + length);
    for (const [pattern, what] of MODULE_LOADS) {
        for (const match of part.matchAll(pattern)) {
            // `import { x } from 'y'` answers to two patterns: one report per place.
            if (!found.has(start + match.index)) found.set(start + match.index, what);
        }
    }
    return found;
}

function internalsNamed(file, text) {
    const problems = [];
    for (const identifier of FORBIDDEN_IDENTIFIERS) {
        for (const match of text.matchAll(new RegExp(`\\b${identifier}\\b`, 'g'))) {
            problems.push(`${file}:${lineOf(text, match.index)}: "${identifier}" reaches into the checkout's internals`);
        }
    }
    return problems;
}

/**
 * Check 1: a shipped script, and a script written into a template, loads no other module and names no internal
 * of the checkout. In a template only the text between script tags is searched for loads (PHP has a `require`
 * of its own); the identifiers are searched in the whole file.
 */
export function checkScripts(root) {
    const problems = [];
    if (existsSync(join(root, 'frontend'))) {
        problems.push('frontend/: this check reads shipped scripts only, the imports of a package source would go unseen');
    }
    for (const file of shippedScripts(root)) {
        const text = readFileSync(join(root, file), 'utf8');
        for (const [index, what] of moduleLoads(text)) {
            problems.push(`${file}:${lineOf(text, index)}: ${what}: a shipped script must stand alone`);
        }
        problems.push(...internalsNamed(file, text));
    }
    for (const file of shippedTemplates(root)) {
        const text = readFileSync(join(root, file), 'utf8');
        for (const script of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
            const start = script.index + script[0].indexOf('>') + 1;
            for (const [index, what] of moduleLoads(text, start, script[1].length)) {
                problems.push(`${file}:${lineOf(text, index)}: ${what}: an inline script must stand alone`);
            }
        }
        problems.push(...internalsNamed(file, text));
    }
    return problems;
}

const HYPERION_CLASS = /Magentofullstackdev\\+Hyperion(?!Compat)[A-Za-z0-9]*(?:\\+[A-Za-z0-9_]+)+/g;

function normalizeClass(name) {
    return name.replace(/\\+/g, '\\').replace(/^\\/, '');
}

function namesHyperionClass(text) {
    return text.search(HYPERION_CLASS) >= 0;
}

/** Every opening tag of an XML text, with its `name` attribute and its open ancestors. */
function* openingTags(text) {
    const open = [];
    for (const match of text.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g)) {
        if (match[1] === '/') {
            open.pop();
            continue;
        }
        const name = match[3].match(/(?:^|\s)name\s*=\s*(?:"([^"]*)"|'([^']*)')/);
        const tag = { tag: match[2], name: name?.[1] ?? name?.[2] ?? '', attributes: match[3], index: match.index };
        yield { ...tag, ancestors: [...open] };
        if (!match[3].endsWith('/')) open.push(tag);
    }
}

/** Whether the tag is a key of a payment renderer entry: pool > renderers > entry > key. */
function isRendererKey({ tag, ancestors }) {
    const [entry, argument, , type] = ancestors.slice(-4).reverse();
    return tag === 'item' && entry?.tag === 'item'
        && argument?.tag === 'argument' && argument.name === 'renderers'
        && type?.tag === 'type' && normalizeClass(type.name) === RENDERER_POOL;
}

/**
 * Check 2: no plugin or preference on a Hyperion class, only documented keys in a renderer entry, and no layout
 * instruction on an element of Hyperion its documentation does not offer.
 */
export function checkXml(root) {
    const problems = [];
    for (const file of listFiles(root).filter((name) => name.endsWith('.xml'))) {
        const text = readFileSync(join(root, file), 'utf8')
            .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
        for (const element of openingTags(text)) {
            const where = `${file}:${lineOf(text, element.index)}`;
            if (element.tag === 'preference' && namesHyperionClass(element.attributes)) {
                problems.push(`${where}: a preference names a Hyperion class`);
            }
            if (element.tag === 'plugin') {
                const target = element.ancestors.findLast(({ tag }) => tag === 'type' || tag === 'virtualType');
                if (target && namesHyperionClass(target.attributes)) {
                    problems.push(`${where}: a plugin on the Hyperion class ${normalizeClass(target.name)}`);
                }
                if (namesHyperionClass(element.attributes)) {
                    problems.push(`${where}: a plugin implemented by a Hyperion class`);
                }
            }
            for (const attribute of LAYOUT_REFERENCES[element.tag] ?? []) {
                const value = element.attributes.match(new RegExp(`(?:^|\\s)${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
                const named = value?.[1] ?? value?.[2] ?? '';
                if (named.startsWith('hyperion.') && !DOCUMENTED_LAYOUT_NAMES.includes(named)) {
                    problems.push(`${where}: <${element.tag}> names "${named}", which is not a documented place of the layout`);
                }
            }
            // Hyperion honors these keys for a module whose name starts like its own, which this one does.
            if (element.tag === 'item' && RESERVED_ENTRY_KEYS.includes(element.name)) {
                problems.push(`${where}: the entry key "${element.name}" is reserved for Hyperion's own modules`);
            } else if (isRendererKey(element) && !DOCUMENTED_ENTRY_KEYS.includes(element.name)) {
                problems.push(`${where}: "${element.name}" is not a documented key of a payment renderer entry`);
            }
        }
    }
    return problems;
}

function classFiles(root) {
    return listFiles(root).filter((file) => /\.(?:php|phtml|xml)$/.test(file));
}

/** Every Hyperion class the module names in PHP or XML, with every place (`file:line`). */
export function referencedHyperionClasses(root) {
    const references = new Map();
    for (const file of classFiles(root)) {
        const text = readFileSync(join(root, file), 'utf8');
        for (const match of text.matchAll(HYPERION_CLASS)) {
            const name = normalizeClass(match[0]);
            if (!references.has(name)) references.set(name, []);
            references.get(name).push(`${file}:${lineOf(text, match.index)}`);
        }
    }
    return references;
}

/** Module name (`HyperionCheckout`) to its directory under `hyperionDirectory`. */
function hyperionModules(hyperionDirectory) {
    const modules = new Map();
    for (const name of readdirSync(hyperionDirectory)) {
        const registration = join(hyperionDirectory, name, 'registration.php');
        if (!existsSync(registration)) continue;
        const match = readFileSync(registration, 'utf8').match(/Magentofullstackdev_([A-Za-z0-9]+)/);
        if (match) modules.set(match[1], join(hyperionDirectory, name));
    }
    return modules;
}

const API_MARK = /^\s*\*\s*@api\b/m;

/** The docblock right above the constructor, or an empty string. */
function constructorDocblock(source) {
    return source.match(/\/\*\*(?:(?!\*\/)[\s\S])*\*\/(?=\s*public function __construct\b)/)?.[0] ?? '';
}

/**
 * Whether `file` is a di.xml whose `places` mentions of the class are all a
 * `<type>` that holds its arguments and nothing else: no injection of the
 * class, no virtual type of it, no other lifetime, no plugin.
 */
function givesArgumentsOnly(root, file, name, places) {
    if (!/(?:^|\/)di\.xml$/.test(file)) return false;
    const between = '(?:\\s|<!--[\\s\\S]*?-->)*';
    const type = new RegExp(`<type\\s+name="${name.replaceAll('\\', '\\\\')}"\\s*>${between}<arguments>(?:(?!</arguments>)[\\s\\S])*</arguments>${between}</type>`, 'g');
    return (readFileSync(join(root, file), 'utf8').match(type) ?? []).length === places;
}

/**
 * Check 3: every referenced Hyperion class or interface carries `@api`.
 *
 * On the constructor alone the mark covers the arguments a di.xml gives the
 * class. That place is a configuration file, or a unit test that reads it.
 */
export function checkApiMarkers(root, hyperionDirectory) {
    const problems = [];
    if (!hyperionDirectory || !existsSync(hyperionDirectory)) {
        return [`the Hyperion modules were not found at "${hyperionDirectory ?? ''}" (pass --hyperion <directory>)`];
    }
    const modules = hyperionModules(hyperionDirectory);
    if (modules.size === 0) return [`no Hyperion module found under "${hyperionDirectory}"`];

    for (const [name, places] of referencedHyperionClasses(root)) {
        const [, module, ...rest] = name.split('\\');
        const directory = modules.get(module);
        const file = directory ? `${join(directory, ...rest)}.php` : null;
        if (file === null || !existsSync(file)) {
            problems.push(`${places[0]}: ${name} was not found in the Hyperion modules`);
            continue;
        }
        const source = readFileSync(file, 'utf8');
        const declaration = source.search(/^(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s/m);
        const docblocks = [...source.slice(0, declaration < 0 ? source.length : declaration).matchAll(/\/\*\*[\s\S]*?\*\//g)];
        const last = docblocks.at(-1)?.[0] ?? '';
        if (API_MARK.test(last)) continue;
        if (API_MARK.test(constructorDocblock(source))) {
            const fileOf = (place) => place.slice(0, place.lastIndexOf(':'));
            const other = places.find((place) => !place.startsWith('Test/')
                && !givesArgumentsOnly(root, fileOf(place), name, places.filter((one) => fileOf(one) === fileOf(place)).length));
            if (other === undefined) continue;
            problems.push(`${other}: ${name} is public for the arguments a di.xml gives it only, nothing else may name it`);
            continue;
        }
        problems.push(`${places[0]}: ${name} is not marked @api: it is not part of Hyperion's public API`);
    }
    return problems;
}

function main(argv) {
    const args = { root: resolve(HERE, '..'), hyperion: null };
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--root') args.root = resolve(argv[++i] ?? '');
        else if (argv[i] === '--hyperion') args.hyperion = resolve(argv[++i] ?? '');
        else {
            console.error(`unknown argument: ${argv[i]}`);
            return 2;
        }
    }
    const files = listFiles(args.root);
    const count = (pattern) => files.filter((file) => pattern.test(file)).length;
    if (!existsSync(join(args.root, 'frontend'))) {
        console.log('no frontend/ directory: XML, PHP and shipped scripts only');
    }
    const checks = [
        [`scripts: every shipped script and inline script stands alone (${shippedScripts(args.root).length} scripts and ${shippedTemplates(args.root).length} templates read)`,
            () => checkScripts(args.root)],
        [`XML: no plugin or preference, documented entry keys and layout places only (${count(/\.xml$/)} read)`,
            () => checkXml(args.root)],
        [`PHP and XML: every Hyperion class used is @api (${count(/\.(?:php|phtml)$/)} PHP and ${count(/\.xml$/)} XML files read)`,
            () => checkApiMarkers(args.root, args.hyperion)],
    ];

    let failed = 0;
    for (const [title, run] of checks) {
        const problems = run();
        console.log(`${problems.length === 0 ? 'ok  ' : 'FAIL'}  ${title}`);
        for (const problem of problems) console.log(`      ${problem}`);
        failed += problems.length;
    }
    const used = [...referencedHyperionClasses(args.root).keys()].sort();
    console.log(`Hyperion classes used: ${used.length === 0 ? 'none' : used.join(', ')}`);
    return failed === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exit(main(process.argv.slice(2)));
}
