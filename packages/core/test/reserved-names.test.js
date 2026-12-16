// Names that are also properties of Object.prototype
//
// Ruby stores ids, paths, attribute names, styles and backend names in a Hash, so a lookup
// of a key that was never stored returns nil. A plain JavaScript object also finds the
// properties it inherits from Object.prototype (constructor, toString, __proto__, …). These
// tests run a fixed list of such names through every entry point that looks up a name coming
// from the document or from the API, to make sure that Asciidoctor.js handles them like
// Asciidoctor (Ruby). When you add a lookup table, add its entry point here.
// See https://github.com/asciidoctor/asciidoctor.js/issues/1960

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import { ConverterFactory, SyntaxHighlighter } from '../src/index.js'
import { deriveBackendTraits } from '../src/converter.js'
import { PathResolver } from '../src/path_resolver.js'
import { assertMessage, usingMemoryLogger } from './helpers.js'
import {
  documentFromString,
  convertStringToEmbedded,
  blockFromString,
} from './harness.js'

const RESERVED_NAMES = [
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '__proto__',
]

// NOTE in the flow of text, __proto__ is an unconstrained emphasis (like in Ruby), so the
// inline entry points are run with the other names only.
const INLINE_RESERVED_NAMES = RESERVED_NAMES.filter(
  (name) => name !== '__proto__'
)

describe('Reserved property names', () => {
  describe('Paths', () => {
    for (const name of RESERVED_NAMES) {
      test(`should partition the path ${name}`, () => {
        const resolver = new PathResolver()
        assert.deepEqual(resolver.partitionPath(name), [[name], null])
        assert.deepEqual(resolver.partitionPath(name, true), [[name], null])
      })

      test(`should convert a block image with the target ${name}`, async () => {
        const output = await convertStringToEmbedded(`image::${name}[]`)
        assert.ok(output.includes(`<img src="${name}"`), output)
      })

      test(`should report a missing include file named ${name}`, async () => {
        await usingMemoryLogger(async (logger) => {
          const output = await convertStringToEmbedded(`include::${name}[]`)
          assert.ok(output.includes('Unresolved directive in'), output)
          assertMessage(logger, 'ERROR', 'include file not found')
        })
      })
    }

    for (const name of INLINE_RESERVED_NAMES) {
      test(`should convert an inline image with the target ${name}`, async () => {
        const output = await convertStringToEmbedded(`look image:${name}[]`)
        assert.ok(output.includes(`<img src="${name}" alt="${name}">`), output)
      })

      test(`should not resolve an xref to the document ${name}.adoc to the current document`, async () => {
        const output = await convertStringToEmbedded(
          `xref:${name}.adoc[] and <<${name}.adoc#a>>`
        )
        assert.ok(
          output.includes(`<a href="${name}.html">${name}.html</a>`),
          output
        )
        assert.ok(
          output.includes(`<a href="${name}.html#a">${name}.html</a>`),
          output
        )
      })
    }
  })

  describe('Substitutions', () => {
    for (const name of RESERVED_NAMES) {
      test(`should warn if the subs attribute of a block is ${name}`, async () => {
        await usingMemoryLogger(async (logger) => {
          const output = await convertStringToEmbedded(
            `[subs="${name}"]\nhello`
          )
          assert.ok(output.includes('<p>hello</p>'), output)
          assertMessage(
            logger,
            'WARN',
            `invalid substitution type for paragraph: ${name}`
          )
        })
      })
    }

    // NOTE the subs of a pass macro only match lowercase letters
    test('should warn if the subs of a pass macro is constructor', async () => {
      await usingMemoryLogger(async (logger) => {
        const output = await convertStringToEmbedded('pass:constructor[x]')
        assert.ok(output.includes('<p>x</p>'), output)
        assertMessage(
          logger,
          'WARN',
          'invalid substitution type for passthrough macro: constructor'
        )
      })
    })
  })

  describe('Registries', () => {
    for (const name of RESERVED_NAMES) {
      test(`should not find a converter for the backend ${name}`, async () => {
        assert.equal(ConverterFactory.for(name), undefined)
        assert.equal(await ConverterFactory.create(name), null)
      })

      test(`should report a missing converter for the backend ${name}`, async () => {
        await assert.rejects(
          () => convertStringToEmbedded('text', { backend: name }),
          (err) => {
            assert.ok(
              err.message.includes(`missing converter for backend '${name}'`),
              err.message
            )
            return true
          }
        )
      })

      test(`should derive the traits of the backend ${name}`, () => {
        assert.deepEqual(deriveBackendTraits(name), {
          basebackend: name,
          filetype: name,
          outfilesuffix: `.${name}`,
        })
      })

      test(`should not find a syntax highlighter named ${name}`, async () => {
        assert.equal(SyntaxHighlighter.for(name), null)
        const output = await convertStringToEmbedded(
          `:source-highlighter: ${name}\n\n[source,js]\n----\na\n----`
        )
        assert.ok(
          output.includes(
            '<pre class="highlight"><code class="language-js" data-lang="js">a</code></pre>'
          ),
          output
        )
      })
    }
  })

  describe('Counters', () => {
    for (const name of RESERVED_NAMES) {
      test(`should increment a counter named ${name}`, async () => {
        const doc = await documentFromString('')
        assert.equal(doc.counter(name), 1)
        assert.equal(doc.counter(name), 2)
        assert.equal(doc.getAttribute(name), 2)
      })
    }

    // NOTE an attribute reference only matches a lowercase name
    test('should resolve a counter reference named constructor', async () => {
      const output = await convertStringToEmbedded(
        '{counter:constructor} {counter:constructor} {constructor}'
      )
      assert.ok(output.includes('<p>1 2 2</p>'), output)
    })
  })

  describe('References', () => {
    test('should not make the generated id constructor unique if it is not in use', async () => {
      const output = await convertStringToEmbedded(
        ':idprefix:\n:idseparator: -\n\n== Constructor\n\nSee <<constructor>>.'
      )
      assert.ok(
        output.includes('<h2 id="constructor">Constructor</h2>'),
        output
      )
      assert.ok(
        output.includes('<a href="#constructor">Constructor</a>'),
        output
      )
    })

    test('should make the generated id constructor unique if it is in use', async () => {
      const output = await convertStringToEmbedded(
        ':idprefix:\n:idseparator: -\n\n== Constructor\n\n== Constructor'
      )
      assert.ok(
        output.includes('<h2 id="constructor">Constructor</h2>'),
        output
      )
      assert.ok(
        output.includes('<h2 id="constructor-2">Constructor</h2>'),
        output
      )
    })

    for (const name of RESERVED_NAMES) {
      test(`should register the id ${name} assigned to a section`, async () => {
        await usingMemoryLogger(async (logger) => {
          const doc = await documentFromString(`[[${name}]]\n== Sec`)
          assert.equal(logger.messages.length, 0)
          assert.equal(doc.getRefs()[name], doc.blocks[0])
        })
      })

      test(`should warn if the id ${name} is assigned twice`, async () => {
        await usingMemoryLogger(async (logger) => {
          await documentFromString(`[[${name}]]\n== A\n\n[[${name}]]\n== B`)
          assertMessage(
            logger,
            'WARN',
            `id assigned to section already in use: ${name}`
          )
        })
      })

      test(`should not find a reference with the id ${name} in an empty catalog`, async () => {
        const doc = await documentFromString('text')
        assert.equal(doc.getRefs()[name], undefined)
        assert.equal(doc.resolveId(name), null)
      })
    }

    for (const name of INLINE_RESERVED_NAMES) {
      test(`should resolve an xref to a section with the id ${name}`, async () => {
        const output = await convertStringToEmbedded(
          `[[${name}]]\n== Sec\n\nSee <<${name}>>.`
        )
        assert.ok(output.includes(`<a href="#${name}">Sec</a>`), output)
      })

      // NOTE a natural xref is only attempted if the target has a space or an uppercase letter
      if (name !== name.toLowerCase()) {
        test(`should resolve a natural xref to a section titled ${name}`, async () => {
          const output = await convertStringToEmbedded(
            `== ${name}\n\nSee <<${name}>>.`
          )
          assert.ok(
            output.includes(`<a href="#_${name.toLowerCase()}">${name}</a>`),
            output
          )
        })
      }

      test(`should not resolve an xref to the unknown id ${name}`, async () => {
        const output = await convertStringToEmbedded(`See <<${name}>>.`)
        assert.ok(output.includes(`<a href="#${name}">[${name}]</a>`), output)
      })
    }
  })

  describe('Preprocessor conditionals', () => {
    for (const name of RESERVED_NAMES) {
      test(`should skip ifdef::${name}[] if the attribute is not set`, async () => {
        assert.equal(await convertStringToEmbedded(`ifdef::${name}[text]`), '')
        assert.equal(
          await convertStringToEmbedded(`ifdef::${name},unknown[text]`),
          ''
        )
        assert.equal(
          await convertStringToEmbedded(`ifdef::${name}+backend[text]`),
          ''
        )
      })

      test(`should keep ifndef::${name}[] if the attribute is not set`, async () => {
        for (const target of [name, `${name},unknown`, `${name}+unknown`]) {
          const output = await convertStringToEmbedded(
            `ifndef::${target}[text]`
          )
          assert.ok(output.includes('<p>text</p>'), `${target}: ${output}`)
        }
      })
    }
  })

  describe('Attributes', () => {
    for (const name of RESERVED_NAMES) {
      test(`should not find the attribute ${name} on a block`, async () => {
        const block = await blockFromString('text')
        assert.equal(block.hasAttribute(name), false)
        assert.equal(block.hasAttribute(name, null, true), false)
        assert.equal(block.hasAttribute(name, 'value', true), false)
        assert.equal(block.isAttribute(name), false)
        assert.equal(block.getAttribute(name), null)
        assert.equal(block.getAttribute(name, 'default'), 'default')
        assert.equal(block.getAttribute(name, 'default', true), 'default')
        assert.equal(block.removeAttribute(name), undefined)
      })

      test(`should not find the attribute ${name} on a document`, async () => {
        const doc = await documentFromString('text')
        assert.equal(doc.hasAttribute(name), false)
        assert.equal(doc.getAttribute(name), null)
        assert.equal(doc.getAttribute(name, 'default'), 'default')
        assert.equal(doc.removeAttribute(name), undefined)
      })
    }

    for (const name of RESERVED_NAMES) {
      test(`should set the attribute ${name} on a block if overwrite is false`, async () => {
        const block = await blockFromString('text')
        assert.equal(block.setAttribute(name, 'value', false), true)
        assert.equal(block.getAttribute(name), 'value')
        assert.equal(block.setAttribute(name, 'other', false), false)
        assert.equal(block.getAttribute(name), 'value')
      })

      test(`should set the header attribute ${name} if overwrite is false`, async () => {
        const doc = await documentFromString('text')
        assert.equal(doc.setHeaderAttribute(name, 'value', false), true)
        assert.equal(doc.setHeaderAttribute(name, 'other', false), false)
      })

      test(`should resolve a reference to the attribute ${name}`, async () => {
        const output = await convertStringToEmbedded(
          `:${name}: value\n\n[subs=attributes]\n....\n{${name}}\n....`
        )
        assert.ok(output.includes('<pre>value</pre>'), output)
      })

      test(`should keep ifdef::${name}[] if the attribute is set`, async () => {
        const output = await convertStringToEmbedded(
          `:${name}:\n\nifdef::${name}[text]`
        )
        assert.ok(output.includes('<p>text</p>'), output)
      })

      test(`should restore the body attribute ${name} after parsing`, async () => {
        const doc = await documentFromString(`text\n\n:${name}: value`)
        assert.equal(doc.hasAttribute(name.toLowerCase()), false)
      })

      test(`should assign the block attribute ${name}`, async () => {
        const block = await blockFromString(`[${name}=value]\ntext`)
        assert.equal(block.getAttribute(name), 'value')
        assert.equal(block.hasAttribute(name), true)
      })

      test(`should assign the attribute ${name} passed to the API`, async () => {
        for (const attributes of [
          { [name]: 'value' },
          [`${name}=value`],
          `${name}=value`,
        ]) {
          const doc = await documentFromString(`:${name}: other`, {
            attributes,
          })
          assert.equal(doc.getAttribute(name.toLowerCase()), 'value')
          assert.equal(doc.isAttributeLocked(name.toLowerCase()), true)
        }
      })

      test(`should pass the attribute ${name} to a nested document`, async () => {
        const output = await convertStringToEmbedded(
          `:${name}: value\n\n|===\na|ifdef::${name}[text]\n|===`
        )
        assert.ok(output.includes('<p>text</p>'), output)
      })
    }
  })

  describe('Styles', () => {
    for (const name of RESERVED_NAMES) {
      test(`should not set the type of an ordered list with the style ${name}`, async () => {
        const list = await blockFromString(`[${name}]\n. a`)
        assert.equal(list.listMarkerKeyword(), undefined)
        const output = await convertStringToEmbedded(`[${name}]\n. a`)
        assert.ok(output.includes(`<ol class="${name}">`), output)
      })

      test(`should convert a description list with the style ${name} to DocBook`, async () => {
        const output = await convertStringToEmbedded(`[${name}]\na:: b`, {
          backend: 'docbook5',
        })
        assert.ok(output.includes('<variablelist'), output)
        assert.ok(output.includes('<term>a</term>'), output)
      })
    }
  })
})
