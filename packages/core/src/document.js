/** @import { Reader } from './reader.js' */

// ESM conversion of document.rb
//
// Ruby-to-JavaScript notes:
//   - Document extends AbstractBlock with super(self, 'document').
//   - Ruby Struct → plain class with named properties.
//   - Ruby `parse unless @parsed` → synchronous call since JS parse is synchronous.
//   - Extensions / SyntaxHighlighter are optional; Extensions is statically imported,
//     SyntaxHighlighter is loaded lazily by the converter pipeline.
//   - File.write / process.env / Time.now have Node.js equivalents.
//   - Mutex / thread-safety not applicable in single-threaded JS.
//   - `instance_variable_get :@attribute_overrides` → direct property access.

import packageJson from '../package.json' with { type: 'json' }
import { AbstractBlock } from './abstract_block.js'
import { Section } from './section.js'
import { Inline } from './inline.js'
import { Callouts } from './callouts.js'
import { PathResolver } from './path_resolver.js'
import { Compliance } from './compliance.js'
import { extname, lookupTable, nextval, strip, toInt } from './helpers.js'
import {
  SafeMode,
  DEFAULT_ATTRIBUTES,
  DEFAULT_BACKEND,
  DEFAULT_DOCTYPE,
  DEFAULT_PAGE_WIDTHS,
  FLEXIBLE_ATTRIBUTES,
  USER_HOME,
} from './constants.js'
import {
  Converter,
  converterFactoryFor,
  deriveBackendTraits,
  resolveBackend,
} from './converter.js'
import { XmlSanitizeRx, AttributeEntryPassMacroRx } from './rx.js'
import { LF } from './constants.js'
import { applyLogging, Logger } from './logging.js'
import { SyntaxHighlighter, DefaultFactoryProxy } from './syntax_highlighter.js'
import { Reader, PreprocessorReader, Cursor } from './reader.js'
import { Parser } from './parser.js'
import { Extensions, Registry } from './extensions.js'

// ── Helper structs ────────────────────────────────────────────────────────────

export class ImageReference {
  constructor(target, imagesdir) {
    this.target = target
    this.imagesdir = imagesdir
  }

  /**
   * @returns {string} the target image path or URI.
   */
  getTarget() {
    return this.target
  }

  /**
   * @returns {string} the images directory.
   */
  getImagesDirectory() {
    return this.imagesdir
  }

  toString() {
    return this.target
  }
}

import { Footnote } from './footnote.js'
export { Footnote }

// Matches a title that contains a cross reference or a footnote.
// The deprecated footnoteref macro is not matched, so a title that uses it is still
// substituted ahead of its turn (see Document#_resolveNaturalRef) and its footnote is
// numbered first, which is also what Asciidoctor (Ruby) does.
const XREF_OR_FOOTNOTE_HINT_RX = /<<.+>>|(?:xref:\S|footnote:).*\[/

// List item / table cell / dlist text is substituted eagerly, ahead of normal body
// conversion (see the Pass 2 comment in Document#parse), so a footnote macro found there
// cannot yet know its real, document-order index -- an ordinary block elsewhere might
// precede it but is only substituted later, during real conversion. Such a footnote is
// given this placeholder as its index instead; the placeholder is baked into the
// pre-computed HTML exactly where a real number would go, and is patched to the real
// number (see Document#_resolveFootnotePlaceholdersIn) the first time real, document-order
// conversion reaches that block.
// Reftext→id index shared by a root document and all of its nested documents (they
// share the same catalog.refs object, which is the key). `ids` lists the ref ids in
// registration order, `done` is the number of ids already indexed into `map`.
const REFTEXT_INDEXES = new WeakMap()

function reftextIndexFor(refs) {
  let index = REFTEXT_INDEXES.get(refs)
  if (index === undefined) {
    index = { map: null, ids: Object.keys(refs), done: 0 }
    REFTEXT_INDEXES.set(refs, index)
  }
  return index
}

const FOOTNOTE_PLACEHOLDER_MARK = '\x01\x01'
const FOOTNOTE_PLACEHOLDER_RX = /\x01\x01fn:\d+\x01\x01/g

import {
  AttributeEntry,
  getAttributeEntries,
  ATTR_ENTRIES_KEY,
} from './attribute_entry.js'
export { AttributeEntry }

/**
 * Parsed and stores a partitioned title (title & subtitle).
 */
export class DocumentTitle {
  constructor(val, opts = {}) {
    this._sanitized = !!(opts.sanitize && val.includes('<'))
    if (this._sanitized) {
      val = strip(val.replace(XmlSanitizeRx, '').replace(/ {2,}/g, ' '))
    }
    const sep = opts.separator ?? ':'
    const sepStr = sep ? `${sep} ` : null
    if (!sepStr || !val.includes(sepStr)) {
      this.main = val
      this.subtitle = null
    } else {
      const idx = val.lastIndexOf(sepStr)
      this.main = val.slice(0, idx)
      this.subtitle = val.slice(idx + sepStr.length)
    }
    this.combined = val
  }

  get title() {
    return this.main
  }

  isSanitized() {
    return this._sanitized
  }
  hasSubtitle() {
    return this.subtitle != null
  }
  getMain() {
    return this.main
  }
  getCombined() {
    return this.combined
  }
  getSubtitle() {
    return this.subtitle
  }
  toString() {
    return this.combined
  }
}

/**
 * Represents an Author parsed from document attributes.
 */
export class Author {
  constructor(name, firstname, middlename, lastname, initials, email) {
    this.name = name
    this.firstname = firstname
    this.middlename = middlename
    this.lastname = lastname
    this.initials = initials
    this.email = email
  }

  getName() {
    return this.name
  }
  getFirstName() {
    return this.firstname
  }
  getMiddleName() {
    return this.middlename
  }
  getLastName() {
    return this.lastname
  }
  getInitials() {
    return this.initials
  }
  getEmail() {
    return this.email
  }
}

export class RevisionInfo {
  constructor(number, date, remark) {
    this._number = number ?? null
    this._date = date ?? null
    this._remark = remark ?? null
  }

  isEmpty() {
    return !this._number && !this._date && !this._remark
  }
  getNumber() {
    return this._number
  }
  getDate() {
    return this._date
  }
  getRemark() {
    return this._remark
  }
}

// ── Document ──────────────────────────────────────────────────────────────────

// Ruby raises NotImplementedError, which is not a StandardError, so load() does not add its context to the message.
export class NotImplementedError extends Error {
  constructor(msg) {
    super(msg)
    this.name = 'NotImplementedError'
  }
}

export class Document extends AbstractBlock {
  /** @internal */
  _converter
  /** @internal */
  _maxAttributeValueSize
  /** @internal */
  _docinfoProcessorExtensions
  /** @internal */
  _attributesModified
  /** @internal */
  _counters
  /** @internal Set while eagerly pre-computing list item / table cell / dlist text during
   * parse() (see the Pass 2 comment in {@link parse}), so footnotes registered there defer
   * real index assignment. */
  _footnotesDeferred = false
  /** @internal Monotonic id source for footnote index placeholders; see
   * {@link _deferFootnoteIndex}. */
  _footnotePlaceholderSeq = 0
  /** @internal Real index of each deferred footnote, by placeholder. The placeholder is
   * replaced on the footnote itself once it is resolved, but the text of other references
   * to the same footnote may still contain it; see {@link _resolveFootnotePlaceholdersIn}. */
  _resolvedFootnoteIndexes = new Map()
  /** @internal Set for the duration of {@link convert}, so that ListItem#text and
   * Table.Cell#text know whether they're being read during real, document-order
   * conversion (safe to resolve a pending footnote index placeholder) or from elsewhere --
   * an extension, application code inspecting the parsed tree, multiple reads of the same
   * node, etc. -- where resolving could fix the wrong number (see
   * {@link _resolveFootnotePlaceholdersIn} and {@link _previewFootnotePlaceholdersIn}). */
  _converting = false
  /** @internal Blocks with an explicit empty id ([id=]) whose title substitution is
   * deferred from parse to convert; see {@link _resolveAllTexts}. */
  _deferredTitleBlocks = []
  /** @internal */
  _headerAttributes
  /** @internal */
  _reftexts
  /** @internal Whether the reftext→id lookup map covers the references of this document;
   * see {@link _resolveNaturalRef}. */
  _reftextsMapped
  /** @internal */
  _parsed
  /** @internal */
  _inputMtime
  /** @internal */
  _parentDoctype
  /** @internal */
  _initializeExtensions
  /** @internal */
  _timings
  /** @internal */
  _attributeOverrides
  /** @type {Reader} */
  reader
  /** @type {string} */
  doctype
  /** @type {string} */
  baseDir
  /** @type {string} */
  backend
  /** @type {number} */
  safe
  /** @type {boolean} */
  compatMode
  /** Override AbstractNode's getter so Document can own its converter directly. */
  get converter() {
    return this._converter
  }
  set converter(v) {
    this._converter = v
  }

  constructor(data = null, options = {}) {
    // Bootstrap: call super with a temporary placeholder — we'll fix parent ref below.
    // AbstractBlock(parent, context, opts) — we pass `null` and patch afterward.
    super(null, 'document', options)
    // Document is its own parent/document (write _parent directly to avoid shadowing the accessor).
    /** @internal */
    this._parent = this
    /** @internal */
    this.document = this

    const parentDoc = options.parent ?? null
    delete options.parent

    // ── Nested document setup ─────────────────────────────────────────────────
    if (parentDoc) {
      this.parentDocument = parentDoc
      this.parentCell = options.parent_cell ?? null
      delete options.parent_cell
      options.base_dir ??= parentDoc.baseDir
      if (parentDoc.options.catalog_assets) options.catalog_assets = true
      if (parentDoc.options.to_dir) options.to_dir = parentDoc.options.to_dir

      this.catalog = { ...parentDoc.catalog, footnotes: [] }

      // Clone parent's attribute overrides merged with parent attributes
      this._attributeOverrides = lookupTable({
        ...parentDoc._attributeOverrides,
        ...parentDoc.attributes,
      })
      const attrOverrides = this._attributeOverrides
      delete attrOverrides['compat-mode']
      this.compatMode = parentDoc.compatMode
      if (this.compatMode) this.attributes['compat-mode'] = ''
      const parentDoctype = attrOverrides.doctype
      delete attrOverrides.doctype
      delete attrOverrides.notitle
      delete attrOverrides.showtitle
      delete attrOverrides.toc
      this.attributes['toc-placement'] =
        attrOverrides['toc-placement'] ?? 'auto'
      delete attrOverrides['toc-placement']
      delete attrOverrides['toc-position']

      this.safe = parentDoc.safe
      this.outfilesuffix = parentDoc.outfilesuffix
      this.sourcemap = parentDoc.sourcemap
      this._timings = null
      this.pathResolver = parentDoc.pathResolver
      this.converter = parentDoc.converter
      this.extensions = parentDoc.extensions
      this.syntaxHighlighter = parentDoc.syntaxHighlighter
      this._initializeExtensions = null

      // For nested: re-use parent's @_parentDoctype
      this._parentDoctype = parentDoctype
    } else {
      // ── Root document setup ───────────────────────────────────────────────
      this.parentDocument = null
      this.parentCell = null
      this.catalog = {
        ids: {}, // deprecated
        refs: lookupTable(),
        footnotes: [],
        links: [],
        images: [],
        callouts: new Callouts(),
        includes: lookupTable(),
      }

      // Process attribute overrides from options
      this._attributeOverrides = lookupTable()
      const attrOverrides = this._attributeOverrides
      for (let [key, val] of Object.entries(options.attributes ?? {})) {
        if (key.endsWith('@')) {
          if (key.startsWith('!')) {
            key = key.slice(1, -1)
            val = false
          } else if (key.endsWith('!@')) {
            key = key.slice(0, -2)
            val = false
          } else {
            key = key.slice(0, -1)
            val = `${val}@`
          }
        } else if (key.startsWith('!')) {
          key = key.slice(1)
          val = val === '@' ? false : null
        } else if (key.endsWith('!')) {
          key = key.slice(0, -1)
          val = val === '@' ? false : null
        }
        attrOverrides[key.toLowerCase()] = val
      }

      if (typeof options.to_file === 'string') {
        attrOverrides.outfilesuffix = extname(options.to_file)
      }

      // Resolve safe mode
      const safeMode = options.safe
      if (!safeMode) {
        this.safe = SafeMode.SECURE
      } else if (typeof safeMode === 'number') {
        this.safe = safeMode
      } else {
        this.safe = SafeMode.valueForName(safeMode) ?? SafeMode.SECURE
      }

      this._inputMtime = options.input_mtime ?? null
      delete options.input_mtime
      // NOTE a null or false value means the attribute is unset
      this.compatMode = (attrOverrides['compat-mode'] ?? false) !== false
      this.sourcemap = options.sourcemap ?? false
      this._timings = options.timings ?? null
      delete options.timings
      this.pathResolver = new PathResolver()
      if (options.extension_registry) {
        this.extensions = options.extension_registry.activate(this)
      } else {
        this.extensions = null
        // If no explicit registry but global extension groups are registered, activate them.
        const globalGroups = Extensions.groups()
        if (Object.keys(globalGroups).length > 0) {
          this.extensions = new Registry()
          this.extensions.activate(this)
        }
      }
      this.syntaxHighlighter = null
      this._initializeExtensions = true // set to class if available
      this._parentDoctype = null

      // Normalize :header_footer → :standalone
      if ('header_footer' in options && !('standalone' in options)) {
        options.standalone = options.header_footer
      }
    }

    this._parsed = false
    this._reftexts = null
    this._reftextsMapped = false
    this.header = null
    this._headerAttributes = null
    this._counters = lookupTable()
    this._attributesModified = new Set()
    this._docinfoProcessorExtensions = {}
    const standalone = options.standalone ?? false
    this.options = Object.freeze({ ...options })

    const attrs = this.attributes

    if (!parentDoc) {
      attrs['attribute-undefined'] = Compliance.attributeUndefined
      attrs['attribute-missing'] = Compliance.attributeMissing
      Object.assign(attrs, DEFAULT_ATTRIBUTES)
    }

    if (standalone) {
      delete this._attributeOverrides.embedded
      attrs.copycss = ''
      attrs['iconfont-remote'] = ''
      attrs.stylesheet = ''
      attrs.webfonts = ''
    } else {
      this._attributeOverrides.embedded = ''
      const ao = this._attributeOverrides
      const showtitle = ao.showtitle
      const notitle = ao.notitle
      if (
        'showtitle' in ao &&
        ['showtitle', 'notitle'].filter((k) => k in ao).pop() === 'showtitle'
      ) {
        ao.notitle = { null: '', false: '@', '@': false }[showtitle]
      } else if ('notitle' in ao) {
        ao.showtitle = { null: '', false: '@', '@': false }[notitle]
      } else {
        attrs.notitle = ''
      }
    }

    const attrOverrides = this._attributeOverrides
    attrOverrides.asciidoctor = ''
    attrOverrides['asciidoctor-version'] = packageJson.version

    const safeModeName = SafeMode.nameForValue(this.safe) ?? String(this.safe)
    attrOverrides['safe-mode-name'] = safeModeName
    attrOverrides[`safe-mode-${safeModeName}`] = ''
    attrOverrides['safe-mode-level'] = this.safe
    attrOverrides['max-include-depth'] ??= 64
    attrOverrides['allow-uri-read'] ??= null

    // Remap legacy attributes
    if ('numbered' in attrOverrides) {
      const _v = attrOverrides.numbered
      delete attrOverrides.numbered
      attrOverrides.sectnums = _v
    }
    if ('hardbreaks' in attrOverrides) {
      const _v = attrOverrides.hardbreaks
      delete attrOverrides.hardbreaks
      attrOverrides['hardbreaks-option'] = _v
    }

    // Resolve base_dir
    if (options.base_dir) {
      this.baseDir = attrOverrides.docdir = _expandPath(options.base_dir)
    } else if (attrOverrides.docdir) {
      this.baseDir = attrOverrides.docdir
    } else {
      this.baseDir = attrOverrides.docdir = _cwd()
    }

    if (options.backend) attrOverrides.backend = String(options.backend)
    if (options.doctype) attrOverrides.doctype = String(options.doctype)

    if (this.safe >= SafeMode.SERVER) {
      attrOverrides.copycss ??= null
      attrOverrides['source-highlighter'] ??= null
      attrOverrides.backend ??= DEFAULT_BACKEND
      if (!parentDoc && 'docfile' in attrOverrides) {
        const docdir = attrOverrides.docdir ?? ''
        attrOverrides.docfile = attrOverrides.docfile.slice(docdir.length + 1)
      }
      attrOverrides.docdir = ''
      attrOverrides['user-home'] ??= '.'
      if (this.safe >= SafeMode.SECURE) {
        if (!('max-attribute-value-size' in attrOverrides)) {
          attrOverrides['max-attribute-value-size'] = 4096
        }
        attrOverrides.linkcss ??= ''
        attrOverrides.icons ??= null
      }
    } else {
      attrOverrides['user-home'] ??= USER_HOME
    }

    const sizeAttr = (attrOverrides['max-attribute-value-size'] ??= null)
    this._maxAttributeValueSize =
      sizeAttr != null ? Math.abs(toInt(sizeAttr)) : null

    // Apply attribute overrides — overrides that survive (non-soft) stay in attrOverrides.
    const softKeys = []
    for (const [key, val] of Object.entries(attrOverrides)) {
      if (val != null && val !== false) {
        let effective = val
        let isSoft = false
        if (typeof val === 'string' && val.endsWith('@')) {
          effective = val.slice(0, -1)
          isSoft = true
        }
        attrs[key] = effective
        if (isSoft) softKeys.push(key)
      } else {
        delete attrs[key]
        if (val === false) softKeys.push(key) // false = soft-lock delete; null = hard-lock absent (stays in overrides)
      }
    }
    for (const key of softKeys) delete attrOverrides[key]

    if (parentDoc) {
      this.backend = attrs.backend
      const parentDoctype = this._parentDoctype
      if ((this.doctype = attrs.doctype = parentDoctype) !== DEFAULT_DOCTYPE) {
        this._updateDoctypeAttributes(DEFAULT_DOCTYPE)
      }
      // Nested documents use a plain Reader (no include/conditional processing), matching Ruby behaviour.
      this.reader = new Reader(data, options.cursor, { document: this })
      if (this.sourcemap) this.sourceLocation = this.reader.cursor
    } else {
      this.backend = null
      const initialBackend = attrs.backend || DEFAULT_BACKEND
      if (initialBackend === 'manpage') {
        this.doctype = attrs.doctype = attrOverrides.doctype = 'manpage'
      } else {
        this.doctype = attrs.doctype ??= DEFAULT_DOCTYPE
      }
      this._updateBackendAttributes(initialBackend, true)

      attrs.stylesdir ??= '.'
      attrs.iconsdir ??= `${attrs.imagesdir ?? './images'}/icons`

      this._fillDatetimeAttributes(attrs, this._inputMtime)

      // Extensions initialization deferred — handle in parse()
      this.reader = new PreprocessorReader(
        this,
        data,
        new Cursor(attrs.docfile ?? null, this.baseDir),
        { normalize: true }
      )
      if (this.sourcemap) this.sourceLocation = this.reader.cursor
    }
  }

  /** Alias catalog as references (backwards compat). */
  get references() {
    return this.catalog
  }

  /** @returns {boolean} True if this is a nested (child) document. */
  nested() {
    return !!this.parentDocument
  }

  /**
   * Factory — create and fully parse a Document asynchronously.
   * @param {string|string[]|null} data - The AsciiDoc source.
   * @param {Object} [options={}] - Processing options.
   * @returns {Promise<Document>} The parsed Document.
   */
  static async create(data, options = {}) {
    const doc = new Document(data, options)
    await doc.parse()
    return doc
  }

  /**
   * Parse the AsciiDoc source and populate the document AST.
   *
   * This method is idempotent — repeated calls are no-ops once parsing is done.
   * You rarely need to call it directly: prefer {@link Document.create} (factory) or
   * the top-level {@link load} / {@link loadFile} functions, which call `parse()` for you.
   *
   * Call `parse()` explicitly only when you constructed `new Document(...)` by hand and
   * need to defer the work, or when you want to supply a replacement `data` source.
   *
   * @param {string|string[]|null} [data=null] - Optional replacement source lines.
   *   When provided, replaces the data that was given to the constructor.
   * @returns {Promise<Document>} This Document instance (allows chaining).
   *
   * @example
   * const doc = new Document('= Hello', {})
   * await doc.parse()
   * console.log(doc.getTitle()) // → 'Hello'
   */
  async parse(data = null) {
    if (this._parsed) return this

    if (data) {
      this.reader = new PreprocessorReader(
        this,
        data,
        new Cursor(this.attributes.docfile ?? null, this.baseDir),
        { normalize: true }
      )
      if (this.sourcemap) this.sourceLocation = this.reader.cursor
    }

    if (!this.parentDocument && this.extensions?.hasPreprocessors?.()) {
      for (const ext of this.extensions.preprocessors()) {
        this.reader =
          (await ext.processMethod(this, this.reader)) ?? this.reader
      }
    }

    await Parser.parse(this.reader, this, {
      header_only: this.options.parse_header_only,
    })
    this.restoreAttributes()

    if (!this.parentDocument && this.extensions?.hasTreeProcessors?.()) {
      for (const ext of this.extensions.treeProcessors()) {
        const result = await ext.processMethod(this)
        if (result instanceof Document && result !== this) {
          return result
        }
      }
    }

    // Pre-compute all async text values (titles, list item text, cell text, reftexts)
    // so that synchronous getters work correctly during conversion. _resolveAllTexts
    // replays attribute entries in document order (mirroring conversion) so body-level
    // attribute (re)assignments are in scope; snapshot and restore the document
    // attributes so the downstream steps and conversion still start from the restored
    // (header) state, matching Ruby's restore_attributes-before-convert invariant.
    //
    // This runs in two passes because list item / table cell / dlist text may contain
    // natural cross-references (e.g. <<Some section title>>) that resolve against the
    // reftext→id map. Pass 1 substitutes titles and reftexts only, so every section
    // reftext is known; the map is then built; pass 2 substitutes the block content
    // text, where resolveId() can now match those natural references.
    const attributesSnapshot = lookupTable(this.attributes)
    // Pass 1: titles + reftexts (no block content text yet).
    await this._resolveAllTexts(this, false)
    this._restoreAttributeSnapshot(attributesSnapshot)
    // Pre-compute reftext for all registered inline anchor nodes.
    // (A nested document does this incrementally in _buildReftextsMap.)
    if (!this.parentDocument) {
      for (const ref of Object.values(this.catalog.refs)) {
        if (ref && typeof ref.precomputeReftext === 'function') {
          await ref.precomputeReftext()
        }
      }
    }
    // Build the reftext→id lookup map so that resolveId() is synchronous.
    await this._buildReftextsMap()
    this._reftextsMapped = true
    // Pass 2: list item / table cell / dlist text, now that natural cross-references
    // can be resolved against the reftext→id map. Footnotes found during this pass cannot
    // yet know their real, document-order index -- an ordinary block elsewhere may precede
    // them but is only substituted later, during real conversion -- so _footnotesDeferred
    // makes them register with a placeholder (resolved once real, document-order
    // conversion reaches the block; see _resolveFootnotePlaceholdersIn) instead of
    // consuming the real counter.
    this._footnotesDeferred = true
    await this._resolveAllTexts(this, true)
    this._footnotesDeferred = false
    this._restoreAttributeSnapshot(attributesSnapshot)
    // Reset the footnote counter so that body-content footnotes (processed during
    // conversion) start numbering from 1, reproducing Ruby's "out of sequence" quirk:
    // title footnotes are numbered during parsing via apply_title_subs, then the
    // counter restarts for body content. Pass 2 no longer advances this counter itself
    // (see above), so nothing needs to be carried forward.
    delete this.attributes['footnote-number']
    delete this._counters['footnote-number']

    this._parsed = true
    return this
  }

  /**
   * Return whether the document has been fully parsed.
   * @returns {boolean}
   */
  isParsed() {
    return this._parsed
  }

  /**
   * Get the named counter and advance it by one step.
   *
   * Counters are document-scoped sequences used for automatic numbering (figures,
   * tables, custom labels, …). Each call increments the sequence and returns the
   * new value. Numeric counters increment by 1; alphabetic counters advance through
   * the alphabet (`'a'` → `'b'` → … → `'z'`).
   *
   * When the counter does not yet exist:
   * - If `seed` is a number (or a string that parses as an integer), the counter starts at `seed`.
   * - If `seed` is a letter (`'a'`–`'z'`), the counter starts at that letter.
   * - If `seed` is `null` (default), the counter starts at `1`.
   *
   * @param {string} name - Counter name (document-scoped key).
   * @param {string|number|null} [seed=null] - Starting value for new counters.
   * @returns {string|number} The new counter value after incrementing.
   *
   * @example <caption>Numeric counter (auto-starts at 1)</caption>
   * doc.counter('figure-number')   // → 1
   * doc.counter('figure-number')   // → 2
   *
   * @example <caption>Alphabetic counter</caption>
   * doc.counter('appendix-number', 'A')  // → 'A'
   * doc.counter('appendix-number', 'A')  // → 'B'
   *
   * @example <caption>Numeric counter with custom start</caption>
   * doc.counter('example-number', 5)   // → 5
   * doc.counter('example-number', 5)   // → 6
   */
  counter(name, seed = null) {
    if (this.parentDocument) return this.parentDocument.counter(name, seed)
    const isLocked = this.isAttributeLocked(name)
    let currVal = this._counters[name]
    let nextVal
    if (
      (isLocked && currVal != null) ||
      ((currVal = Object.hasOwn(this.attributes, name)
        ? this.attributes[name]
        : null) != null &&
        currVal !== '')
    ) {
      nextVal = this._counters[name] = nextval(currVal)
    } else if (seed != null) {
      nextVal = this._counters[name] =
        String(seed) === String(parseInt(seed, 10)) ? parseInt(seed, 10) : seed
    } else {
      nextVal = this._counters[name] = 1
    }
    if (!isLocked) this.attributes[name] = nextVal
    return nextVal
  }

  /**
   * @internal
   * Reserve a footnote index placeholder while {@link _footnotesDeferred} is set. See the
   * comment above {@link FOOTNOTE_PLACEHOLDER_MARK} for why this is needed.
   * @returns {string}
   */
  _deferFootnoteIndex() {
    return `${FOOTNOTE_PLACEHOLDER_MARK}fn:${this._footnotePlaceholderSeq++}${FOOTNOTE_PLACEHOLDER_MARK}`
  }

  /**
   * @internal
   * Resolve a footnote's real, document-order index the first time it's reached during
   * real conversion, consuming the next 'footnote-number' counter value. A no-op (returns
   * the existing value) if already resolved.
   * @param {Footnote} footnote
   * @returns {number}
   */
  _resolveFootnoteIndex(footnote) {
    if (typeof footnote.index !== 'number') {
      const placeholder = footnote.index
      footnote.index = this.counter('footnote-number')
      this._resolvedFootnoteIndexes.set(placeholder, footnote.index)
    }
    return footnote.index
  }

  /**
   * @internal
   * Patch every footnote index placeholder found in `text` — inserted while
   * {@link _footnotesDeferred} was set — with the corresponding footnote's real index,
   * resolving it via {@link _resolveFootnoteIndex} the first time this is called for that
   * footnote. This mutates shared footnote state (it consumes the real counter), so ListItem
   * and Table.Cell's `text` / `getText()` accessors only call it while {@link _converting}
   * is set — i.e. while real, document-order conversion (`Document#convert`) is actually
   * running — falling back to the non-mutating {@link _previewFootnotePlaceholdersIn}
   * otherwise, since arbitrary code (e.g. an extension, or just application code inspecting
   * the parsed tree) may read a list item's or table cell's text before real conversion, and
   * in any order.
   * @param {string} text
   * @returns {string}
   */
  _resolveFootnotePlaceholdersIn(text) {
    if (typeof text !== 'string' || !text.includes(FOOTNOTE_PLACEHOLDER_MARK)) {
      return text
    }
    return text.replace(FOOTNOTE_PLACEHOLDER_RX, (placeholder) => {
      // Another reference to the same footnote may have resolved it already, in this text,
      // in another list item or table cell, or in an ordinary block.
      const index = this._resolvedFootnoteIndexes.get(placeholder)
      if (index != null) return String(index)
      const footnote = this.catalog.footnotes.find(
        (f) => f.index === placeholder
      )
      return footnote
        ? String(this._resolveFootnoteIndex(footnote))
        : placeholder
    })
  }

  /**
   * @internal
   * Non-mutating preview of `text` with any pending footnote index placeholders replaced by
   * a fixed `1`, instead of the real, document-order number. Used by the public
   * `text` / `getText()` accessors on ListItem and Table.Cell so that reading them before
   * real conversion never consumes the real footnote counter or fixes a document-order
   * index prematurely — doing so from an arbitrary (and possibly out-of-order) read would
   * reproduce the numbering bug this placeholder scheme exists to avoid. The real index is
   * only ever assigned via {@link _resolveFootnotePlaceholdersIn}, called internally by the
   * converters at actual, document-order conversion time.
   * @param {string} text
   * @returns {string}
   */
  _previewFootnotePlaceholdersIn(text) {
    if (typeof text !== 'string' || !text.includes(FOOTNOTE_PLACEHOLDER_MARK)) {
      return text
    }
    return text.replace(FOOTNOTE_PLACEHOLDER_RX, '1')
  }

  /**
   * Increment the specified counter and store it in the block's attributes.
   * @param {string} counterName
   * @param {Object} block
   * @returns {string|number} The new counter value.
   */
  incrementAndStoreCounter(counterName, block) {
    return new AttributeEntry(counterName, this.counter(counterName)).saveTo(
      block.attributes
    ).value
  }

  /** @deprecated Use incrementAndStoreCounter instead. */
  counterIncrement(counterName, block) {
    return this.incrementAndStoreCounter(counterName, block)
  }

  /**
   * Register a reference in the document catalog.
   * @param {string} type - Catalog type ('ids', 'refs', 'footnotes', 'links', 'images', 'callouts').
   * @param {*} value - The value to register.
   */
  register(type, value) {
    switch (type) {
      case 'ids': {
        // deprecated
        const id = value[0]
        const ref = new Inline(this, 'anchor', value[1], { type: 'ref', id })
        const refs = this.catalog.refs
        if (!(id in refs)) {
          refs[id] = ref
          reftextIndexFor(refs).ids.push(id)
        }
        // Keep _reftexts in sync if the map was already built (post-parse registration).
        if (this._reftexts && value[1]) this._reftexts[value[1]] ??= id
        return ref
      }
      case 'refs': {
        const id = value[0]
        const refs = this.catalog.refs
        if (id in refs) return false
        refs[id] = value[1]
        reftextIndexFor(refs).ids.push(id)
        return true
      }
      case 'footnotes':
        this.catalog.footnotes.push(value)
        return
      case 'images':
        if (this.options.catalog_assets) {
          const [target, imagesdir] = Array.isArray(value)
            ? value
            : [value, this.attributes.imagesdir]
          this.catalog.images.push(new ImageReference(target, imagesdir))
        }
        return
      default:
        if (this.options.catalog_assets) this.catalog[type]?.push(value)
    }
  }

  /**
   * Find the first registered reference matching the given reftext.
   * @param {string} text - The reftext to look up.
   * @returns {string|null} The matching ID, or null.
   */
  resolveId(text) {
    // A nested document resolves against the index shared with its root document.
    const reftexts =
      this._reftexts ??
      (this.parentDocument ? reftextIndexFor(this.catalog.refs).map : null)
    if (reftexts) return reftexts[text] ?? null
    // Fallback: scan refs synchronously (for documents not parsed via parse()).
    for (const [id, ref] of Object.entries(this.catalog.refs)) {
      const xreftext = ref.reftext ?? null
      if (xreftext === text) return id
    }
    return null
  }

  /**
   * @private
   * @internal
   * Find the first registered reference matching the given reftext while substitutions
   * are applied. Unlike {@link resolveId}, it also finds a section or a block by its title
   * before the reftext→id map is built, which is when the titles are substituted.
   *
   * Differences with Asciidoctor (Ruby):
   * - A section with an explicit id whose title refers to a later section is always
   *   resolved. Ruby only resolves the first title of that kind, because it substitutes the
   *   other ones while it builds its reftext table.
   * - The title of a block in an AsciiDoc table cell is not resolved when the target is
   *   defined after the table. The nested document is parsed with the table, when that
   *   target is not registered yet. Ruby substitutes that title during the conversion.
   * @param {string} text - The reftext to look up.
   * @returns {Promise<string|null>} The matching ID, or null.
   */
  async _resolveNaturalRef(text) {
    if (this._reftextsMapped) return this.resolveId(text)
    const refs = this.catalog.refs
    for (const id of reftextIndexFor(refs).ids) {
      const ref = refs[id]
      if (!ref) continue
      if (ref._convertedReftext === undefined) await ref.precomputeReftext?.()
      let xreftext = ref.reftext
      // A title that contains a cross reference or a footnote cannot match. Do not
      // substitute it ahead of its turn: the target of the cross reference may not be
      // registered yet, and the footnotes are numbered in document order.
      const title = xreftext ? null : ref.rawTitle
      if (title && !XREF_OR_FOOTNOTE_HINT_RX.test(title)) {
        await ref.precomputeTitle()
        xreftext = ref.title
      }
      if (xreftext === text) return id
    }
    return null
  }

  /**
   * @private
   * @internal
   * Build the reftext→id lookup map. Called at end of parse().
   */
  async _buildReftextsMap() {
    const refs = this.catalog.refs
    const index = reftextIndexFor(refs)
    if (this.parentDocument) {
      // A nested document shares the catalog of its root document. Rebuilding the whole
      // map for every nested document is quadratic (cells × refs), so only index the
      // refs registered since the last nested document was parsed.
      const { ids } = index
      const map = (index.map ??= lookupTable())
      while (index.done < ids.length) {
        const id = ids[index.done++]
        const ref = refs[id]
        if (!ref) continue
        if (
          ref._convertedReftext === undefined &&
          typeof ref.precomputeReftext === 'function'
        ) {
          await ref.precomputeReftext()
        }
        const xreftext = ref.xreftext ? await ref.xreftext() : null
        if (xreftext != null) map[xreftext] ??= id
      }
      return
    }
    const reftexts = lookupTable()
    for (const [id, ref] of Object.entries(refs)) {
      const xreftext = ref.xreftext ? await ref.xreftext() : null
      if (xreftext != null) reftexts[xreftext] ??= id
    }
    this._reftexts = index.map = reftexts
    index.done = index.ids.length
  }

  /** @returns {boolean} True if this document has child Section objects. */
  hasSections() {
    return this._nextSectionIndex > 0
  }

  isMultipart() {
    if (this.doctype !== 'book') return undefined
    return this.blocks.some((b) => {
      if (b.context !== 'section') return false
      if (b.level === 0) return true
      if (!b.special) return false // break in Ruby → but some() handles this
      return false
    })
  }

  hasFootnotes() {
    return this.catalog.footnotes.length > 0
  }
  /**
   * @returns {Footnote[]} The registered footnotes, in document order.
   *
   * Registration order (the order {@link catalog}.footnotes was populated in) does not
   * always match document order: list item / table cell / dlist footnotes are registered
   * eagerly during parse(), ahead of footnotes in ordinary blocks that are only registered
   * later, during real conversion (see {@link _footnotesDeferred}). Sorting by index — which
   * is only ever assigned in true document order — recovers the right order.
   */
  get footnotes() {
    return [...this.catalog.footnotes].sort((a, b) => a.index - b.index)
  }
  get callouts() {
    return this.catalog.callouts
  }

  isNested() {
    return this.parentDocument != null
  }
  isEmbedded() {
    return 'embedded' in this.attributes
  }
  hasExtensions() {
    return this.extensions != null
  }

  source() {
    return this.reader?.source?.() ?? null
  }
  sourceLines() {
    return this.reader?.sourceLines ?? null
  }

  basebackend(base) {
    return this.attributes.basebackend === base
  }

  /** @returns {string|null} The document title. */
  get title() {
    return this.doctitle()
  }
  set title(val) {
    let sect = this.header
    if (!sect) {
      sect = this.header = new Section(this, 0)
      sect.sectname = 'header'
    }
    sect.title = val
  }

  /**
   * Resolve the primary title for the document.
   * @param {Object} [opts={}]
   * @param {boolean} [opts.use_fallback] - Use 'untitled-label' if no title found.
   * @param {boolean|string} [opts.partition] - Return a DocumentTitle instead of a string.
   * @param {boolean} [opts.sanitize] - Strip XML tags from the title.
   * @returns {string|DocumentTitle|null}
   */
  doctitle(opts = {}) {
    let val = this.attributes.title
    if (val == null) {
      const sect = this.firstSection()
      if (sect) {
        val = sect.title
      } else if (opts.use_fallback) {
        val = this.attributes['untitled-label']
      }
      if (val == null) return null
    }
    if (opts.partition) {
      const sep =
        opts.partition === true
          ? this.attributes['title-separator']
          : opts.partition
      return new DocumentTitle(val, { ...opts, separator: sep })
    }
    if (opts.sanitize && val.includes('<')) {
      return strip(val.replace(XmlSanitizeRx, '').replace(/ {2,}/g, ' '))
    }
    return val
  }

  get name() {
    return this.doctitle()
  }

  /**
   * @param {string|null} [_xrefstyle=null]
   * @returns {Promise<string|null>}
   */
  xreftext(_xrefstyle = null) {
    const val = this.reftext
    return val && val.length > 0 ? val : this.title
  }

  get author() {
    return this.attributes.author ?? null
  }
  get revdate() {
    return this.attributes.revdate ?? null
  }

  authors() {
    const attrs = this.attributes
    if (!('author' in attrs)) return []
    const list = [
      new Author(
        attrs.author,
        attrs.firstname,
        attrs.middlename,
        attrs.lastname,
        attrs.authorinitials,
        attrs.email
      ),
    ]
    const numAuthors = parseInt(attrs.authorcount ?? '0', 10)
    for (let idx = 2; idx <= numAuthors; idx++) {
      list.push(
        new Author(
          attrs[`author_${idx}`],
          attrs[`firstname_${idx}`],
          attrs[`middlename_${idx}`],
          attrs[`lastname_${idx}`],
          attrs[`authorinitials_${idx}`],
          attrs[`email_${idx}`]
        )
      )
    }
    return list
  }

  /**
   * Retrieve the keywords of this document, parsed from the comma-separated
   * `keywords` document attribute. Blank entries are dropped.
   * @returns {string[]} The keywords, or an empty array if no keywords are defined.
   */
  keywords() {
    const val = this.attributes.keywords
    if (val == null) return []
    return String(val)
      .split(',')
      .map((kw) => strip(kw))
      .filter((kw) => kw !== '')
  }

  isNotitle() {
    return 'notitle' in this.attributes
  }
  isNoheader() {
    return 'noheader' in this.attributes
  }
  isNofooter() {
    return 'nofooter' in this.attributes
  }

  firstSection() {
    return (
      this.header ?? this.blocks.find((b) => b.context === 'section') ?? null
    )
  }

  hasHeader() {
    return this.header != null
  }

  /**
   * Append a child Block, assigning index if it's a section.
   * @param {Object} block
   * @returns {Object} The appended block.
   */
  append(block) {
    if (block.context === 'section') this.assignNumeral(block)
    return super.append(block)
  }

  /**
   * @private
   * Called by parser after parsing header, before parsing body.
   */
  finalizeHeader(unrootedAttributes, headerValid = true) {
    this._clearPlaybackAttributes(unrootedAttributes)
    this._saveAttributes()
    if (!headerValid) unrootedAttributes['invalid-header'] = true
    return unrootedAttributes
  }

  /**
   * Replay attribute assignments from block attributes.
   * @param {Object} blockAttributes
   */
  playbackAttributes(blockAttributes) {
    const entries = getAttributeEntries(blockAttributes)
    if (!entries) return
    for (const entry of entries) {
      if (entry.negate) {
        delete this.attributes[entry.name]
      } else {
        this.attributes[entry.name] = entry.value
      }
    }
  }

  /**
   * Set the specified attribute if not locked, applying attribute value substitutions.
   * @param {string} name
   * @param {string} [value='']
   * @returns {string|null} The substituted value, or `null` if the attribute is locked.
   */
  setAttribute(name, value = '') {
    return this._setAttributeInternal(name, value, false)
  }

  /**
   * Delete the specified attribute if not locked.
   * @param {string} name
   * @returns {boolean} True if deleted, false if locked.
   */
  deleteAttribute(name) {
    if (this.isAttributeLocked(name)) return false
    delete this.attributes[name]
    // NOTE if _headerAttributes is set, we're beyond the document header
    if (!this._headerAttributes) {
      this._attributesModified.add(name)
      if (name === 'compat-mode') this.compatMode = false
    }
    return true
  }

  /**
   * Check if the attribute is locked (set via attribute overrides).
   * @param {string} name
   * @returns {boolean}
   */
  isAttributeLocked(name) {
    return Object.hasOwn(this._attributeOverrides, name)
  }

  /** @deprecated Use isAttributeLocked instead. */
  attributeLocked(name) {
    return this.isAttributeLocked(name)
  }

  /**
   * Assign a value to the specified attribute in the document header.
   * @param {string} name
   * @param {string} [value='']
   * @param {boolean} [overwrite=true]
   * @returns {boolean} False if the attribute exists and overwrite is false.
   */
  setHeaderAttribute(name, value = '', overwrite = true) {
    const target = this._headerAttributes ?? this.attributes
    if (!overwrite && Object.hasOwn(target, name)) return false
    target[name] = value
    return true
  }

  /**
   * Convert the parsed document to its output format (HTML5 by default).
   *
   * If `parse()` has not been called yet, it is called automatically.
   *
   * @param {Object} [opts={}] - Conversion options.
   * @param {boolean} [opts.standalone] - When `true`, wraps output in a full
   *   document shell (html/head/body). Defaults to the `standalone` option
   *   passed at load time (which itself defaults to `true`).
   * @param {string} [opts.outfile] - Path of the output file; stored as the
   *   `outfile` document attribute during conversion.
   * @param {string} [opts.outdir] - Directory of the output file; stored as the
   *   `outdir` document attribute during conversion.
   * @returns {Promise<string>} The converted output string.
   *
   * @example <caption>Embedded HTML (no html/head/body wrapper)</caption>
   * const doc = await Document.create('= Hello\nWorld', {})
   * const html = await doc.convert({ standalone: false })
   *
   * @example <caption>Full standalone HTML page</caption>
   * const html = await doc.convert({ standalone: true })
   */
  async convert(opts = {}) {
    if (this._timings) this._timings.start('convert')
    await this.parse()
    // From here on, ListItem#text / Table.Cell#text may safely resolve a pending footnote
    // index placeholder to its real, document-order number (see the field comment on
    // _converting) since we're now walking the tree in real document order.
    this._converting = true
    try {
      // Pre-compute AsciiDoc table cell content now that parse is done:
      // callouts are rewound and all refs are registered.
      if (!this.parentDocument) await this._convertAsciiDocCells()
      // Substitute the titles deferred during parse, as Ruby does lazily on convert.
      for (const block of this._deferredTitleBlocks.splice(0)) {
        await block.precomputeTitle()
      }
      if (this.safe < SafeMode.SERVER && Object.keys(opts).length > 0) {
        if (!opts.outfile) delete this.attributes.outfile
        else this.attributes.outfile = opts.outfile
        if (!opts.outdir) delete this.attributes.outdir
        else this.attributes.outdir = opts.outdir
      }

      let output
      if (this.doctype === 'inline') {
        const block = this.blocks[0] ?? this.header
        if (block) {
          if (
            block.contentModel === 'compound' ||
            block.contentModel === 'empty'
          ) {
            this.logger.warn(
              'no inline candidate; use the inline doctype to convert a single paragraph, verbatim, or raw block'
            )
          } else {
            output = await block.content()
          }
        }
      } else {
        let transform
        if ('standalone' in opts) {
          transform = opts.standalone ? 'document' : 'embedded'
        } else if ('header_footer' in opts) {
          transform = opts.header_footer ? 'document' : 'embedded'
        } else {
          transform = this.options.standalone ? 'document' : 'embedded'
        }
        output = await this.converter.convert(this, transform)
      }

      if (!this.parentDocument && this.extensions?.hasPostprocessors?.()) {
        for (const ext of this.extensions.postprocessors()) {
          output = await ext.processMethod(this, output)
        }
      }

      return output
    } finally {
      this._converting = false
      if (this._timings) this._timings.record('convert')
    }
  }

  /** @deprecated Use convert instead. */
  render(opts = {}) {
    return this.convert(opts)
  }

  /**
   * Write converted output to a file path or a writable stream.
   *
   * When `target` is a **string**, the output is written to that file path using
   * `node:fs/promises.writeFile`.
   * When `target` is a **writable stream** (has a `.write()` method), the output
   * is written to the stream in two chunks (content + newline).
   * When the converter itself implements `write()`, that method is called instead.
   *
   * @param {string} output - The converted output string returned by {@link convert}.
   * @param {string|import('stream').Writable} target - File path or writable stream.
   * @returns {Promise<void>}
   *
   * @example <caption>Write to a file</caption>
   * const output = await doc.convert()
   * await doc.write(output, 'out/index.html')
   *
   * @example <caption>Write to a stream</caption>
   * await doc.write(output, process.stdout)
   */
  async write(output, target) {
    if (this._timings) this._timings.start('write')
    if (typeof this.converter.write === 'function') {
      this.converter.write(output, target)
    } else {
      if (target && typeof target.write === 'function') {
        if (output && output.length > 0) {
          target.write(output.replace(/\n$/, ''))
          target.write(LF)
        }
      } else {
        try {
          const { writeFile } = await import('node:fs/promises')
          await writeFile(target, output ?? '', 'utf8')
        } catch {}
      }
      if (
        this.backend === 'manpage' &&
        typeof target === 'string' &&
        typeof this.converter.constructor?.writeAlternatePages === 'function'
      ) {
        await this.converter.constructor.writeAlternatePages(
          this.attributes.mannames,
          this.attributes.manvolnum,
          target
        )
      }
    }
    if (this._timings) this._timings.record('write')
  }

  async content() {
    delete this.attributes.title
    return super.content()
  }

  /**
   * Read the docinfo file(s) for inclusion in the document template.
   * @param {string} [location='head'] - 'head' or 'footer'.
   * @param {string|null} [suffix=null] - File suffix override.
   * @returns {Promise<string>} Combined docinfo content.
   */
  async docinfo(location = 'head', suffix = null) {
    let content = null
    if (this.safe < SafeMode.SECURE) {
      const qualifier = location !== 'head' ? `-${location}` : ''
      suffix ??= this.outfilesuffix

      let docinfo = this.attributes.docinfo
      if (!docinfo) {
        if ('docinfo2' in this.attributes) {
          docinfo = ['private', 'shared']
        } else if ('docinfo1' in this.attributes) {
          docinfo = ['shared']
        } else {
          docinfo = docinfo != null ? ['private'] : null
        }
      } else {
        docinfo = docinfo.split(',').map((k) => strip(k))
      }

      if (docinfo) {
        content = []
        const docinfoFile = `docinfo${qualifier}${suffix}`
        const docinfoDir = this.attributes.docinfodir
        const docinfoSubs = this._resolveDocinfoSubs()

        const hasShared =
          docinfo.includes('shared') || docinfo.includes(`shared-${location}`)
        if (hasShared) {
          const path = this.normalizeSystemPath(docinfoFile, docinfoDir)
          const shared = await this.readAsset(path, { normalize: true })
          if (shared != null)
            content.push(await this.applySubs(shared, docinfoSubs))
        }

        const docname = this.attributes.docname
        const hasPrivate =
          docname &&
          (docinfo.includes('private') ||
            docinfo.includes(`private-${location}`))
        if (hasPrivate) {
          const path = this.normalizeSystemPath(
            `${docname}-${docinfoFile}`,
            docinfoDir
          )
          const priv = await this.readAsset(path, { normalize: true })
          if (priv != null)
            content.push(await this.applySubs(priv, docinfoSubs))
        }
      }
    }

    if (this.extensions && this.hasDocinfoProcessors(location)) {
      const extContent = []
      for (const ext of this._docinfoProcessorExtensions[location]) {
        const result = await ext.processMethod(this)
        if (result != null) extContent.push(result)
      }
      return (content ?? []).concat(extContent).join(LF)
    }
    return content ? content.join(LF) : ''
  }

  /**
   * @param {string} [location='head'] A location for checking docinfo extensions at a given location (head or footer).
   * @returns {boolean} True if docinfo processors are registered for the given location.
   */
  hasDocinfoProcessors(location = 'head') {
    if (location in this._docinfoProcessorExtensions) {
      return this._docinfoProcessorExtensions[location] !== false
    }
    if (this.extensions?.hasDocinfoProcessors?.(location)) {
      const exts = this.extensions.docinfoProcessors(location)
      this._docinfoProcessorExtensions[location] = exts || false
      return !!exts
    }
    this._docinfoProcessorExtensions[location] = false
    return false
  }

  // ── JavaScript-style accessors ────────────────────────────────────────────────

  /** @returns {string|null} The document title. */
  getTitle() {
    return this.title
  }

  /** @param {string} val */
  setTitle(val) {
    this.title = val
  }

  /**
   * @deprecated Use {@link getDocumentTitle} instead.
   * @see getDocumentTitle
   */
  getDoctitle(opts = {}) {
    return this.doctitle(opts)
  }

  /**
   * Resolve the primary title for the document.
   *
   * Searches the following locations in order, returning the first non-empty value:
   * - document-level attribute named `title`
   * - header title (the document title)
   * - title of the first section
   * - document-level attribute named `untitled-label` (if `opts.use_fallback` is set)
   *
   * If no value can be resolved, `null` is returned.
   *
   * If `opts.partition` is specified, the value is parsed into a {@link DocumentTitle} object.
   * If `opts.sanitize` is specified, XML elements are removed from the value.
   * @param {Object} [opts={}]
   * @param {boolean} [opts.partition] - Parse the title into a {@link DocumentTitle} with main and subtitle parts.
   * @param {boolean} [opts.sanitize] - Strip XML/HTML elements from the resolved title.
   * @param {boolean} [opts.use_fallback] - Fall back to the `untitled-label` attribute if no title is found.
   * @returns {string|DocumentTitle|null} The resolved title, or null if none found.
   */
  getDocumentTitle(opts = {}) {
    return this.doctitle(opts)
  }

  /** @returns {string} The captioned title. */
  getCaptionedTitle() {
    return this.captionedTitle()
  }

  /** @returns {string} The document type (e.g. 'article', 'book'). */
  getDoctype() {
    return this.doctype
  }

  /** @returns {string} The backend name (e.g. 'html5', 'docbook5'). */
  getBackend() {
    return this.backend
  }

  /**
   * @returns {number} The safe mode level as a numeric value.
   * Corresponds to {@link SafeMode}: unsafe (0), safe (1), server (10), secure (20).
   */
  getSafe() {
    return this.safe
  }

  /**
   * Get the AsciiDoc compatibility mode flag.
   *
   * Enabling this attribute activates the following syntax changes:
   * - single quotes as constrained emphasis formatting marks
   * - single backticks parsed as inline literal, formatted as monospace
   * - single plus parsed as constrained, monospaced inline formatting
   * - double plus parsed as constrained, monospaced inline formatting
   * @returns {boolean} True if compat mode is enabled.
   */
  getCompatMode() {
    return this.compatMode
  }

  /** @returns {boolean} True if sourcemap is enabled. */
  getSourcemap() {
    return this.sourcemap
  }

  /** @param {boolean} val */
  setSourcemap(val) {
    this.sourcemap = val
  }

  /** @returns {string} The output file suffix (e.g. '.html'). */
  getOutfilesuffix() {
    return this.outfilesuffix
  }

  /** @returns {Object} The frozen options object. */
  getOptions() {
    return this.options
  }

  /** @returns {Object} The converter instance. */
  getConverter() {
    return this.converter
  }

  /**
   * Set the converter instance for this document.
   * @param {Object} converter - The converter instance.
   */
  setConverter(converter) {
    this.converter = converter
  }

  /** @returns {string|null} The raw AsciiDoc source. */
  getSource() {
    return this.source()
  }

  /** @returns {string[]|null} The source lines. */
  getSourceLines() {
    return this.sourceLines()
  }

  /** @returns {Object} The preprocessor reader. */
  getReader() {
    return this.reader
  }

  /** @returns {Footnote[]} The registered footnotes. */
  getFootnotes() {
    return this.footnotes
  }

  /** @returns {Object} The callouts registry. */
  getCallouts() {
    return this.callouts
  }

  /** @returns {Object} The asset catalog. */
  getCatalog() {
    return this.catalog
  }

  /** @returns {Object} The counters map. */
  getCounters() {
    return this._counters
  }

  /** @returns {string|null} The first author name. */
  getAuthor() {
    return this.author
  }

  /** @returns {Author[]} All document authors. */
  getAuthors() {
    return this.authors()
  }

  /** @returns {string[]} The document keywords. */
  getKeywords() {
    return this.keywords()
  }

  /** @returns {string} The base directory path. */
  getBaseDir() {
    return this.baseDir
  }

  /** @returns {RevisionInfo} The revision information. */
  getRevisionInfo() {
    const attrs = this.attributes
    return new RevisionInfo(
      attrs.revnumber ?? null,
      attrs.revdate ?? null,
      attrs.revremark ?? null
    )
  }

  /** @returns {Object|null} The extensions registry. */
  getExtensions() {
    return this.extensions
  }

  /** @returns {Object|undefined} The parent table cell of this nested document, or undefined if not nested in an AsciiDoc table cell. */
  getParentCell() {
    return this.parentCell ?? undefined
  }

  /** @returns {Document|undefined} The parent document, or undefined for root documents. */
  getParentDocument() {
    return this.parentDocument ?? undefined
  }

  /**
   * Get the parent node of this node.
   * Always returns undefined for a root Document (Document is its own internal parent).
   * @returns {undefined}
   */
  getParent() {
    return undefined
  }

  /** @returns {Object|null} The syntax highlighter instance. */
  getSyntaxHighlighter() {
    return this.syntaxHighlighter
  }

  /** @returns {Object} The id→node reference map. */
  getRefs() {
    return this.catalog.refs
  }

  /** @returns {ImageReference[]} The registered image references. */
  getImages() {
    return this.catalog.images
  }

  /** @returns {string[]} The registered links. */
  getLinks() {
    return this.catalog.links
  }

  /** @returns {Object|null} The level-0 Section (document header). */
  getHeader() {
    return this.header
  }

  /** @returns {boolean} True if the basebackend attribute is set. */
  isBasebackend() {
    return !!this.attributes.basebackend
  }

  /** @returns {Object} The asset catalog (alias for getCatalog). */
  getReferences() {
    return this.catalog
  }

  /** @returns {string|undefined} The revision date. */
  getRevisionDate() {
    return this.attributes.revdate ?? undefined
  }

  /** @returns {string|undefined} The revision date (alias for getRevisionDate). */
  getRevdate() {
    return this.attributes.revdate ?? undefined
  }

  /** @returns {string|undefined} The revision number. */
  getRevisionNumber() {
    return this.attributes.revnumber ?? undefined
  }

  /** @returns {string|undefined} The revision remark. */
  getRevisionRemark() {
    return this.attributes.revremark ?? undefined
  }

  /** @returns {boolean} True if any revision info is set. */
  hasRevisionInfo() {
    return !this.getRevisionInfo().isEmpty()
  }

  /** @returns {boolean} True if the notitle attribute is set. */
  getNotitle() {
    return this.isNotitle()
  }

  /** @returns {boolean} True if the noheader attribute is set. */
  getNoheader() {
    return this.isNoheader()
  }

  /** @returns {boolean} True if the nofooter attribute is set. */
  getNofooter() {
    return this.isNofooter()
  }

  /** Restore attributes to their saved header state. */
  restoreAttributes() {
    if (!this.parentDocument) this.catalog.callouts.rewind()
    const toRestore = this._headerAttributes
    if (toRestore) {
      for (const key of Object.keys(this.attributes)) {
        if (!Object.hasOwn(toRestore, key)) delete this.attributes[key]
      }
      Object.assign(this.attributes, toRestore)
    }
  }

  /**
   * @param {string} [location='head']
   * @param {string} [suffix]
   * @returns {Promise<string>}
   */
  async getDocinfo(location = 'head', suffix = undefined) {
    return this.docinfo(location, suffix)
  }

  /**
   * Delete the specified attribute if not locked.
   * @param {string} name - The attribute name to remove.
   * @returns {string|undefined} The previous value, or undefined if not present or locked.
   */
  removeAttribute(name) {
    const prev = Object.hasOwn(this.attributes, name)
      ? this.attributes[name]
      : undefined
    this.deleteAttribute(name)
    return prev
  }

  toString() {
    return `#<Document {doctype: '${this.doctype}', doctitle: ${JSON.stringify(this.header?.title ?? null)}, blocks: ${this.blocks.length}}>`
  }

  // ── Private methods ─────────────────────────────────────────────────────────

  /**
   * @private
   * @internal
   * Set the specified attribute without applying attribute value substitutions.
   * Used internally by the parser when the value is already resolved.
   * @param {string} name
   * @param {string} [value='']
   * @returns {string|null} The value as-is, or `null` if the attribute is locked.
   */
  _setAttributeRaw(name, value = '') {
    return this._setAttributeInternal(name, value, true)
  }

  /**
   * @private
   * @internal
   */
  _setAttributeInternal(name, value, skipSubs) {
    if (this.isAttributeLocked(name)) return null
    if (!skipSubs && value && value !== '')
      value = this._applyAttributeValueSubs(value)
    if (this._headerAttributes) {
      // Beyond the document header; only update live attributes, not the header snapshot.
      this.attributes[name] = value
    } else {
      switch (name) {
        case 'backend':
          this._updateBackendAttributes(
            value,
            this._attributesModified.delete('htmlsyntax') &&
              value === this.backend
          )
          break
        case 'compat-mode':
          this.compatMode = true
          this.attributes[name] = value
          break
        case 'doctype':
          this._updateDoctypeAttributes(value)
          break
        default:
          this.attributes[name] = value
      }
      this._attributesModified.add(name)
    }
    return value
  }

  /**
   * @private
   * @internal
   * Walk the block tree in document order and pre-compute the content of
   * every AsciiDoc-style table cell. Must be called AFTER parse() has finished so
   * that (a) callouts.rewind() has been called and (b) all cross-references from
   * the main document are already registered in the catalog.
   */
  async _convertAsciiDocCells(block = this) {
    // dlist.blocks is an array of [[term, ...], item_or_null] pairs, so flatten
    // the pairs to visit the blocks attached to each description.
    const children =
      block.context === 'dlist'
        ? (block.blocks ?? []).flat(2).filter(Boolean)
        : (block.blocks ?? [])
    for (const child of children) {
      if (child.context === 'table') {
        for (const section of ['head', 'body', 'foot']) {
          for (const row of child.rows[section] ?? []) {
            for (const cell of row) {
              if (
                cell.style === 'asciidoc' &&
                cell._innerDocument &&
                cell._innerContent == null
              ) {
                // Recurse into the inner document first so that AsciiDoc cells
                // of any nested table have their content computed before the
                // inner document (and the nested table) is rendered.
                await this._convertAsciiDocCells(cell._innerDocument)
                cell._innerContent = await cell._innerDocument.convert()
              }
            }
          }
        }
      } else {
        await this._convertAsciiDocCells(child)
      }
    }
  }

  /**
   * @private
   * Sync version: applies only synchronous subs (specialcharacters, attributes, replacements).
   * Used by setAttribute() which must remain sync for the {set:...} inline directive path.
   * Async subs (quotes, macros, …) in pass macros are handled by _applyAttributeEntryValueSubs.
   */
  _applyAttributeValueSubs(value) {
    const m = value.match(AttributeEntryPassMacroRx)
    if (m) {
      let result = m[2] ?? ''
      if (m[1]) {
        const subs = this.resolvePassSubs(m[1])
        if (subs) {
          for (const sub of subs) {
            if (sub === 'specialcharacters')
              result = this.subSpecialchars(result)
            else if (sub === 'attributes') result = this.subAttributes(result)
            else if (sub === 'replacements')
              result = this.subReplacements(result)
          }
        }
      }
      return this._maxAttributeValueSize != null
        ? _limitBytesize(result, this._maxAttributeValueSize)
        : result
    }
    const result = this.applyHeaderSubs(value)
    return this._maxAttributeValueSize != null
      ? _limitBytesize(result, this._maxAttributeValueSize)
      : result
  }

  /**
   * @private
   * Async version: applies all subs including async ones (quotes, macros, …).
   * Used by processAttributeEntry() which can await the result.
   */
  async _applyAttributeEntryValueSubs(value) {
    const m = value.match(AttributeEntryPassMacroRx)
    if (m) {
      let result = m[2] ?? ''
      if (m[1]) {
        const subs = this.resolvePassSubs(m[1])
        if (subs) result = await this.applySubs(result, subs)
      }
      return this._maxAttributeValueSize != null
        ? _limitBytesize(result, this._maxAttributeValueSize)
        : result
    }
    const result = this.applyHeaderSubs(value)
    return this._maxAttributeValueSize != null
      ? _limitBytesize(result, this._maxAttributeValueSize)
      : result
  }

  /**
   * @private
   * Resolve the list of substitutions to apply to docinfo files.
   *
   * Resolves subs from the `docinfosubs` document attribute if present,
   * otherwise returns `['attributes']` as the default.
   * @returns {string[]} The list of substitutions to apply.
   */
  _resolveDocinfoSubs() {
    return 'docinfosubs' in this.attributes
      ? this.resolveSubs(this.attributes.docinfosubs, 'block', null, 'docinfo')
      : ['attributes']
  }

  /**
   * @private
   * Restore the document attributes to a previously captured snapshot, discarding any
   * body-level (re)assignments replayed while pre-computing text. Mirrors Ruby's
   * restore_attributes-before-convert invariant.
   * @param {Object} snapshot - The attributes snapshot to restore.
   */
  _restoreAttributeSnapshot(snapshot) {
    for (const key of Reflect.ownKeys(this.attributes))
      delete this.attributes[key]
    Object.assign(this.attributes, snapshot)
  }

  /**
   * @private
   * Walk the block tree and pre-compute all async text values.
   * Handles titles (AbstractBlock), list item text, table cell text, and reftexts.
   *
   * Runs in two passes (see {@link parse}): with `resolveContent` false only titles and
   * reftexts are substituted (so the reftext→id map can be built); with `resolveContent`
   * true the list item / table cell / dlist text is substituted, resolving any natural
   * cross-references against the now-complete map. Title/reftext pre-computation is
   * idempotent (results are cached), so running it in both passes is a no-op the second time.
   * @param {AbstractBlock} block - The block to resolve.
   * @param {boolean} resolveContent - Whether to substitute list item / cell / dlist text.
   */
  async _resolveAllTexts(block, resolveContent) {
    // Replay this block's attribute entries (in document order, since the walk is
    // depth-first pre-order like conversion) so that body-level attribute assignments
    // and reassignments are in scope when the block's — and its descendants' and later
    // siblings' — title / list item / table cell / reftext values are substituted.
    // Mirrors AbstractBlock#convert, which calls playbackAttributes before converting.
    this.playbackAttributes(block.attributes)
    // The header section lives outside document.blocks; pre-compute its title here so
    // that doc.doctitle() returns the fully-substituted title (with replacements applied,
    // e.g. ' → &#8217;) rather than the header-subs-only fallback.
    if (block === this && this.header) {
      await this.header.precomputeTitle?.()
    }
    // Skip title pre-computation for blocks with an explicit empty id ([id=]).
    // In Ruby, apply_title_subs is lazy: it is never called during parsing for such
    // blocks because section.title is never accessed.  An explicit empty id is
    // distinguished by block.attributes.id === '' (the AttributeList parser preserves it).
    // The title is substituted at convert time instead (see convert()).
    if (block.attributes?.id !== '') {
      await block.precomputeTitle?.()
    } else if (block.precomputeTitle) {
      this._deferredTitleBlocks.push(block)
    }
    await block.precomputeReftext?.()
    const ctx = block.context
    if (ctx === 'dlist') {
      // dlist.blocks is an array of [[term, ...], item_or_null] pairs.
      for (const [terms, item] of block.blocks ?? []) {
        for (const term of terms ?? []) {
          if (resolveContent) await term.precomputeText?.()
          await this._resolveAllTexts(term, resolveContent)
        }
        if (item) {
          if (resolveContent) await item.precomputeText?.()
          await this._resolveAllTexts(item, resolveContent)
        }
      }
    } else if (ctx === 'table') {
      for (const row of [
        ...(block.rows?.head ?? []),
        ...(block.rows?.body ?? []),
        ...(block.rows?.foot ?? []),
      ]) {
        for (const cell of row) {
          if (resolveContent) await cell.precomputeText?.()
          await cell.precomputeReftext?.()
        }
      }
    } else {
      for (const child of block.blocks ?? []) {
        if (resolveContent) await child.precomputeText?.()
        await this._resolveAllTexts(child, resolveContent)
      }
    }
  }

  /**
   * @private
   * Build the options passed to the converter factory.
   * @param {string|null} [delegateBackend] - An optional delegate backend.
   * @param {string} [htmlsyntax] - The HTML syntax (defaults to the htmlsyntax attribute).
   * @returns {Object}
   */
  _converterOptions(delegateBackend, htmlsyntax = this.attributes.htmlsyntax) {
    const opts = this.options
    const converterOpts = { document: this, htmlsyntax }
    if (opts.template_dirs || opts.template_dir) {
      converterOpts.template_dirs = [].concat(
        opts.template_dirs ?? opts.template_dir
      )
      converterOpts.template_cache = opts.template_cache ?? true
      converterOpts.template_engine = opts.template_engine
      converterOpts.template_engine_options = opts.template_engine_options
      converterOpts.eruby = opts.eruby
      converterOpts.safe = this.safe
      if (delegateBackend) converterOpts.delegate_backend = delegateBackend
    }
    return converterOpts
  }

  /**
   * @private
   * @internal
   * Prepare the converter for a backend that is about to be assigned to this document.
   *
   * The converter is created synchronously when the backend attribute is assigned, but the
   * module of a built-in converter and the templates can only be loaded asynchronously. This
   * method loads them ahead of the assignment and keeps the converter for {@link _createConverter}.
   * The caller must invoke {@link _discardPreparedConverter} once the attribute is assigned.
   *
   * @param {string} value - The value of the backend attribute.
   * @returns {Promise<void>}
   */
  async _prepareConverter(value) {
    const opts = this.options
    const { backend, delegateBackend, htmlsyntax } = resolveBackend(value)
    /** @private @internal */
    this._preparedConverter = undefined
    const factory = converterFactoryFor(backend, opts)
    if (!(opts.template_dirs || opts.template_dir)) {
      if (factory === Converter) await Converter.create(backend)
      return
    }
    if (typeof factory.create !== 'function') return
    const converter = await factory.create(
      backend,
      this._converterOptions(
        delegateBackend,
        htmlsyntax === 'xml'
          ? 'xml'
          : (this.attributes.htmlsyntax ?? htmlsyntax)
      )
    )
    if (converter) this._preparedConverter = { backend, converter }
  }

  /**
   * @private
   * @internal
   * Discard the converter prepared by {@link _prepareConverter} if it was not used.
   */
  _discardPreparedConverter() {
    this._preparedConverter = undefined
  }

  /**
   * @private
   * Create and initialize an instance of the converter for this document.
   * @param {string} backend - The backend name (e.g. 'html5', 'docbook5').
   * @param {string} [delegateBackend] - An optional delegate backend to use when resolving the converter.
   */
  _createConverter(backend, delegateBackend) {
    const opts = this.options
    if (!this.converter && opts._preCreatedConverter) {
      return opts._preCreatedConverter
    }
    const prepared = this._preparedConverter
    if (prepared) {
      this._preparedConverter = undefined
      if (prepared.backend === backend && prepared.converter) {
        return prepared.converter
      }
    }
    const converterOpts = this._converterOptions(delegateBackend)
    return converterFactoryFor(backend, opts).createSync(backend, converterOpts)
  }

  /**
   * Delete any attributes stored for playback
   * @param attributes
   * @private
   * @internal
   */
  _clearPlaybackAttributes(attributes) {
    delete attributes[ATTR_ENTRIES_KEY]
  }

  /**
   * Branch the attributes so that the original state can be restored
   * at a future time.
   * @returns the duplicated attributes, which will later be restored
   * @private
   * @internal
   */
  _saveAttributes() {
    const attrs = this.attributes
    if (!('doctitle' in attrs)) {
      const dt = this.doctitle()
      if (dt != null) attrs.doctitle = dt
    }
    this.id ??= attrs['css-signature'] ?? null

    // Handle toc / toc2
    // NOTE: delete toc/toc2 from attrs first; only re-add specific placement/position attrs
    let tocVal
    if ('toc2' in attrs) {
      delete attrs.toc2
      tocVal = 'left'
    } else if ('toc' in attrs) {
      tocVal = attrs.toc
      delete attrs.toc
    }
    if (tocVal != null) {
      const tocPlacementVal = attrs['toc-placement'] ?? 'macro'
      const tocPositionVal =
        tocPlacementVal !== 'auto' ? tocPlacementVal : attrs['toc-position']
      if (tocVal !== '' || tocPositionVal) {
        const defaultTocPosition = 'left'
        let defaultTocClass = 'toc2'
        const position = !tocPositionVal
          ? tocVal || defaultTocPosition
          : tocPositionVal
        attrs['toc-placement'] = 'auto'
        switch (position) {
          case 'left':
          case '<':
          case '&lt;':
            attrs['toc-position'] = 'left'
            break
          case 'right':
          case '>':
          case '&gt;':
            attrs['toc-position'] = 'right'
            break
          case 'top':
          case '^':
            attrs['toc-position'] = 'top'
            break
          case 'bottom':
          case 'v':
            attrs['toc-position'] = 'bottom'
            break
          case 'preamble':
          case 'macro':
            attrs['toc-position'] = 'content'
            attrs['toc-placement'] = position
            defaultTocClass = null
            break
          default:
            delete attrs['toc-position']
            defaultTocClass = null
        }
        if (defaultTocClass) attrs['toc-class'] ??= defaultTocClass
      }
      attrs.toc = ''
    }

    const iconsVal = attrs.icons
    if (iconsVal != null && !('icontype' in attrs)) {
      if (iconsVal !== '' && iconsVal !== 'font') {
        attrs.icons = ''
        if (iconsVal !== 'image') attrs.icontype = iconsVal
      }
    }

    if (this.compatMode && 'language' in attrs) {
      attrs['source-language'] = attrs.language
    }

    if (!this.parentDocument) {
      const basebackend = attrs.basebackend
      if (basebackend === 'html') {
        const syntaxHlName = attrs['source-highlighter']
        if (syntaxHlName && !attrs[`${syntaxHlName}-unavailable`]) {
          // SyntaxHighlighter — optional integration, handle gracefully
          try {
            const factory = this.options.syntax_highlighter_factory
            const syntaxHls = this.options.syntax_highlighters
            if (factory) {
              this.syntaxHighlighter = factory.create(
                syntaxHlName,
                this.backend,
                { document: this }
              )
            } else if (syntaxHls) {
              this.syntaxHighlighter = new DefaultFactoryProxy(
                syntaxHls,
                SyntaxHighlighter
              ).create(syntaxHlName, this.backend, { document: this })
            } else {
              this.syntaxHighlighter = SyntaxHighlighter.create(
                syntaxHlName,
                this.backend,
                { document: this }
              )
            }
          } catch {}
        }
      } else if (basebackend === 'docbook') {
        if (
          !this.isAttributeLocked('toc') &&
          !this._attributesModified.has('toc')
        ) {
          attrs.toc = ''
        }
        if (
          !this.isAttributeLocked('sectnums') &&
          !this._attributesModified.has('sectnums')
        ) {
          attrs.sectnums = ''
        }
      }
      this.outfilesuffix = attrs.outfilesuffix ?? null

      for (const name of FLEXIBLE_ATTRIBUTES) {
        const _fv = this._attributeOverrides[name]
        if (name in this._attributeOverrides && _fv != null && _fv !== false) {
          delete this._attributeOverrides[name]
        }
      }
    }

    this._headerAttributes = lookupTable(attrs)
  }

  /**
   * Assign the local and document datetime attributes, which includes localdate, localyear, localtime,
   * localdatetime, docdate, docyear, doctime, and docdatetime. Honor the SOURCE_DATE_EPOCH environment variable, if set.
   * @param attrs
   * @param inputMtime
   * @private
   * @internal
   */
  _fillDatetimeAttributes(attrs, inputMtime) {
    const sourceDateEpoch =
      typeof process !== 'undefined' ? process.env.SOURCE_DATE_EPOCH : null
    const now =
      sourceDateEpoch && sourceDateEpoch !== ''
        ? new Date(parseInt(sourceDateEpoch, 10) * 1000)
        : new Date()

    let localdate = attrs.localdate
    if (localdate != null) {
      attrs.localyear ??=
        localdate.indexOf('-') === 4 ? localdate.slice(0, 4) : null
    } else {
      localdate = attrs.localdate = _formatDate(now)
      attrs.localyear ??= String(now.getFullYear())
    }
    const localtime = (attrs.localtime ??= _formatTime(now))
    attrs.localdatetime ??= `${localdate} ${localtime}`

    const effectiveMtime =
      sourceDateEpoch && sourceDateEpoch !== ''
        ? now
        : inputMtime instanceof Date
          ? inputMtime
          : now

    let docdate = attrs.docdate
    if (docdate != null) {
      attrs.docyear ??= docdate.indexOf('-') === 4 ? docdate.slice(0, 4) : null
    } else {
      docdate = attrs.docdate = _formatDate(effectiveMtime)
      attrs.docyear ??= String(effectiveMtime.getFullYear())
    }
    const doctime = (attrs.doctime ??= _formatTime(effectiveMtime))
    attrs.docdatetime ??= `${docdate} ${doctime}`
  }

  /**
   * Update the backend attributes to reflect a change in the active backend.
   *
   * This method also handles updating the related doctype attributes if the
   * doctype attribute is assigned at the time this method is called.
   *
   * @param newBackend
   * @param init
   * @returns {undefined|*} the resolved String backend if updated, nothing otherwise.
   * @private
   * @internal
   */
  _updateBackendAttributes(newBackend, init = false) {
    if (!init && newBackend === this.backend) return undefined
    const currentBackend = this.backend
    const attrs = this.attributes
    const currentBasebackend = attrs.basebackend
    const currentDoctype = this.doctype

    const resolved = resolveBackend(newBackend)
    const delegateBackend = resolved.delegateBackend
    newBackend = resolved.backend
    if (resolved.htmlsyntax === 'xml') attrs.htmlsyntax = 'xml'
    else if (resolved.htmlsyntax) attrs.htmlsyntax ??= 'html'

    if (currentDoctype) {
      if (currentBackend) {
        delete attrs[`backend-${currentBackend}`]
        delete attrs[`backend-${currentBackend}-doctype-${currentDoctype}`]
      }
      attrs[`backend-${newBackend}-doctype-${currentDoctype}`] = ''
      attrs[`doctype-${currentDoctype}`] = ''
    } else if (currentBackend) {
      delete attrs[`backend-${currentBackend}`]
    }
    attrs[`backend-${newBackend}`] = ''
    this.backend = attrs.backend = newBackend

    // Create the converter (may be async in some environments; here synchronous)
    const converter = this._createConverter(newBackend, delegateBackend)
    let newBasebackend, newFiletype

    if (converter && typeof converter._getBackendTraits === 'function') {
      // Read the traits object directly rather than the same-named accessor
      // methods. A user converter that declares flat string properties
      // (`converter.outfilesuffix = '.html'`, convention #2) keeps them intact,
      // so callers reading `converter.outfilesuffix` still see the string.
      const traits = converter._getBackendTraits()
      newBasebackend = traits.basebackend
      newFiletype = traits.filetype
      const htmlsyntax = traits.htmlsyntax
      if (htmlsyntax) attrs.htmlsyntax = htmlsyntax
      if (init) {
        attrs.outfilesuffix ??= traits.outfilesuffix
      } else if (!this.isAttributeLocked('outfilesuffix')) {
        attrs.outfilesuffix = traits.outfilesuffix
      }
    } else if (converter) {
      const traits = deriveBackendTraits(newBackend)
      newBasebackend = traits.basebackend
      newFiletype = traits.filetype
      if (init) {
        attrs.outfilesuffix ??= traits.outfilesuffix
      } else if (!this.isAttributeLocked('outfilesuffix')) {
        attrs.outfilesuffix = traits.outfilesuffix
      }
    } else {
      throw new NotImplementedError(
        `asciidoctor: FAILED: missing converter for backend '${newBackend}'. Processing aborted.`
      )
    }
    this.converter = converter

    const currentFiletype = attrs.filetype
    if (currentFiletype) delete attrs[`filetype-${currentFiletype}`]
    attrs.filetype = newFiletype
    attrs[`filetype-${newFiletype}`] = ''

    const pageWidth = DEFAULT_PAGE_WIDTHS[newBasebackend]
    if (pageWidth) {
      attrs.pagewidth = pageWidth
    } else {
      delete attrs.pagewidth
    }

    if (newBasebackend !== currentBasebackend) {
      if (currentDoctype) {
        if (currentBasebackend) {
          delete attrs[`basebackend-${currentBasebackend}`]
          delete attrs[
            `basebackend-${currentBasebackend}-doctype-${currentDoctype}`
          ]
        }
        attrs[`basebackend-${newBasebackend}-doctype-${currentDoctype}`] = ''
      } else if (currentBasebackend) {
        delete attrs[`basebackend-${currentBasebackend}`]
      }
      attrs[`basebackend-${newBasebackend}`] = ''
      attrs.basebackend = newBasebackend
    }
    return newBackend
  }

  /**
   * Update the doctype and backend attributes to reflect a change in the active doctype.
   *
   * @param newDoctype
   * @returns {undefined|*} the String doctype if updated, nothing otherwise.
   * @private
   * @internal
   */
  _updateDoctypeAttributes(newDoctype) {
    if (!newDoctype || newDoctype === this.doctype) return undefined
    const currentBackend = this.backend
    const attrs = this.attributes
    const currentBasebackend = attrs.basebackend
    const currentDoctype = this.doctype
    if (currentDoctype) {
      delete attrs[`doctype-${currentDoctype}`]
      if (currentBackend) {
        delete attrs[`backend-${currentBackend}-doctype-${currentDoctype}`]
        attrs[`backend-${currentBackend}-doctype-${newDoctype}`] = ''
      }
      if (currentBasebackend) {
        delete attrs[
          `basebackend-${currentBasebackend}-doctype-${currentDoctype}`
        ]
        attrs[`basebackend-${currentBasebackend}-doctype-${newDoctype}`] = ''
      }
    } else {
      if (currentBackend)
        attrs[`backend-${currentBackend}-doctype-${newDoctype}`] = ''
      if (currentBasebackend)
        attrs[`basebackend-${currentBasebackend}-doctype-${newDoctype}`] = ''
    }
    attrs[`doctype-${newDoctype}`] = ''
    this.doctype = attrs.doctype = newDoctype
    return newDoctype
  }

  // ── Logging mixin ───────────────────────────────────────────────────────────
  // Declared here (in addition to being installed by applyLogging() below) so
  // that generated .d.ts declarations expose them — applyLogging() mutates the
  // prototype after the class body closes, which tsc's declaration emit can't see.

  /**
   * Build an auto-formatting log message that carries structured source_location
   * (rather than baking it into the text), for use with `this.logger.warn(...)`.
   * The Logging mixin (logging.js) overrides this method on the prototype.
   * @param {string} text
   * @param {{source_location?: any, include_location?: any}} [context={}]
   * @returns {{text: string, source_location?: any, include_location?: any, inspect(): string, toString(): string}}
   */
  messageWithContext(text, context = {}) {
    return Logger.AutoFormattingMessage.attach({ text, ...context })
  }

  /** Alias for {@link messageWithContext} (used in extensions). */
  createLogMessage(text, context = {}) {
    return this.messageWithContext(text, context)
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _expandPath(p) {
  const resolver = new PathResolver()
  const posixed = p.replace(/\\/g, '/')
  if (resolver.absolutePath(posixed)) return resolver.expandPath(posixed)
  return resolver.expandPath(`${resolver.workingDir}/${posixed}`)
}

function _cwd() {
  return typeof process !== 'undefined' ? process.cwd() : '/'
}

function _pad2(n) {
  return String(n).padStart(2, '0')
}

function _formatDate(d) {
  return `${d.getFullYear()}-${_pad2(d.getMonth() + 1)}-${_pad2(d.getDate())}`
}

function _formatTime(d) {
  const offset = -d.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  const hh = _pad2(Math.floor(abs / 60))
  const mm = _pad2(abs % 60)
  return `${_pad2(d.getHours())}:${_pad2(d.getMinutes())}:${_pad2(d.getSeconds())} ${offset === 0 ? 'UTC' : `${sign}${hh}${mm}`}`
}

function _limitBytesize(str, max) {
  const encoded = new TextEncoder().encode(str)
  if (encoded.length <= max) return str
  // Walk back from max to find the last complete UTF-8 character boundary.
  let end = max
  // Back up past continuation bytes (0x80–0xBF).
  while (end > 0 && (encoded[end - 1] & 0xc0) === 0x80) end--
  // If the byte at end-1 is a multibyte start byte, check whether its full
  // sequence fits within max.
  if (end > 0 && (encoded[end - 1] & 0x80) !== 0) {
    const b = encoded[end - 1]
    const charLen = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
    if (end - 1 + charLen > max) {
      end-- // sequence extends past max → exclude this start byte
    } else {
      end = max // sequence fits entirely → restore max
    }
  }
  return new TextDecoder().decode(encoded.slice(0, end))
}

applyLogging(Document.prototype)

Document.Footnote = Footnote
