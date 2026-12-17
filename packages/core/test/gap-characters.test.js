// Gap characters
//
// The only characters that the AsciiDoc syntax treats as spacing are the gap characters: the
// space (U+0020), the tab (U+0009), and the line ending (a line feed, optionally preceded by a
// carriage return). Every other character is kept where the syntax trims, in particular the
// no-break space (U+00A0) and the other Unicode spaces that String#trim removes.
// See https://github.com/asciidoctor/asciidoctor.js/issues/1962

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import {
  lstrip,
  prepareSourceArray,
  prepareSourceString,
  rstrip,
  strip,
} from '../src/helpers.js'
import {
  documentFromString,
  convertString,
  convertStringToEmbedded,
} from './harness.js'

const NBSP = ' '
const IDEOGRAPHIC_SPACE = '　'
const NUL = '\u0000'
const FF = '\f'
const VT = '\v'
// Characters that String#trim removes, or that Ruby's String#strip removes, and that are not
// gap characters.
const NON_GAP_CHARACTERS = [
  NBSP,
  IDEOGRAPHIC_SPACE,
  ' ',
  ' ',
  ' ',
  ' ',
  ' ',
  '﻿',
  NUL,
  FF,
  VT,
  '\r',
]

describe('Gap characters', () => {
  describe('Helpers', () => {
    test('strip should remove the gap characters on both sides', () => {
      assert.equal(strip(' \t\n\r\na b \t\r\n\n'), 'a b')
      assert.equal(strip(' \t\n'), '')
      assert.equal(strip(''), '')
      assert.equal(strip('a'), 'a')
    })

    test('lstrip should only remove the leading gap characters', () => {
      assert.equal(lstrip(' \t\r\n\na \t\n'), 'a \t\n')
      assert.equal(lstrip(' \t'), '')
    })

    test('rstrip should only remove the trailing gap characters', () => {
      assert.equal(rstrip(' \ta \t\r\n\n'), ' \ta')
      assert.equal(rstrip(' \t'), '')
    })

    for (const char of NON_GAP_CHARACTERS) {
      const name = `U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
      test(`should keep ${name}`, () => {
        const str = `${char}a${char}`
        assert.equal(strip(` ${str} `), str)
        assert.equal(lstrip(` ${str}`), str)
        assert.equal(rstrip(`${str} `), str)
        assert.equal(strip(char), char)
      })
    }

    test('should only remove a carriage return that is part of a line ending', () => {
      assert.equal(strip('\r\na\r\n'), 'a')
      assert.equal(strip('\r a \r'), '\r a \r')
      assert.equal(rstrip('a\r\r\n'), 'a\r')
      assert.equal(lstrip('\r\r\na'), '\r\r\na')
    })

    test('prepareSourceString should remove the trailing gap characters of each line', () => {
      assert.deepEqual(
        prepareSourceString(`a \t\r\nb${NBSP}\n${FF}\nc${NUL}\n`),
        ['a', `b${NBSP}`, FF, `c${NUL}`]
      )
    })

    test('prepareSourceArray should remove the trailing gap characters of each line', () => {
      assert.deepEqual(
        prepareSourceArray(['a \t\r\n', 'b \r', `c${NBSP}\n`, `${VT}`]),
        ['a', 'b', `c${NBSP}`, VT]
      )
    })
  })

  describe('Lines', () => {
    test('should not end a paragraph at a line that only contains a no-break space', async () => {
      const output = await convertStringToEmbedded(`a\n${NBSP}\nb`)
      assert.equal((output.match(/<p>/g) || []).length, 1)
      assert.ok(output.includes(`<p>a\n${NBSP}\nb</p>`))
    })

    test('should end a paragraph at a line that only contains a tab', async () => {
      const output = await convertStringToEmbedded('a\n\t\nb')
      assert.equal((output.match(/<p>/g) || []).length, 2)
    })

    test('should not end a paragraph at a line that only contains a form feed', async () => {
      const output = await convertStringToEmbedded(`a\n${FF}\nb`)
      assert.ok(output.includes(`<p>a\n${FF}\nb</p>`))
    })

    test('should keep a null character at the end of a paragraph', async () => {
      const output = await convertStringToEmbedded(`a${NUL}`)
      assert.ok(output.includes(`<p>a${NUL}</p>`))
    })

    test('should remove the trailing spaces and tabs before a Windows line ending', async () => {
      const output = await convertStringToEmbedded('a \t\r\n\r\nb\r\n')
      assert.ok(output.includes('<p>a</p>'))
      assert.ok(output.includes('<p>b</p>'))
    })
  })

  describe('Tables', () => {
    test('should keep a table cell that only contains a no-break space', async () => {
      const output = await convertStringToEmbedded(`|===\n|${NBSP}\n|===`)
      assert.ok(output.includes(`<p class="tableblock">${NBSP}</p></td>`))
    })

    test('should keep the ideographic spaces at the boundaries of a table cell', async () => {
      const output = await convertStringToEmbedded(
        `|===\n|${IDEOGRAPHIC_SPACE}c${IDEOGRAPHIC_SPACE}\n|===`
      )
      assert.ok(
        output.includes(
          `<p class="tableblock">${IDEOGRAPHIC_SPACE}c${IDEOGRAPHIC_SPACE}</p>`
        )
      )
    })

    test('should remove the spaces, tabs and line endings at the boundaries of a table cell', async () => {
      const output = await convertStringToEmbedded(
        '|===\n| \ta\t \n|\tb\n\n| c\n\n|==='
      )
      assert.ok(output.includes('<p class="tableblock">a</p>'))
      assert.ok(output.includes('<p class="tableblock">b</p>'))
      assert.ok(output.includes('<p class="tableblock">c</p>'))
    })

    test('should keep a no-break space at the boundaries of a cell in a CSV table', async () => {
      const output = await convertStringToEmbedded(
        `,===\n${NBSP}a${NBSP}, b \n,===`
      )
      assert.ok(output.includes(`<p class="tableblock">${NBSP}a${NBSP}</p>`))
      assert.ok(output.includes('<p class="tableblock">b</p>'))
    })
  })

  describe('Verbatim blocks', () => {
    test('should not remove a Unicode space from the indentation of a literal paragraph', async () => {
      const output = await convertStringToEmbedded(
        ` a\n${IDEOGRAPHIC_SPACE}b\n c`
      )
      assert.ok(output.includes(`<pre> a\n${IDEOGRAPHIC_SPACE}b\n c</pre>`))
    })

    test('should not remove a Unicode space when the indent attribute is 0', async () => {
      const output = await convertStringToEmbedded(
        `[indent=0]\n----\n${IDEOGRAPHIC_SPACE}a\n${IDEOGRAPHIC_SPACE}${IDEOGRAPHIC_SPACE}b\n----`
      )
      assert.ok(
        output.includes(
          `<pre>${IDEOGRAPHIC_SPACE}a\n${IDEOGRAPHIC_SPACE}${IDEOGRAPHIC_SPACE}b</pre>`
        )
      )
    })

    test('should remove tabs and spaces when the indent attribute is 0', async () => {
      const output = await convertStringToEmbedded(
        '[indent=0]\n----\n  a\n    b\n----'
      )
      assert.ok(output.includes('<pre>a\n  b</pre>'))
    })

    test('should keep the first and the last line of a listing block if they contain a Unicode space', async () => {
      const output = await convertStringToEmbedded(
        `----\n${NBSP}\nx\n${IDEOGRAPHIC_SPACE}\n----`
      )
      assert.ok(output.includes(`<pre>${NBSP}\nx\n${IDEOGRAPHIC_SPACE}</pre>`))
    })

    test('should keep a no-break space in front of the language of a fenced code block', async () => {
      const output = await convertStringToEmbedded(
        `\`\`\`${NBSP}ruby\nputs 1\n\`\`\``
      )
      assert.ok(output.includes(`data-lang="${NBSP}ruby"`))
    })
  })

  describe('Inline macros and formatting', () => {
    test('should keep a no-break space at the boundaries of the keys of a keyboard macro', async () => {
      const output = await convertStringToEmbedded(
        `:experimental:\n\nkbd:[${NBSP}Ctrl+T${NBSP}]`
      )
      assert.ok(output.includes(`<kbd>${NBSP}Ctrl</kbd>+<kbd>T${NBSP}</kbd>`))
    })

    test('should remove the spaces at the boundaries of the keys of a keyboard macro', async () => {
      const output = await convertStringToEmbedded(
        ':experimental:\n\nkbd:[ Ctrl + T ]'
      )
      assert.ok(output.includes('<kbd>Ctrl</kbd>+<kbd>T</kbd>'))
    })

    test('should keep an ideographic space at the boundaries of the label of a button macro', async () => {
      const output = await convertStringToEmbedded(
        `:experimental:\n\nbtn:[${IDEOGRAPHIC_SPACE}OK${IDEOGRAPHIC_SPACE}]`
      )
      assert.ok(
        output.includes(
          `<b class="button">${IDEOGRAPHIC_SPACE}OK${IDEOGRAPHIC_SPACE}</b>`
        )
      )
    })

    test('should keep a no-break space at the boundaries of the items of a menu macro', async () => {
      const output = await convertStringToEmbedded(
        `:experimental:\n\nmenu:File[${NBSP}Save As${NBSP}> ${NBSP}PDF${NBSP}]`
      )
      assert.ok(output.includes(`<b class="submenu">${NBSP}Save As${NBSP}</b>`))
      assert.ok(output.includes(`<b class="menuitem">${NBSP}PDF${NBSP}</b>`))
    })

    test('should keep a no-break space at the boundaries of the text of a footnote', async () => {
      const output = await convertStringToEmbedded(`footnote:[${NBSP}a${NBSP}]`)
      assert.ok(output.includes(`</a>. ${NBSP}a${NBSP}\n`))
    })

    test('should keep a no-break space at the boundaries of the text of an xref', async () => {
      const output = await convertStringToEmbedded(
        `[[a]]\n== A\n\n<<a,${NBSP}b${NBSP}>>`
      )
      assert.ok(output.includes(`<a href="#a">${NBSP}b${NBSP}</a>`))
    })

    test('should only remove the spaces at the start of the text of an xref', async () => {
      const output = await convertStringToEmbedded('[[a]]\n== A\n\n<<a, b >>')
      assert.ok(output.includes('<a href="#a">b </a>'))
    })

    test('should keep a no-break space in the role of a formatted phrase', async () => {
      const output = await convertStringToEmbedded(`[${NBSP}role${NBSP}]#x#`)
      assert.ok(output.includes(`<span class="${NBSP}role${NBSP}">x</span>`))
    })
  })

  describe('Header', () => {
    test('should keep a no-break space at the boundaries of the revision number and date', async () => {
      const doc = await documentFromString(
        `= Title\nAuthor Name\n${NBSP}v1.0${NBSP},${NBSP}2020${NBSP}\n\ntext`
      )
      assert.equal(doc.getAttribute('revnumber'), `1.0${NBSP}`)
      assert.equal(doc.getAttribute('revdate'), `${NBSP}2020${NBSP}`)
    })

    test('should remove the spaces at the boundaries of the revision number and date', async () => {
      const doc = await documentFromString(
        '= Title\nAuthor Name\nv1.0 ,  2020 : remark \n\ntext'
      )
      assert.equal(doc.getAttribute('revnumber'), '1.0')
      assert.equal(doc.getAttribute('revdate'), '2020')
      assert.equal(doc.getAttribute('revremark'), 'remark')
    })

    test('should keep a no-break space at the boundaries of a keyword', async () => {
      const output = await convertString(
        `= Title\n:keywords: ${NBSP}a${NBSP}, b \n\ntext`
      )
      assert.ok(
        output.includes(`<meta name="keywords" content="${NBSP}a${NBSP}, b">`)
      )
    })
  })

  describe('Manpage converter', () => {
    test('should keep a list item that only contains a no-break space', async () => {
      const output = await convertString(
        `= cmd(1)\n\n== Name\n\ncmd - does\n\n== Synopsis\n\n* ${NBSP}\n* b`,
        { backend: 'manpage' }
      )
      assert.ok(output.includes(`.\\}\n${NBSP}\n.RE`))
    })
  })
})
