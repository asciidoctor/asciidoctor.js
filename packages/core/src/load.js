// ESM conversion of load.rb
//
// Ruby-to-JavaScript notes:
//   - Ruby module methods on Asciidoctor → named exports load() and loadFile().
//   - Ruby File === input branch → Node.js fs.createReadStream / fs.readFileSync
//     adapted to check for an object with a .read() method (duck-typing).
//   - Ruby File.absolute_path / File.dirname / Helpers.basename / Helpers.extname
//     → implemented using Node's node:path and the helpers.js module.
//   - The timings option is passed through but its start/record calls are no-ops
//     unless a real Timings object is supplied (interface: { start(label), record(label) }).
//   - LoggerManager from logging.js is used to honour the :logger option.
//   - SpaceDelimiterRx / EscapedSpaceRx / NULL are imported from rx.js / constants.js
//     for string-form attributes parsing (mirrors the Ruby gsub/split dance).
//   - Circular dependencies (Document ↔ Parser, etc.) are resolved via static ESM imports
//     with live bindings; no lazy import() needed. Built-in converters are still loaded
//     lazily by Converter.create() and self-register on first use.

import { SpaceDelimiterRx, EscapedSpaceRx } from './rx.js'
import { NULL } from './constants.js'
import { NullLogger, withLogger, getContextLogger } from './logging.js'
import { basename, extname, lookupTable } from './helpers.js'
import { Document, NotImplementedError } from './document.js'
import { SecurityError } from './path_resolver.js'
import { Converter, converterFactoryFor, resolveBackend } from './converter.js'
import { SyntaxHighlighter } from './syntax_highlighter.js'
import HighlightJsAdapter from './syntaxHighlighter/highlightjs.js'
import HtmlPipelineAdapter from './syntaxHighlighter/html_pipeline.js'
import { AbstractNode } from './abstract_node.js'
import { Substitutors } from './substitutors.js'

// Apply the Substitutors mixin to AbstractNode so that all nodes (Document,
// Section, Block, etc.) have subSpecialchars, subAttributes, etc. available.
Object.assign(AbstractNode.prototype, Substitutors)

// Register built-in syntax highlighters (mirrors Ruby's `register_for`).
SyntaxHighlighter.register(HighlightJsAdapter, 'highlightjs', 'highlight.js')
SyntaxHighlighter.register(HtmlPipelineAdapter, 'html-pipeline')

// ── load ──────────────────────────────────────────────────────────────────────

/**
 * Parse the AsciiDoc source input into a Document.
 *
 * Accepts input as a Node.js Readable stream (or any object with a read()
 * method), a String, or a String Array. If the input is a file descriptor
 * object produced by openFile() / Node's fs.openSync(), pass a plain object
 * with { path, read() } instead; the function sets docfile/docdir/docname
 * attributes automatically.
 *
 * @param {Buffer|string|string[]|{path?: string, read(): string|Promise<string>, mtime?: Date}} input - The AsciiDoc source.
 * @param {Object} [options={}] - Options to control processing. See Document for the full list.
 * @param {string|string[]|Object} [options.attributes] - Document attributes.
 * @param {boolean} [options.parse] - Set to false to skip parsing after Document creation.
 * @param {Object} [options.logger] - Logger instance to use for this call.
 * @param {{start(label: string): void, record(label: string): void}} [options.timings] - Timings object.
 * @returns {Promise<Document>} A Promise that resolves to the Document.
 */
export async function load(input, options = {}) {
  // Shallow-copy options so we don't mutate the caller's object.
  options = Object.assign({}, options)

  // ── Logger override ───────────────────────────────────────────────────────
  // When a logger option is supplied, run the conversion in an async-local
  // context so the logger is scoped to this call only — no global mutation,
  // which makes concurrent callers (e.g. parallel Deno tests) safe.
  if ('logger' in options) {
    const newLogger = options.logger ?? new NullLogger()
    delete options.logger
    return withLogger(newLogger, () => _doLoad(input, options, newLogger))
  }

  return _doLoad(input, options)
}

async function _doLoad(input, options, explicitLogger = null) {
  const timings = options.timings ?? null
  if (timings) timings.start('read')

  // ── Attributes normalisation ──────────────────────────────────────────────
  let attrs = options.attributes
  if (!attrs) {
    attrs = lookupTable()
  } else if (typeof attrs === 'string') {
    // Condense non-escaped whitespace runs to NULL, unescape escaped spaces, split on NULL.
    attrs = _parseAttributeString(attrs)
  } else if (Array.isArray(attrs)) {
    attrs = _parseAttributeArray(attrs)
  } else if (typeof attrs === 'object') {
    attrs = lookupTable(attrs)
  } else {
    throw new TypeError(`illegal type for attributes option: ${typeof attrs}`)
  }

  // ── Input reading ─────────────────────────────────────────────────────────
  let source
  if (input && typeof input === 'object' && typeof input.read === 'function') {
    // Duck-typed file-like object: { path?, mtime?, read() }
    if (input.path) {
      // Treat it like a File object: resolve path, set docfile/docdir/docname.
      const nodePath = await _requirePath()
      const inputPath = nodePath.resolve(input.path)
      if (input.mtime) options.input_mtime = input.mtime
      attrs.docfile = inputPath
      attrs.docdir = nodePath.dirname(inputPath)
      const docfilesuffix = extname(inputPath)
      attrs.docfilesuffix = docfilesuffix
      attrs.docname = basename(inputPath, docfilesuffix)
    }
    source = await _readStream(input)
  } else if (input instanceof Uint8Array) {
    // Covers both Node.js Buffer (a Uint8Array subclass) and browser Uint8Array shims.
    source = new TextDecoder('utf-8').decode(input)
  } else if (typeof input === 'string') {
    source = input
  } else if (Array.isArray(input)) {
    source = input.slice()
  } else if (input) {
    throw new TypeError(`unsupported input type: ${typeof input}`)
  }

  if (timings) {
    timings.record('read')
    timings.start('parse')
  }

  options.attributes = attrs

  // ── Document construction + optional parse ────────────────────────────────
  let doc
  try {
    let initialBackend = String(attrs.backend || options.backend || 'html5')
    // Strip soft-set modifier (@) and value-based soft-set (ending with @)
    if (initialBackend.endsWith('@'))
      initialBackend = initialBackend.slice(0, -1)
    const { backend, delegateBackend, htmlsyntax } =
      resolveBackend(initialBackend)
    await Converter.create(backend, {})
    // If template dirs are requested, pre-create the async template converter
    // so that _createConverter() can use it synchronously during Document construction.
    // (In Ruby, Converter.create is synchronous; in JS we bridge the gap here.)
    if (options.template_dir || options.template_dirs) {
      const templateDirs = [].concat(
        options.template_dirs ?? options.template_dir
      )
      const converterOpts = {
        htmlsyntax: htmlsyntax === 'xml' ? 'xml' : attrs.htmlsyntax,
        template_dirs: templateDirs,
        template_cache: options.template_cache ?? true,
        template_engine: options.template_engine,
        template_engine_options: options.template_engine_options,
      }
      if (delegateBackend) converterOpts.delegate_backend = delegateBackend
      const factory = converterFactoryFor(backend, options)
      if (typeof factory.create === 'function') {
        options._preCreatedConverter = await factory.create(
          backend,
          converterOpts
        )
      }
    }
    if (options.parse !== false) {
      doc = await Document.create(source, options)
    } else {
      doc = new Document(source, options)
    }
  } catch (e) {
    // like Asciidoctor, report a missing converter and a security error as is
    // (in Ruby, the rescue clause only handles a StandardError, which NotImplementedError and SecurityError are not)
    if (e instanceof NotImplementedError || e instanceof SecurityError) throw e
    const docfile = attrs.docfile || '<stdin>'
    const context = `asciidoctor: FAILED: ${docfile}: Failed to load AsciiDoc document`
    let wrapped
    try {
      wrapped = new Error(`${context} - ${e.message}`)
      wrapped.stack = e.stack
      wrapped.cause = e
    } catch {
      wrapped = e
    }
    throw wrapped
  }

  if (timings) timings.record('parse')

  // Persist the logger on the Document instance so that doc.convert()
  // (called by convert.js after the async-local context ends) still routes
  // logging through the caller-supplied logger.
  // ALS provides it in Node.js/Deno; the explicit parameter covers browser fallback.
  const contextLogger = getContextLogger() ?? explicitLogger
  if (contextLogger) {
    Object.defineProperty(doc, 'logger', {
      get: () => contextLogger,
      configurable: true,
    })
  }

  return doc
}

// ── loadFile ──────────────────────────────────────────────────────────────────

/**
 * Parse the contents of the AsciiDoc source file into a Document.
 *
 * @param {string} filename - The path to the AsciiDoc source file.
 * @param {Object} [options={}] - Options to control processing.
 * @returns {Promise<Document>} A Promise that resolves to the Document.
 */
export async function loadFile(filename, options = {}) {
  const { readFile } = await import('node:fs/promises')
  const nodePath = await _requirePath()
  const absPath = nodePath.resolve(filename)
  const content = await readFile(absPath, 'utf8')
  // Build a file-like object so load() can set docfile/docdir/docname.
  const { stat } = await import('node:fs/promises')
  let mtime
  try {
    const s = await stat(absPath)
    mtime = s.mtime
  } catch {
    /* ignore */
  }
  const fileObj = {
    path: absPath,
    mtime,
    read() {
      return content
    },
  }
  return load(fileObj, options)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Parse a whitespace-delimited attribute string into a plain object.
 *
 * Mirrors the Ruby idiom:
 *   attrs.gsub(SpaceDelimiterRx, '\1' + NULL).gsub(EscapedSpaceRx, '\1').split(NULL)
 *
 * @param {string} str - The attribute string to parse.
 * @returns {Object} A plain object mapping attribute keys to values.
 * @internal
 */
function _parseAttributeString(str) {
  const condensed = str
    .replace(SpaceDelimiterRx, `$1${NULL}`)
    .replace(EscapedSpaceRx, '$1')
  const result = lookupTable()
  for (const entry of condensed.split(NULL)) {
    if (!entry) continue
    const eqIdx = entry.indexOf('=')
    if (eqIdx < 0) {
      result[entry] = ''
    } else {
      result[entry.slice(0, eqIdx)] = entry.slice(eqIdx + 1)
    }
  }
  return result
}

/**
 * Parse an array of "key=value" entries into a plain object.
 *
 * @param {string[]} arr - Array of "key=value" strings.
 * @returns {Object} A plain object mapping attribute keys to values.
 * @internal
 */
function _parseAttributeArray(arr) {
  const result = lookupTable()
  for (const entry of arr) {
    const eqIdx = entry.indexOf('=')
    if (eqIdx < 0) {
      result[entry] = ''
    } else {
      result[entry.slice(0, eqIdx)] = entry.slice(eqIdx + 1)
    }
  }
  return result
}

/**
 * Read all data from an object that has a .read() method.
 * Supports both synchronous (returns string) and async (returns Promise) variants.
 *
 * @param {{read(): string|Promise<string>}} readable - The readable object.
 * @returns {Promise<string>} A Promise that resolves to a String.
 * @internal
 */
async function _readStream(readable) {
  const data = readable.read()
  return data instanceof Promise ? data : Promise.resolve(data ?? '')
}

/**
 * Lazily import node:path to avoid issues in browser / Opal environments.
 *
 * @returns {Promise<typeof import('node:path')>} A Promise that resolves to the node:path module.
 * @internal
 */
async function _requirePath() {
  return import('node:path')
}
