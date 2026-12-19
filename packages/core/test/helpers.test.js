// Ported from helpers_test.rb

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import {
  asyncReplace,
  basename,
  extname,
  fileBasename,
  globalRx,
  isExtname,
  rootname,
} from '../src/helpers.js'
import { ImageDataUriRx } from '../src/rx.js'

describe('Helpers', () => {
  describe('URIs and Paths', () => {
    test('rootname should return file name without extension', () => {
      assert.equal(rootname('main.adoc'), 'main')
      assert.equal(rootname('docs/main.adoc'), 'docs/main')
    })

    test('rootname should return file name if it has no extension', () => {
      assert.equal(rootname('main'), 'main')
      assert.equal(rootname('docs/main'), 'docs/main')
    })

    test('rootname should return file name if it ends in dot', () => {
      assert.equal(rootname('main.'), 'main.')
      assert.equal(rootname('docs/main.'), 'docs/main.')
    })

    test('rootname should ignore dot not in last segment', () => {
      assert.equal(rootname('include.d/main'), 'include.d/main')
      assert.equal(rootname('include.d/main.adoc'), 'include.d/main')
    })

    test('basename should return last file segment', () => {
      assert.equal(basename('main.adoc'), 'main.adoc')
      assert.equal(basename('docs/main.adoc'), 'main.adoc')
    })

    test('basename should drop extname if requested', () => {
      assert.equal(basename('main.adoc', true), 'main')
      assert.equal(basename('main.', true), 'main.')
      assert.equal(basename('main.adoc', '.adoc'), 'main')
    })

    test('basename should keep a name that is only an extname', () => {
      assert.equal(basename('.hidden', true), '.hidden')
      assert.equal(basename('docs/.adoc', '.adoc'), '.adoc')
    })

    test('basename should not drop the extname of a directory', () => {
      assert.equal(basename('a.b/', true), 'a.b')
      assert.equal(basename('docs/a.b//', true), 'a.b')
      assert.equal(basename('a.b/', '.b'), 'a')
    })

    test('basename should return the root path if the path only contains path separators', () => {
      assert.equal(basename('/'), '/')
      assert.equal(basename('/', true), '/')
      assert.equal(basename('//', '.adoc'), '/')
      assert.equal(basename('', true), '')
    })

    test('basename should drop any extname if the extension is .*', () => {
      assert.equal(basename('docs/a.png', '.*'), 'a')
      assert.equal(basename('a.b.png', '.*'), 'a.b')
      assert.equal(basename('a', '.*'), 'a')
      assert.equal(basename('a.', '.*'), 'a')
      assert.equal(basename('.hidden', '.*'), '.hidden')
      assert.equal(basename('..png', '.*'), '..png')
      assert.equal(basename('.hidden.png', '.*'), '.hidden')
    })

    test('basename should only use the backslash as a path separator on Windows', () => {
      assert.equal(fileBasename('a\\.b', '.b', null), 'a\\')
      assert.equal(fileBasename('a\\b.adoc', '.adoc', null), 'a\\b')
      assert.equal(fileBasename('a\\b\\', null, null), 'a\\b\\')
      assert.equal(fileBasename('a\\.b', '.b', '\\'), '.b')
      assert.equal(fileBasename('a\\b.adoc', '.adoc', '\\'), 'b')
      assert.equal(fileBasename('a/b\\', null, '\\'), 'b')
      assert.equal(fileBasename('\\', null, '\\'), '/')
    })

    test('isExtname should return whether path contains an extname', () => {
      assert.ok(isExtname('document.adoc'))
      assert.ok(isExtname('path/to/document.adoc'))
      assert.ok(!isExtname('basename'))
      assert.ok(!isExtname('include.d/basename'))
      assert.ok(!isExtname('path.'))
    })

    test('extname should return file extension', () => {
      assert.equal(extname('document.adoc'), '.adoc')
      assert.equal(extname('path/to/document.adoc'), '.adoc')
      assert.equal(extname('basename'), '')
      assert.equal(extname('include.d/basename'), '')
      assert.equal(extname('path.'), '')
      assert.equal(extname('basename', null), null)
    })

    test('extname should only use the backslash as a path separator on Windows', () => {
      const windows =
        typeof process !== 'undefined' && process.platform === 'win32'
      assert.equal(extname('a.b\\c'), windows ? '' : '.b\\c')
      assert.equal(extname('a\\b.adoc'), '.adoc')
    })
  })

  describe('Regular expressions', () => {
    test('globalRx should return a global RegExp as is', () => {
      const rx = /a/g
      assert.equal(globalRx(rx), rx)
    })

    test('globalRx should return a global clone with the same source and flags', () => {
      const rx = /a(b)/imu
      const global = globalRx(rx)
      assert.notEqual(global, rx)
      assert.equal(global.source, rx.source)
      assert.equal(global.flags, 'gimu')
      assert.equal('ab AB'.replace(global, '[$1]'), '[b] [B]')
    })

    test('globalRx should compile the global clone only once', () => {
      const rx = /a/
      assert.equal(globalRx(rx), globalRx(rx))
    })

    test('asyncReplace should replace all matches of a non-global RegExp', async () => {
      const result = await asyncReplace('a1b22c', /\d+/, async (match) => {
        return `<${match}>`
      })
      assert.equal(result, 'a<1>b<22>c')
    })

    test('asyncReplace should pass the captures, the index and the string to the replacer', async () => {
      const calls = []
      await asyncReplace('x=1,y=2', /(\w)=(\d)/, (...args) => {
        calls.push(args)
        return ''
      })
      assert.deepEqual(calls, [
        ['x=1', 'x', '1', 0, 'x=1,y=2'],
        ['y=2', 'y', '2', 4, 'x=1,y=2'],
      ])
    })

    test('asyncReplace should return the string when nothing matches', async () => {
      assert.equal(await asyncReplace('abc', /\d/, () => 'x'), 'abc')
    })

    test('asyncReplace should await the replacements sequentially', async () => {
      const order = []
      const result = await asyncReplace('ab', /[ab]/, async (match) => {
        order.push(`start ${match}`)
        await new Promise((resolve) =>
          setTimeout(resolve, match === 'a' ? 5 : 0)
        )
        order.push(`end ${match}`)
        return match.toUpperCase()
      })
      assert.equal(result, 'AB')
      assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b'])
    })

    test('asyncReplace should not mutate the lastIndex of a global RegExp', async () => {
      const rx = /b/g
      rx.lastIndex = 2
      assert.equal(await asyncReplace('abab', rx, () => 'X'), 'aXaX')
      assert.equal(rx.lastIndex, 2)
    })

    test('asyncReplace should allow a replacer to reuse the same RegExp', async () => {
      const rx = /\[([^\]]*)\]/
      const result = await asyncReplace('[a] [b]', rx, async (_, inner) => {
        return asyncReplace(
          `[${inner}${inner}]`,
          rx,
          (_, nested) => `(${nested})`
        )
      })
      assert.equal(result, '(aa) (bb)')
    })

    test('asyncReplace should handle empty matches', async () => {
      assert.equal(await asyncReplace('ab', /x*/, () => '-'), '-a-b-')
      assert.equal(await asyncReplace('a😀b', /(?:)/u, () => '-'), '-a-😀-b-')
    })
  })

  describe('API', () => {
    test('ImageDataUriRx should recognize an empty data URI', () => {
      assert.match('data:image/png;base64,', ImageDataUriRx)
    })

    test('ImageDataUriRx should recognize a valid data URI', () => {
      assert.match(
        'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=',
        ImageDataUriRx
      )
    })

    test('ImageDataUriRx should not recognize an invalid data URI', () => {
      assert.doesNotMatch('data:image/ppm;base64,yadayadayada', ImageDataUriRx)
    })
  })
})
