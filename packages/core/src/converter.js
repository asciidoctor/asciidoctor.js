/** @import { AbstractNode } from './abstract_node.js' */

// ESM conversion of converter.rb
//
// Ruby-to-JavaScript notes:
//   - Ruby module Converter → exported plain object + classes.
//   - Ruby's `include Converter` mixin → JS class extends ConverterBase or implements the interface manually.
//   - BackendTraits Ruby module → plain mixin object applied via applyBackendTraits().
//   - DefaultFactory's thread-safe synchronization → not needed in single-threaded JS.
//   - TemplateConverter / CompositeConverter autoloaded → imported lazily via dynamic import() stubs.
//   - Converter.derive_backend_traits exposed as static function.
//   - DEFAULT_EXTENSIONS / TrailingDigitsRx imported from constants/rx.

import { applyLogging, Logger, LoggerManager } from './logging.js'
import { BACKEND_ALIASES, DEFAULT_EXTENSIONS } from './constants.js'
import { TrailingDigitsRx } from './rx.js'
import { lookupTable } from './helpers.js'

// ── BackendTraits mixin ───────────────────────────────────────────────────────

/**
 * Apply the BackendTraits mixin to a converter instance to give it
 * basebackend/filetype/htmlsyntax/outfilesuffix helpers.
 *
 * @param {object} instance - the converter instance to augment
 */
export function applyBackendTraits(instance) {
  instance._backendTraits = null

  // Install a Ruby-style trait accessor method, but never clobber a flat string
  // property the converter already declared (convention #2). Overwriting e.g.
  // `converter.outfilesuffix = '.html'` with a method would silently turn the
  // author's string into a function; the backend traits stay reachable through
  // `_getBackendTraits()` instead.
  const defineTraitAccessor = (name, fn) => {
    const existing = Object.getOwnPropertyDescriptor(instance, name)
    if (existing && typeof existing.value !== 'function') return
    instance[name] = fn
  }

  defineTraitAccessor('basebackend', function (value = null) {
    if (value != null) {
      const traits = (this._backendTraits ??= {})
      traits.basebackend = value
      // Derive filetype/outfilesuffix/htmlsyntax from the new basebackend when not already set
      // (mirrors Ruby's Converter::Base#derive_backend_traits behaviour)
      const derived = deriveBackendTraits(value)
      if (!traits.outfilesuffix) traits.outfilesuffix = derived.outfilesuffix
      if (!traits.filetype) traits.filetype = derived.filetype
      if (derived.htmlsyntax && !traits.htmlsyntax)
        traits.htmlsyntax = derived.htmlsyntax
      return value
    }
    return this._getBackendTraits().basebackend
  })
  defineTraitAccessor('filetype', function (value = null) {
    if (value != null) return (this._getBackendTraits().filetype = value)
    return this._getBackendTraits().filetype
  })
  defineTraitAccessor('htmlsyntax', function (value = null) {
    if (value != null) return (this._getBackendTraits().htmlsyntax = value)
    return this._getBackendTraits().htmlsyntax
  })
  defineTraitAccessor('outfilesuffix', function (value = null) {
    if (value != null) return (this._getBackendTraits().outfilesuffix = value)
    return this._getBackendTraits().outfilesuffix
  })
  instance.supportsTemplates = function (value = true) {
    this._getBackendTraits().supportsTemplates = value
  }
  instance.supportsTemplates.call = (value = true) =>
    instance.supportsTemplates(value)
  instance.hasSupportsTemplates = function () {
    return !!this._getBackendTraits().supportsTemplates
  }
  instance.initBackendTraits = function (value = null) {
    this._backendTraits = value ?? {}
  }
  instance._getBackendTraits = function (basebackend = null) {
    return (this._backendTraits ??= deriveBackendTraits(
      this.backend,
      basebackend
    ))
  }
  instance.backendInfo = instance._getBackendTraits
}

// ── Converter.derive_backend_traits ──────────────────────────────────────────

/**
 * Derive the backend traits object from a backend name.
 *
 * @param {string} backend - the backend name (e.g. 'html5', 'docbook5')
 * @param {string|null} [basebackend=null] - optional explicit base backend
 * @returns {{ basebackend: string, filetype: string, outfilesuffix: string, htmlsyntax?: string }}
 */
export function deriveBackendTraits(backend, basebackend = null) {
  if (!backend) return {}
  const base = basebackend ?? backend.replace(TrailingDigitsRx, '')
  let outfilesuffix = DEFAULT_EXTENSIONS[base]
  let filetype
  if (outfilesuffix) {
    filetype = outfilesuffix.slice(1)
  } else {
    filetype = base
    outfilesuffix = `.${filetype}`
  }
  const traits = { basebackend: base, filetype, outfilesuffix }
  if (filetype === 'html') traits.htmlsyntax = 'html'
  return traits
}

// ── resolveBackend ────────────────────────────────────────────────────────────

/**
 * Resolve the value of the backend attribute.
 *
 * The value can use the `actual:delegate` form (e.g. `custom:html5`), in which case the
 * templates provide the actual backend and fall back to the converter of the delegate backend.
 *
 * @param {string} value - the value of the backend attribute
 * @returns {{backend: string, delegateBackend: string|null, htmlsyntax: string|undefined}}
 *   the name of the backend, the name of the delegate backend if any, and the HTML syntax
 *   implied by the name (`xml` for `xhtml5`, `html` for `html5`).
 * @internal
 */
export function resolveBackend(value) {
  let backend = value
  let actualBackend = null
  let htmlsyntax
  if (backend.includes(':')) [actualBackend, backend] = backend.split(':')
  if (backend.startsWith('xhtml')) {
    htmlsyntax = 'xml'
    backend = backend.slice(1)
  } else if (backend.startsWith('html')) {
    htmlsyntax = 'html'
  }
  backend = BACKEND_ALIASES[backend] ?? backend
  return actualBackend
    ? { backend: actualBackend, delegateBackend: backend, htmlsyntax }
    : { backend, delegateBackend: null, htmlsyntax }
}

// ── normalizeConverter ────────────────────────────────────────────────────────

/**
 * Bridge a user-registered converter instance into the interface expected by
 * Document._updateBackendAttributes, which requires _getBackendTraits().
 *
 * Supports three conventions used by user converters:
 *   1. `converter.backendTraits = { basebackend, outfilesuffix, filetype, htmlsyntax }`
 *   2. Plain properties: `converter.basebackend`, `converter.outfilesuffix`, …
 *   3. Already has `_getBackendTraits()` (e.g. extends ConverterBase) — returned as-is.
 *
 * @param {object} converter - the converter to normalise
 * @param {string} backend - the backend name
 * @returns {object} the normalised converter
 */
export function normalizeConverter(converter, backend) {
  if (!converter || typeof converter._getBackendTraits === 'function')
    return converter

  let traits = null
  if (converter.backendTraits && typeof converter.backendTraits === 'object') {
    traits = { ...converter.backendTraits }
  } else {
    const hasPlain =
      converter.basebackend ||
      converter.outfilesuffix ||
      converter.filetype ||
      converter.htmlsyntax
    if (hasPlain) {
      traits = {}
      if (converter.basebackend) traits.basebackend = converter.basebackend
      if (converter.outfilesuffix)
        traits.outfilesuffix = converter.outfilesuffix
      if (converter.filetype) traits.filetype = converter.filetype
      if (converter.htmlsyntax) traits.htmlsyntax = converter.htmlsyntax
    }
  }

  // Apply the BackendTraits mixin so Document can read traits via
  // _getBackendTraits(). Flat string properties (convention #2) are preserved:
  // applyBackendTraits does not overwrite an existing same-named data property.
  applyBackendTraits(converter)
  if (traits) {
    converter._backendTraits = traits
  } else if (backend && !('backend' in converter)) {
    // Converter has no explicit traits and no backend property: derive traits
    // from the backend name so that filetype/outfilesuffix are not left empty.
    converter._backendTraits = deriveBackendTraits(backend)
  }
  return converter
}

// ── CustomFactory ─────────────────────────────────────────────────────────────

/**
 * A factory that maps backend names to converter classes or instances.
 * Use the global {@link Converter} instance (DefaultFactory) for typical use.
 */
export class CustomFactory {
  constructor(seedRegistry = null) {
    this._registry = lookupTable()
    this._catchAll = null
    if (seedRegistry) {
      const star = seedRegistry['*']
      delete seedRegistry['*']
      if (star) this._catchAll = star
      Object.assign(this._registry, seedRegistry)
    }
  }

  /**
   * Register a converter class for one or more backend names.
   * Backends may be passed as individual strings or as a single Array.
   *
   * @param {Function|object} converter - the converter class or instance
   * @param {...string} backends - backend names; use `'*'` as a catch-all
   */
  register(converter, ...backends) {
    if (backends.length === 1 && Array.isArray(backends[0]))
      backends = backends[0]
    for (const backend of backends) {
      if (backend === '*') this._catchAll = converter
      else this._registry[backend] = converter
    }
  }

  /**
   * Retrieve the converter class registered for the given backend.
   * Returns `undefined` (not null) when no match is found, mirroring the core API.
   *
   * @param {string} backend - the backend name
   * @returns {Function|object|undefined}
   */
  for(backend) {
    return this._registry[backend] ?? this._catchAll ?? undefined
  }

  /**
   * Create a new converter instance for the given backend (synchronous).
   * Requires the converter class to already be registered; does not support template dirs.
   *
   * @param {string} backend - the backend name
   * @param {object} [opts={}] - options passed to the converter constructor
   * @returns {object|null} the converter instance, or null if not registered
   */
  createSync(backend, opts = {}) {
    let converter = this.for(backend)
    if (!converter) return null
    if (typeof converter === 'function' && converter.prototype)
      converter = new converter(backend, opts)
    return normalizeConverter(converter, backend)
  }

  /**
   * Create a new converter instance for the given backend.
   *
   * @param {string} backend - the backend name
   * @param {object} [opts={}] - options passed to the converter constructor
   * @returns {Promise<object|null>} the converter instance, or null if not registered
   */
  async create(backend, opts = {}) {
    let converter = this.for(backend)
    if (converter) {
      if (typeof converter === 'function' && converter.prototype) {
        converter = new converter(backend, opts)
      }
      converter = normalizeConverter(converter, backend)
      const templateDirs = opts.template_dirs
      if (
        templateDirs &&
        typeof converter.hasSupportsTemplates === 'function' &&
        converter.hasSupportsTemplates()
      ) {
        const { CompositeConverter } = await import('./converter/composite.js')
        const { TemplateConverter } = await import('./converter/template.js')
        return new CompositeConverter(
          backend,
          await TemplateConverter.create(backend, templateDirs, opts),
          converter,
          { backendTraitsSource: converter }
        )
      }
      return converter
    }
    const templateDirs = opts.template_dirs
    if (templateDirs) {
      const delegateBackend = opts.delegate_backend
      if (delegateBackend) {
        let delegateConverter = this.for(delegateBackend)
        if (delegateConverter) {
          if (
            typeof delegateConverter === 'function' &&
            delegateConverter.prototype
          ) {
            delegateConverter = new delegateConverter(delegateBackend, opts)
          }
          const { CompositeConverter } = await import(
            './converter/composite.js'
          )
          const { TemplateConverter } = await import('./converter/template.js')
          return new CompositeConverter(
            backend,
            await TemplateConverter.create(backend, templateDirs, opts),
            delegateConverter,
            { backendTraitsSource: delegateConverter }
          )
        }
      }
      const { TemplateConverter } = await import('./converter/template.js')
      return await TemplateConverter.create(backend, templateDirs, opts)
    }
    return null
  }

  /**
   * Get the registered converters map.
   *
   * @returns {object} a shallow copy of the registry
   */
  converters() {
    return { ...this._registry }
  }

  /**
   * Unregister all converters.
   */
  unregisterAll() {
    this._registry = lookupTable()
    this._catchAll = null
  }
}

// ── DefaultFactory ────────────────────────────────────────────────────────────
// Global registry of built-in + statically registered converters.

// Static per-backend imports allow bundlers (Rollup/Vite) to inline each module.
async function _importBuiltinConverter(backend) {
  if (backend === 'html5') return import('./converter/html5.js')
  if (backend === 'semantic-html5')
    return import('./converter/semantic_html5.js')
  if (backend === 'docbook5') return import('./converter/docbook5.js')
  if (backend === 'manpage') return import('./converter/manpage.js')
  return null
}

export class DefaultFactory extends CustomFactory {
  constructor() {
    super()
    this._defaultRegistry = lookupTable() // separate from CustomFactory._registry (for unregisterAll)
  }

  register(converter, ...backends) {
    // User registrations go into _registry (CustomFactory layer) so that unregisterAll()
    // can remove them without touching the lazy-loaded built-in entries in _defaultRegistry.
    // backends may be passed as individual strings or as a single Array.
    if (backends.length === 1 && Array.isArray(backends[0]))
      backends = backends[0]
    for (const backend of backends) {
      if (backend === '*') this._catchAll = converter
      else this._registry[backend] = converter
    }
  }

  for(backend) {
    // User registrations first (_registry), then lazy-loaded built-ins (_defaultRegistry),
    // then catch-all.  Returns undefined when no match is found, mirroring the core API.
    return (
      this._registry[backend] ??
      this._defaultRegistry[backend] ??
      this._catchAll ??
      undefined
    )
  }

  /**
   * Return the combined registry (built-in + user-registered entries).
   *
   * @returns {object}
   */
  getRegistry() {
    return { ...this._defaultRegistry, ...this._registry }
  }

  /**
   * Return this factory (mirrors the core ConverterFactory.getDefault() API).
   *
   * @returns {DefaultFactory}
   */
  getDefault() {
    return this
  }

  createSync(backend, opts = {}) {
    let converter =
      this._registry[backend] ??
      this._defaultRegistry[backend] ??
      this._catchAll
    if (!converter) return null
    if (typeof converter === 'function' && converter.prototype)
      converter = new converter(backend, opts)
    return normalizeConverter(converter, backend)
  }

  /**
   * Retrieve the converter registered for the given backend. The module of a built-in
   * converter is imported on first use.
   *
   * @param {string} backend - the backend name
   * @returns {Promise<Function|object|undefined>}
   * @private
   */
  async _load(backend) {
    let converter = this._registry[backend] ?? this._defaultRegistry[backend]
    if (!converter) {
      const mod = await _importBuiltinConverter(backend)
      if (mod) {
        converter = mod.default ?? Object.values(mod)[0]
        if (converter) this._defaultRegistry[backend] = converter
      }
    }
    return converter ?? this._catchAll ?? undefined
  }

  async create(backend, opts = {}) {
    let converter = await this._load(backend)
    const templateDirs = opts.template_dirs
    if (!converter) {
      if (!templateDirs) return null
      const { TemplateConverter } = await import('./converter/template.js')
      const templateConverter = await TemplateConverter.create(
        backend,
        templateDirs,
        opts
      )
      const delegateBackend = opts.delegate_backend
      let delegateConverter = delegateBackend
        ? await this._load(delegateBackend)
        : undefined
      if (!delegateConverter) return templateConverter
      if (
        typeof delegateConverter === 'function' &&
        delegateConverter.prototype
      ) {
        delegateConverter = new delegateConverter(delegateBackend, opts)
      }
      const { CompositeConverter } = await import('./converter/composite.js')
      return new CompositeConverter(
        backend,
        templateConverter,
        delegateConverter,
        { backendTraitsSource: delegateConverter }
      )
    }
    if (typeof converter === 'function' && converter.prototype) {
      converter = new converter(backend, opts)
    }
    converter = normalizeConverter(converter, backend)
    if (
      templateDirs &&
      typeof converter.hasSupportsTemplates === 'function' &&
      converter.hasSupportsTemplates()
    ) {
      const { CompositeConverter } = await import('./converter/composite.js')
      const { TemplateConverter } = await import('./converter/template.js')
      return new CompositeConverter(
        backend,
        await TemplateConverter.create(backend, templateDirs, opts),
        converter,
        { backendTraitsSource: converter }
      )
    }
    return converter
  }

  unregisterAll() {
    // Keep built-in entries; clear only custom and catch-all
    this._registry = lookupTable()
    this._catchAll = null
  }
}

// ── The global Converter registry ─────────────────────────────────────────────

export const Converter = new DefaultFactory()

/**
 * Select the factory that creates the converter for the given backend.
 *
 * A converter passed with the `converter` option takes precedence over the factory
 * passed with the `converter_factory` option, which takes precedence over the global registry.
 *
 * @param {string} backend - the backend name
 * @param {object} options - the options of the document
 * @returns {CustomFactory}
 * @internal
 */
export function converterFactoryFor(backend, options) {
  if (options.converter) {
    return new CustomFactory({ [backend]: options.converter })
  }
  return options.converter_factory ?? Converter
}

// Attach derive_backend_traits as a property for compatibility
Converter.deriveBackendTraits = deriveBackendTraits

// ── Converter.Base ────────────────────────────────────────────────────────────

/**
 * Base class for all Asciidoctor converters.
 *
 * Subclass ConverterBase and implement `convert_<nodeName>` methods to handle
 * specific node types. Register the subclass with the global registry via
 * {@link ConverterBase.registerFor}.
 */
export class ConverterBase {
  constructor(backend, opts = {}) {
    this.backend = backend
    applyBackendTraits(this)
    applyLogging(this)
  }

  // ── Logging mixin ───────────────────────────────────────────────────────────
  // Declared here (in addition to being installed by applyLogging(this) above)
  // so that generated .d.ts declarations expose them — applyLogging() assigns
  // own properties at construction time, which tsc's declaration emit can't see.

  /**
   * The logger for this converter.
   * The Logging mixin (logging.js) overrides this getter on the instance.
   * @returns {import('./logging.js').LoggerLike}
   */
  get logger() {
    return LoggerManager.logger
  }

  /** @returns {import('./logging.js').LoggerLike} */
  getLogger() {
    return this.logger
  }

  /**
   * Build an auto-formatting log message that carries structured source_location
   * (rather than baking it into the text), for use with `this.logger.warn(...)`.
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

  /**
   * Convert a node by dispatching to a `convert_<transform>` method.
   *
   * @param {AbstractNode} node - the AbstractNode to convert
   * @param {string|null=} transform - hint for which method to call (default: node.nodeName)
   * @param {object|null=} opts - optional hints
   * @returns {Promise<unknown>|unknown} the result of the `convert_<transform>` handler; the actual type depends on the implementation
   */
  convert(node, transform = null, opts = null) {
    const method = `convert_${transform ?? node.nodeName}`
    if (typeof this[method] === 'function') {
      return opts ? this[method](node, opts) : this[method](node)
    }
    this.logger.warn(
      `missing convert handler for ${transform ?? node.nodeName} node in ${this.backend} backend (${this.constructor.name})`
    )
    return null
  }

  /**
   * Report whether this converter can handle the given transform.
   *
   * @param {string} transform - the transform name
   * @returns {boolean}
   */
  handles(transform) {
    return typeof this[`convert_${transform}`] === 'function'
  }

  /**
   * Convert using only content (no wrapping).
   *
   * @param {object} node - the node whose content to return
   * @returns {Promise<string>}
   */
  async contentOnly(node) {
    return node.content()
  }

  /** Skip conversion (no-op). */
  skip(_node) {}

  /**
   * Register this converter class with the global registry.
   *
   * @param {...string} backends - backend names to register for
   */
  static registerFor(...backends) {
    Converter.register(this, ...backends.map(String))
  }
}
