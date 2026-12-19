/**
 * Remove the gap characters at the start and at the end of a string.
 *
 * Replaces Ruby's String#strip. Unlike String#trim, it keeps the Unicode spaces such as
 * the no-break space.
 *
 * @param {string} str - the string to strip
 * @returns {string} the string without its leading and trailing gap characters
 */
export function strip(str: string): string;
/**
 * Remove the gap characters at the start of a string.
 *
 * Replaces Ruby's String#lstrip. Unlike String#trimStart, it keeps the Unicode spaces such
 * as the no-break space.
 *
 * @param {string} str - the string to strip
 * @returns {string} the string without its leading gap characters
 */
export function lstrip(str: string): string;
/**
 * Remove the gap characters at the end of a string.
 *
 * Replaces Ruby's String#rstrip. Unlike String#trimEnd, it keeps the Unicode spaces such as
 * the no-break space.
 *
 * @param {string} str - the string to strip
 * @returns {string} the string without its trailing gap characters
 */
export function rstrip(str: string): string;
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
export function prepareSourceArray(data: string[], trimEnd?: boolean): string[];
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
export function prepareSourceString(data: string, trimEnd?: boolean): string[];
/**
 * Efficiently check whether the specified String resembles a URI.
 *
 * Uses UriSniffRx to check whether the String begins with a URI prefix (e.g.
 * http://). No validation of the URI is performed.
 *
 * @param {string} str - the String to check
 * @returns {boolean} true if the String resembles a URI, false otherwise
 */
export function isUriish(str: string): boolean;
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
export function encodeUriComponent(str: string): string;
/**
 * Replace spaces with %20 in a URI path.
 *
 * @param {string} str - the String to encode
 * @returns {string} the String with all spaces replaced with %20
 */
export function encodeSpacesInUri(str: string): string;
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
export function rootname(filename: string): string;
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
export function basename(filename: string, dropExt?: boolean | string | null): string;
/**
 * Return whether this path has a file extension.
 *
 * @param {string} path - the path String to check (expects a POSIX path)
 * @returns {boolean} true if the path has a file extension, false otherwise
 */
export function isExtname(path: string): boolean;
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
export function extname(path: string, fallback?: string): string;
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
export function globalRx(rx: RegExp): RegExp;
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
export function asyncReplace(str: string, regex: RegExp, replacer: Function): Promise<string>;
/**
 * Make a directory, creating all missing parent directories.
 *
 * @param {string} dir - the String path of the directory to create
 * @returns {Promise<void>} Throws if the path cannot be created
 */
export function mkdirP(dir: string): Promise<void>;
/**
 * Convert an integer to a Roman numeral.
 *
 * @param {number} val - the integer value to convert
 * @returns {string} the String Roman numeral
 */
export function intToRoman(val: number): string;
/**
 * Convert an uppercase Roman numeral to an integer.
 *
 * @param {string} val - the String Roman numeral in uppercase to convert
 * @returns {number} the integer value
 */
export function romanToInt(val: string): number;
/**
 * Split a string like Ruby's String#split with a String separator, which drops
 * trailing empty fields (e.g. `''.split(',')` is `[]` and `'a,'.split(',')` is
 * `['a']`), unlike JavaScript's String#split.
 *
 * @param {string} str - the string to split
 * @param {string} separator - the separator
 * @returns {string[]} the fields, without trailing empty fields
 */
export function rubySplit(str: string, separator: string): string[];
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
export function splitOnce(str: string, separator: string): Array<string | undefined>;
/**
 * Convert a value to an integer like Ruby's String#to_i, which returns 0
 * (instead of NaN) when the value doesn't start with a number.
 *
 * @param {string|number} val - the value to convert
 * @returns {number} the integer value, or 0 if the value isn't numeric
 */
export function toInt(val: string | number): number;
/**
 * Convert a value to a float like Ruby's String#to_f, which returns 0.0
 * (instead of NaN) when the value doesn't start with a number.
 *
 * @param {string|number} val - the value to convert
 * @returns {number} the float value, or 0 if the value isn't numeric
 */
export function toFloat(val: string | number): number;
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
export function lookupTable<T = {}>(entries?: T): T;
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
export function nextval(current: string | number): string | number;
