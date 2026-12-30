// ESM conversion of helpers.rb
// Internal helper functions used by the Asciidoctor parser.
//
// Ruby-to-JavaScript notes:
//   - require_library / require_open_uri have no JS equivalent and are omitted.
//   - resolve_class / class_for_name are Ruby-specific and are omitted.
//   - BOM detection uses the Unicode BOM codepoint U+FEFF instead of raw bytes,
//     since JS strings are always UTF-16 and never carry an encoding tag.
//   - File.basename / File.extname are reimplemented without the Node `path` module
//     so this module works in browser and Node environments alike. Like in Ruby, the
//     backslash is only a path separator on Windows (File::ALT_SEPARATOR). The drive
//     letter of a Windows path is not handled.
//   - mkdir_p delegates to Node's fs.mkdirSync with { recursive: true }.
//   - String#succ (nextval) is implemented for the ASCII alphanumeric subset
//     used by Asciidoctor list-numbering sequences.

import { UriSniffRx } from './rx.js'

// ── BOM ──────────────────────────────────────────────────────────────────────
// Unicode byte-order mark (U+FEFF). In a JS string (already decoded to UTF-16)
// this is the single character that corresponds to all three BOM byte patterns:
//   UTF-8  BOM  0xEF 0xBB 0xBF → U+FEFF
//   UTF-16 LE   0xFF 0xFE      → U+FEFF
//   UTF-16 BE   0xFE 0xFF      → U+FEFF
const BOM = '﻿'

// ── Gap characters ───────────────────────────────────────────────────────────
// The only characters that the AsciiDoc syntax treats as spacing are the gap characters,
// namely the space (U+0020), the tab (U+0009), and the line ending (a line feed, optionally
// preceded by a carriage return). Every other character is kept, including the no-break
// space (U+00A0), the other Unicode spaces, the form feed, the vertical tab, and the null
// character.
//
// String#trim, String#trimStart and String#trimEnd must not be used on text that comes from
// the document, since they remove every Unicode space. Use strip, lstrip and rstrip instead.
const SPACE = 0x20
const TAB = 0x09
const LINE_FEED = 0x0a
const CARRIAGE_RETURN = 0x0d

function gapStart(str) {
  const len = str.length
  let start = 0
  while (start < len) {
    const c = str.charCodeAt(start)
    if (c === SPACE || c === TAB || c === LINE_FEED) {
      start++
    } else if (
      c === CARRIAGE_RETURN &&
      str.charCodeAt(start + 1) === LINE_FEED
    ) {
      start += 2
    } else {
      break
    }
  }
  return start
}

function gapEnd(str, start = 0) {
  let end = str.length
  while (end > start) {
    const c = str.charCodeAt(end - 1)
    if (c === SPACE || c === TAB) {
      end--
    } else if (c === LINE_FEED) {
      end--
      if (end > start && str.charCodeAt(end - 1) === CARRIAGE_RETURN) end--
    } else {
      break
    }
  }
  return end
}

/**
 * Remove the gap characters at the start and at the end of a string.
 *
 * Replaces Ruby's String#strip. Unlike String#trim, it keeps the Unicode spaces such as
 * the no-break space.
 *
 * @param {string} str - the string to strip
 * @returns {string} the string without its leading and trailing gap characters
 */
export function strip(str) {
  const start = gapStart(str)
  const end = gapEnd(str, start)
  return start === 0 && end === str.length ? str : str.slice(start, end)
}

/**
 * Remove the gap characters at the start of a string.
 *
 * Replaces Ruby's String#lstrip. Unlike String#trimStart, it keeps the Unicode spaces such
 * as the no-break space.
 *
 * @param {string} str - the string to strip
 * @returns {string} the string without its leading gap characters
 */
export function lstrip(str) {
  const start = gapStart(str)
  return start === 0 ? str : str.slice(start)
}

/**
 * Remove the gap characters at the end of a string.
 *
 * Replaces Ruby's String#rstrip. Unlike String#trimEnd, it keeps the Unicode spaces such as
 * the no-break space.
 *
 * @param {string} str - the string to strip
 * @returns {string} the string without its trailing gap characters
 */
export function rstrip(str) {
  const end = gapEnd(str)
  return end === str.length ? str : str.slice(0, end)
}

/**
 * Expand the tabs of the lines to spaces, up to the next tab stop.
 *
 * @param {string[]} lines - the lines to expand, modified in place
 * @param {number} tabSize - the number of columns between tab stops; tabs are kept if not positive
 * @internal
 */
export function expandTabs(lines, tabSize) {
  if (!(tabSize > 0)) return
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.includes('\t')) continue
    let result = ''
    let column = 0
    for (const c of line) {
      if (c === '\t') {
        const spaces = tabSize - (column % tabSize)
        result += ' '.repeat(spaces)
        column += spaces
      } else {
        result += c
        column++
      }
    }
    lines[i] = result
  }
}

// Remove the trailing gap characters of a source line. The line may still carry its line
// ending, or the carriage return of a line ending that was split on the line feed.
const rstripLine = (line) =>
  rstrip(line.endsWith('\r') ? line.slice(0, -1) : line)

/**
 * Prepare the source data Array for parsing.
 *
 * Strips a leading BOM from the first element if present, then trims trailing
 * whitespace (trimEnd = true) or only the trailing newline (trimEnd = false)
 * from every line.
 *
 * @param {string[]} data - the source data Array to prepare (no null/undefined entries allowed)
 * @param {boolean} [trimEnd=true] - whether to strip all trailing whitespace (true) or only \n (false)
 * @returns {string[]} Array of prepared lines
 */
export function prepareSourceArray(data, trimEnd = true) {
  if (!data.length) return []
  if (data[0].startsWith(BOM)) {
    data[0] = data[0].slice(1)
  } else if (
    data[0].charCodeAt(0) === 0xef &&
    data[0].charCodeAt(1) === 0xbb &&
    data[0].charCodeAt(2) === 0xbf
  ) {
    // Strip UTF-8 BOM encoded as three raw characters (ï»¿ / \xEF\xBB\xBF) if not already decoded to U+FEFF
    data[0] = data[0].slice(3)
  }
  // Strip trailing \r to normalize Windows CRLF line endings (lines were split on \n, leaving \r).
  return trimEnd
    ? data.map(rstripLine)
    : data.map((line) => line.replace(/\r?\n$/, '').replace(/\r$/, ''))
}

/**
 * Prepare the source data String for parsing.
 *
 * Strips a leading BOM if present, splits into an array, and trims trailing
 * whitespace (trimEnd = true) or only the trailing newline (trimEnd = false)
 * from every line.
 *
 * @param {string} data - the source data String to prepare
 * @param {boolean} [trimEnd=true] - whether to strip all trailing whitespace (true) or only \n (false)
 * @returns {string[]} Array of prepared lines
 */
export function prepareSourceString(data, trimEnd = true) {
  if (!data) return []
  if (data.startsWith(BOM)) {
    data = data.slice(1)
  } else if (
    data.charCodeAt(0) === 0xef &&
    data.charCodeAt(1) === 0xbb &&
    data.charCodeAt(2) === 0xbf
  ) {
    // Strip UTF-8 BOM encoded as three raw characters (ï»¿ / \xEF\xBB\xBF) if not already decoded to U+FEFF
    data = data.slice(3)
  }
  // Normalize Windows CRLF to LF so that split('\n') does not leave trailing \r on each line.
  if (data.includes('\r'))
    data = data.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  // Ruby's each_line does not produce an empty trailing element when the string
  // ends with \n, but JS split('\n') does. Remove the trailing empty element
  // to match Ruby behaviour.
  if (data.endsWith('\n')) data = data.slice(0, -1)
  const lines = data.split('\n')
  return trimEnd ? lines.map(rstrip) : lines
}

/**
 * Efficiently check whether the specified String resembles a URI.
 *
 * Uses UriSniffRx to check whether the String begins with a URI prefix (e.g.
 * http://). No validation of the URI is performed.
 *
 * @param {string} str - the String to check
 * @returns {boolean} true if the String resembles a URI, false otherwise
 */
export function isUriish(str) {
  return str.includes(':') && UriSniffRx.test(str)
}

/**
 * Encode a URI component String for safe inclusion in a URI.
 *
 * Encodes all characters that are not unreserved per RFC-3986. Specifically,
 * encodeURIComponent leaves !, ', (, ), and * unencoded; this function encodes
 * those as well so the result matches CGI.escapeURIComponent (Ruby ≥ 3.2) /
 * CGI.escape + gsub('+', '%20').
 *
 * @param {string} str - the URI component String to encode
 * @returns {string} the encoded String
 */
export function encodeUriComponent(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (m) => `%${m.charCodeAt(0).toString(16)}`
  )
}

/**
 * Replace spaces with %20 in a URI path.
 *
 * @param {string} str - the String to encode
 * @returns {string} the String with all spaces replaced with %20
 */
export function encodeSpacesInUri(str) {
  return str.includes(' ') ? str.replaceAll(' ', '%20') : str
}

/**
 * Remove the file extension from a filename and return the result.
 *
 * The filename is expected to be a POSIX path. The extension is only stripped
 * when no path separator follows the last dot, so paths like
 * "dir.with.dots/file" are returned unchanged.
 *
 * @param {string} filename - the String file name to process
 * @returns {string} the String filename with the file extension removed
 *
 * @example
 * rootname('part1/chapter1.adoc')
 * // => "part1/chapter1"
 */
export function rootname(filename) {
  const idx = filename.lastIndexOf('.')
  if (idx < 0 || idx + 1 === filename.length) return filename
  return filename.indexOf('/', idx + 1) >= 0 ? filename : filename.slice(0, idx)
}

// The alternate path separator of the platform, like File::ALT_SEPARATOR in Ruby.
// It is a backslash on Windows and null on every other platform (including the browser).
const ALT_SEPARATOR =
  typeof process !== 'undefined' && process.platform === 'win32' ? '\\' : null

/**
 * Return the last segment of a path, like File.basename in Ruby.
 *
 * The trailing path separators are ignored, and a path that only contains path
 * separators is the root path. The suffix is only removed when it is not the
 * whole name. The suffix ".*" removes any extension.
 *
 * @param {string} path - the path String to process
 * @param {string|null} [suffix=null] - the String suffix to remove from the last segment
 * @param {string|null} [altSeparator=ALT_SEPARATOR] - the alternate path separator of the platform
 * @returns {string} the last segment of the path, without the suffix
 * @internal
 */
export function fileBasename(
  path,
  suffix = null,
  altSeparator = ALT_SEPARATOR
) {
  const isSeparator = (ch) => ch === '/' || ch === altSeparator
  let end = path.length
  while (end > 0 && isSeparator(path[end - 1])) end--
  if (end === 0) return path.length > 0 ? '/' : ''
  let start = end
  while (start > 0 && !isSeparator(path[start - 1])) start--
  const base = path.slice(start, end)
  if (!suffix) return base
  if (suffix === '.*') {
    // the leading dots are part of the name, not the start of an extension
    let nameStart = 0
    while (base[nameStart] === '.') nameStart++
    const idx = base.lastIndexOf('.')
    return idx > nameStart ? base.slice(0, idx) : base
  }
  return base.length > suffix.length && base.endsWith(suffix)
    ? base.slice(0, -suffix.length)
    : base
}

/**
 * Retrieve the basename of a filename, optionally removing the extension.
 *
 * The backslash is only a path separator on Windows.
 *
 * @param {string} filename - the String file name to process
 * @param {boolean|string|null} [dropExt=null] - a Boolean flag or an explicit String extension to drop
 * @returns {string} the String filename with leading directories removed and, optionally, the extension removed
 *
 * @example
 * basename('images/tiger.png', true)
 * // => "tiger"
 *
 * basename('images/tiger.png', '.png')
 * // => "tiger"
 */
export function basename(filename, dropExt = null) {
  if (!dropExt) return fileBasename(filename)
  return fileBasename(filename, dropExt === true ? extname(filename) : dropExt)
}

/**
 * Return whether this path has a file extension.
 *
 * @param {string} path - the path String to check (expects a POSIX path)
 * @returns {boolean} true if the path has a file extension, false otherwise
 */
export function isExtname(path) {
  const idx = path.lastIndexOf('.')
  return idx >= 0 && idx + 1 < path.length && path.indexOf('/', idx + 1) < 0
}

/**
 * Retrieve the file extension of the specified path.
 *
 * The file extension is the portion of the last path segment starting from
 * the last period. Differs from Node's path.extname in that the fallback value
 * is configurable.
 *
 * @param {string} path - the path String in which to look for a file extension
 * @param {string} [fallback=''] - the fallback String to return if no file extension is present
 * @returns {string} the String file extension (with the leading dot) or fallback
 */
export function extname(path, fallback = '') {
  const idx = path.lastIndexOf('.')
  if (idx < 0 || idx + 1 === path.length) return fallback
  if (path.indexOf('/', idx + 1) >= 0) return fallback
  // the backslash is only a path separator on Windows
  if (ALT_SEPARATOR && path.indexOf(ALT_SEPARATOR, idx + 1) >= 0)
    return fallback
  return path.slice(idx)
}

// Global clones of regular expressions, compiled once per source RegExp.
const GLOBAL_RX_CACHE = new WeakMap()
// The clones stored in GLOBAL_RX_CACHE, which this module is free to mutate (lastIndex).
const GLOBAL_RX_CLONES = new WeakSet()

function globalCloneOf(rx) {
  if (GLOBAL_RX_CLONES.has(rx)) return rx
  let clone = GLOBAL_RX_CACHE.get(rx)
  if (clone === undefined) {
    clone = new RegExp(rx.source, rx.global ? rx.flags : `${rx.flags}g`)
    GLOBAL_RX_CACHE.set(rx, clone)
    GLOBAL_RX_CLONES.add(clone)
  }
  return clone
}

/**
 * Return a global version of the given RegExp, to use with String#replace.
 *
 * A RegExp that is already global is returned as is. Otherwise, a global clone is
 * compiled once and cached, so that hot paths (the substitutors run dozens of patterns
 * on every block of text) do not construct a RegExp on every call.
 *
 * @param {RegExp} rx - the RegExp to make global
 * @returns {RegExp} a global RegExp with the same source and flags
 */
export function globalRx(rx) {
  return rx.global ? rx : globalCloneOf(rx)
}

/**
 * Async-aware string replacement.
 *
 * The replacer may return a string or a Promise<string>.
 * The regex is treated as global regardless of its flags, and is always matched from
 * the start of the string. The regex passed by the caller is never mutated.
 *
 * @param {string} str - the String to perform replacements on
 * @param {RegExp} regex - the RegExp pattern to match
 * @param {Function} replacer - an async function receiving the same arguments as String#replace callbacks
 * @returns {Promise<string>} the String with all matches replaced
 */
export async function asyncReplace(str, regex, replacer) {
  const rx = globalCloneOf(regex)
  // Collect every match up front, synchronously: the clone is shared, so it must not
  // be mid-iteration when a replacer re-enters asyncReplace with the same pattern.
  rx.lastIndex = 0
  let match = rx.exec(str)
  if (match === null) return str
  const matches = []
  do {
    matches.push(match)
    // An empty match does not advance lastIndex; step over one code point.
    if (match[0] === '') {
      const index = rx.lastIndex
      const code = rx.unicode ? str.codePointAt(index) : undefined
      rx.lastIndex = index + (code !== undefined && code > 0xffff ? 2 : 1)
    }
  } while ((match = rx.exec(str)) !== null)
  const parts = []
  let lastIndex = 0
  for (const match of matches) {
    parts.push(str.slice(lastIndex, match.index))
    // Process replacements sequentially so state mutations (e.g. footnote registration)
    // are visible to subsequent replacements in the same string.
    parts.push(await replacer(...match, match.index, str))
    lastIndex = match.index + match[0].length
  }
  parts.push(str.slice(lastIndex))
  return parts.join('')
}

/**
 * Make a directory, creating all missing parent directories.
 *
 * @param {string} dir - the String path of the directory to create
 * @returns {Promise<void>} Throws if the path cannot be created
 */
export async function mkdirP(dir) {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(dir, { recursive: true })
}

// ── Roman numeral helpers ─────────────────────────────────────────────────────

const ROMAN_NUMERALS_WITH_REDUCERS = [
  ['M', 1000],
  ['CM', 900],
  ['D', 500],
  ['CD', 400],
  ['C', 100],
  ['XC', 90],
  ['L', 50],
  ['XL', 40],
  ['X', 10],
  ['IX', 9],
  ['V', 5],
  ['IV', 4],
  ['I', 1],
]

const ROMAN_NUMERALS = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }

/**
 * Convert an integer to a Roman numeral.
 *
 * @param {number} val - the integer value to convert
 * @returns {string} the String Roman numeral
 */
export function intToRoman(val) {
  let result = ''
  for (const [l, i] of ROMAN_NUMERALS_WITH_REDUCERS) {
    const repeat = Math.floor(val / i)
    val %= i
    result += l.repeat(repeat)
  }
  return result
}

/**
 * Convert an uppercase Roman numeral to an integer.
 *
 * @param {string} val - the String Roman numeral in uppercase to convert
 * @returns {number} the integer value
 */
export function romanToInt(val) {
  const valmap = [...val].map((c) => ROMAN_NUMERALS[c])
  let result = 0
  for (let idx = 0; idx < valmap.length; idx++) {
    const v = valmap[idx]
    const succ = valmap[idx + 1]
    result += succ && succ > v ? -v : v
  }
  return result
}

/**
 * Split a string like Ruby's String#split with a String separator, which drops
 * trailing empty fields (e.g. `''.split(',')` is `[]` and `'a,'.split(',')` is
 * `['a']`), unlike JavaScript's String#split.
 *
 * @param {string} str - the string to split
 * @param {string} separator - the separator
 * @returns {string[]} the fields, without trailing empty fields
 */
export function rubySplit(str, separator) {
  const fields = str.split(separator)
  while (fields.length > 0 && fields[fields.length - 1] === '') fields.pop()
  return fields
}

/**
 * Split a string on the first occurrence of the separator, like Ruby's
 * `str.split(separator, 2)`, which keeps the rest of the string in the second
 * field (JavaScript's `str.split(separator, 2)` drops it).
 *
 * @param {string} str - the string to split
 * @param {string} separator - the separator
 * @returns {Array<string|undefined>} the part before the separator and the rest
 * (undefined if the separator is not found)
 */
export function splitOnce(str, separator) {
  const idx = str.indexOf(separator)
  return idx === -1
    ? [str, undefined]
    : [str.slice(0, idx), str.slice(idx + separator.length)]
}

/**
 * Convert a value to an integer like Ruby's String#to_i, which returns 0
 * (instead of NaN) when the value doesn't start with a number.
 *
 * @param {string|number} val - the value to convert
 * @returns {number} the integer value, or 0 if the value isn't numeric
 */
export function toInt(val) {
  const intval = parseInt(val, 10)
  return Number.isNaN(intval) ? 0 : intval
}

/**
 * Convert a value to a float like Ruby's String#to_f, which returns 0.0
 * (instead of NaN) when the value doesn't start with a number.
 *
 * @param {string|number} val - the value to convert
 * @returns {number} the float value, or 0 if the value isn't numeric
 */
export function toFloat(val) {
  const floatval = parseFloat(val)
  return Number.isNaN(floatval) ? 0 : floatval
}

/**
 * Create a lookup table, an object without a prototype that only finds the entries it stores.
 *
 * A plain object also finds the properties it inherits from Object.prototype (e.g.
 * `constructor`, `toString`, `__proto__`). Use a lookup table wherever the key comes from
 * the document or from the API (an id, a path, a style, a backend name), like a Ruby Hash.
 *
 * @template [T={}]
 * @param {T} [entries] - the initial entries of the table
 * @returns {T} the lookup table
 */
export function lookupTable(entries) {
  return Object.assign(Object.create(null), entries)
}

/**
 * Get the next value in a sequence.
 *
 * Handles integer sequences (numeric increment) and alphabetic sequences
 * (ASCII letter increment with carry, matching Ruby's String#succ for the
 * alphanumeric subset used by Asciidoctor list labels).
 *
 * @param {string|number} current - the value to increment
 * @returns {string|number} the next value in the sequence
 */
export function nextval(current) {
  if (typeof current === 'number') return current + 1
  const intval = parseInt(current, 10)
  if (String(intval) === String(current)) return intval + 1
  // Mirrors Ruby's String#succ for single- and multi-character strings.
  // Strategy: find the rightmost ASCII-alphanumeric character and increment it
  // with carry.  If NO alphanumeric character exists, increment the rightmost
  // character's Unicode code point instead.
  const chars = [...current] // split by Unicode code point (handles surrogate pairs)
  let hasAlnum = false
  for (let i = chars.length - 1; i >= 0; i--) {
    const code = chars[i].codePointAt(0)
    const isLower = code >= 97 && code <= 122
    const isUpper = code >= 65 && code <= 90
    const isDigit = code >= 48 && code <= 57
    if (!isLower && !isUpper && !isDigit) continue
    hasAlnum = true
    const atEnd =
      (isLower && code === 122) ||
      (isUpper && code === 90) ||
      (isDigit && code === 57)
    if (!atEnd) {
      chars[i] = String.fromCodePoint(code + 1)
      return chars.join('')
    }
    // Carry: wrap this char and continue to the next alphanumeric to the left.
    chars[i] = isLower ? 'a' : isUpper ? 'A' : '0'
    // Find next alphanumeric to carry into.
    let carried = false
    for (let j = i - 1; j >= 0; j--) {
      const c2 = chars[j].codePointAt(0)
      const l2 = c2 >= 97 && c2 <= 122
      const u2 = c2 >= 65 && c2 <= 90
      const d2 = c2 >= 48 && c2 <= 57
      if (!l2 && !u2 && !d2) continue
      const end2 = (l2 && c2 === 122) || (u2 && c2 === 90) || (d2 && c2 === 57)
      if (!end2) {
        chars[j] = String.fromCodePoint(c2 + 1)
        carried = true
        break
      }
      chars[j] = l2 ? 'a' : u2 ? 'A' : '0'
    }
    if (!carried) {
      // All alphanumeric characters wrapped — prepend carry character.
      const carry = isLower ? 'a' : isUpper ? 'A' : '1'
      return carry + chars.join('')
    }
    return chars.join('')
  }
  if (!hasAlnum) {
    // No alphanumeric chars: increment the rightmost character's code point.
    const last = chars.length - 1
    const code = chars[last].codePointAt(0)
    chars[last] = String.fromCodePoint(code + 1)
    return chars.join('')
  }
  return current
}
