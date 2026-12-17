import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import nunjucks from 'nunjucks'
import dot from 'dot'

import { load } from '../src/load.js'
import { TemplateConverter } from '../src/converter/template.js'
import { ConverterBase } from '../src/converter.js'
import { TemplateEngine } from '../src/index.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const TEMPLATES_DIR = join(__dirname, 'fixtures', 'templates')

async function convert(source, options = {}) {
  const doc = await load(source, options)
  return doc.convert()
}

describe('Using a template converter', () => {
  test('should use a Pug template', async () => {
    const result = await convert('content', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'pug'),
    })
    assert.ok(
      result.includes('<p class="paragraph-pug">content</p>'),
      `Unexpected output:\n${result}`
    )
  })

  test('should use a Nunjucks template', async () => {
    const result = await convert('content', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'nunjucks'),
    })
    assert.ok(
      result.includes('<p class="paragraph-nunjucks">content</p>'),
      `Unexpected output:\n${result}`
    )
  })

  test('should use an EJS template', async () => {
    const result = await convert('content', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'ejs'),
    })
    assert.ok(
      result.includes('<p class="paragraph-ejs">content</p>'),
      `Unexpected output:\n${result}`
    )
  })

  test('should use a Handlebars template', async () => {
    const result = await convert('content', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'handlebars'),
    })
    assert.ok(
      result.includes('<p class="paragraph-handlebars">content</p>'),
      `Unexpected output:\n${result}`
    )
  })

  test('should use a doT template', async () => {
    const options = {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'dot'),
      template_engine: 'dot',
    }
    TemplateConverter.TemplateEngine.register('dot', {
      compile(file, _name) {
        const fn = dot.template(readFileSync(file, 'utf8'))
        return { render: (ctx) => fn(ctx) }
      },
    })
    const result = await convert('content', options)
    assert.ok(
      result.includes('<p class="paragraph-dot">content</p>'),
      `Unexpected output:\n${result}`
    )
  })

  test('should use a JavaScript template', async () => {
    const result = await convert('*bold* statement', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'js'),
    })
    assert.ok(
      result.includes(
        '<p class="paragraph-js"><strong>bold</strong> statement</p>'
      ),
      `Unexpected output:\n${result}`
    )
  })

  test('should use custom templates alongside the built-in DocBook 5 converter', async () => {
    const result = await convert('*bold* statement', {
      safe: 'safe',
      backend: 'docbook5',
      template_dirs: [join(TEMPLATES_DIR, 'js')],
    })
    assert.equal(
      result,
      '<p class="paragraph-js"><emphasis role="strong">bold</emphasis> statement</p>'
    )
  })

  test('should use custom templates when the backend is set in the document header', async () => {
    const result = await convert(
      '= foo(1)\n:doctype: manpage\n:backend: manpage\n\n== NAME\n\nfoo - bar\n\n== SYNOPSIS\n\ncontent',
      {
        safe: 'safe',
        template_dirs: [join(TEMPLATES_DIR, 'js')],
      }
    )
    assert.ok(
      result.includes('.SH "SYNOPSIS"'),
      `Unexpected output:\n${result}`
    )
    assert.ok(
      result.includes('<p class="paragraph-js">content</p>'),
      `Unexpected output:\n${result}`
    )
  })

  test('should use custom templates when the document header sets the backend to an alias', async () => {
    const doc = await load('= Title\n:backend: docbook\n\n*bold* statement', {
      safe: 'safe',
      template_dirs: [join(TEMPLATES_DIR, 'js')],
    })
    assert.equal(doc.getAttribute('backend'), 'docbook5')
    assert.equal(doc.getAttribute('outfilesuffix'), '.xml')
    assert.ok(
      (await doc.convert()).includes(
        '<p class="paragraph-js"><emphasis role="strong">bold</emphasis> statement</p>'
      )
    )
  })

  test('should use custom templates when the document header sets the backend again', async () => {
    const doc = await load(
      '= Title\n:backend: docbook5\n:backend: html5\n\n*bold* statement',
      {
        safe: 'safe',
        template_dirs: [join(TEMPLATES_DIR, 'js')],
      }
    )
    assert.equal(doc.getAttribute('backend'), 'html5')
    assert.ok(
      (await doc.convert()).includes(
        '<p class="paragraph-js"><strong>bold</strong> statement</p>'
      )
    )
  })

  test('should use the XML syntax of the built-in converter when the backend is xhtml5', async () => {
    for (const [input, options] of [
      ["= Title\n:backend: xhtml5\n\ncontent\n\n'''", {}],
      ["content\n\n'''", { backend: 'xhtml5' }],
    ]) {
      const doc = await load(input, {
        safe: 'safe',
        template_dirs: [join(TEMPLATES_DIR, 'js')],
        ...options,
      })
      const result = await doc.convert()
      assert.equal(doc.getAttribute('htmlsyntax'), 'xml')
      assert.ok(result.includes('<p class="paragraph-js">content</p>'), result)
      assert.ok(result.includes('<hr/>'), result)
    }
  })

  test('should fall back to the converter of the delegate backend', async () => {
    for (const [input, options] of [
      ["= Title\n:backend: custom:html5\n\ncontent\n\n'''", {}],
      ["content\n\n'''", { backend: 'custom:html5' }],
    ]) {
      const doc = await load(input, {
        safe: 'safe',
        template_dirs: [join(TEMPLATES_DIR, 'js')],
        ...options,
      })
      const result = await doc.convert()
      assert.equal(doc.getAttribute('backend'), 'custom')
      assert.equal(doc.getAttribute('basebackend'), 'html')
      assert.equal(doc.getAttribute('outfilesuffix'), '.html')
      assert.ok(result.includes('<p class="paragraph-js">content</p>'), result)
      assert.ok(result.includes('<hr>'), result)
    }
  })

  // each case sets the backend with the backend option, in the document header, or not at all
  const backendCases = [
    ["content\n\n'''", { backend: 'custom' }],
    ["= Title\n:backend: custom\n\ncontent\n\n'''", {}],
    ["content\n\n'''", {}],
  ]

  test('should use the converter passed as an option on its own if it does not support templates', async () => {
    class CustomConverter extends ConverterBase {
      async convert_embedded(node) {
        return `<custom>${await node.content()}</custom>`
      }

      convert_paragraph() {
        return 'custom paragraph'
      }

      convert_thematic_break() {
        return 'custom break'
      }
    }
    for (const converter of [CustomConverter, new CustomConverter('custom')]) {
      for (const [input, options] of backendCases) {
        const doc = await load(input, {
          safe: 'safe',
          converter,
          template_dirs: [join(TEMPLATES_DIR, 'js')],
          ...options,
        })
        assert.ok(doc.getConverter() instanceof CustomConverter)
        assert.equal(
          await doc.convert(),
          '<custom>custom paragraph\ncustom break</custom>'
        )
      }
    }
  })

  test('should use custom templates alongside the converter passed as an option if it supports templates', async () => {
    class CustomConverter extends ConverterBase {
      constructor(backend, opts) {
        super(backend, opts)
        this.supportsTemplates()
      }

      async convert_embedded(node) {
        return `<custom>${await node.content()}</custom>`
      }

      convert_paragraph() {
        return 'custom paragraph'
      }

      convert_thematic_break() {
        return 'custom break'
      }
    }
    for (const converter of [CustomConverter, new CustomConverter('custom')]) {
      for (const [input, options] of backendCases) {
        const result = await convert(input, {
          safe: 'safe',
          converter,
          template_dirs: [join(TEMPLATES_DIR, 'js')],
          ...options,
        })
        assert.equal(
          result,
          '<custom><p class="paragraph-js">content</p>\ncustom break</custom>'
        )
      }
    }
  })

  test('should use a JavaScript template that returns a promise', async () => {
    const result = await convert('*bold* statement', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'js-promises'),
    })
    assert.ok(
      result.includes(
        '<p class="paragraph-promises-js"><strong>bold</strong> statement</p>'
      ),
      `Unexpected output:\n${result}`
    )
  })

  test('should use a custom template engine that compiles and renders asynchronously', async () => {
    TemplateEngine.register('tpl', {
      async compile(file, _name) {
        const source = await readFile(file, 'utf8')
        return {
          async render({ node }) {
            return source.replace('{{content}}', node.getContent())
          },
        }
      },
    })
    try {
      const result = await convert('*bold* statement', {
        safe: 'safe',
        backend: 'html5',
        template_dir: join(TEMPLATES_DIR, 'async-engine'),
        template_engine: 'tpl',
      })
      assert.ok(
        result.includes(
          '<p class="paragraph-async-engine"><strong>bold</strong> statement</p>'
        ),
        `Unexpected output:\n${result}`
      )
    } finally {
      delete TemplateEngine.registry.tpl
    }
  })

  test('should expose the TemplateEngine registry on the TemplateConverter class', () => {
    assert.equal(TemplateConverter.TemplateEngine, TemplateEngine)
  })

  // https://github.com/asciidoctor/asciidoctor.js/issues/1841
  // A JavaScript template must be applied regardless of its file extension
  // (.js, .cjs, .mjs) and of the module format of the project (ESM or CJS).
  describe('should apply a JavaScript template regardless of extension/format', () => {
    for (const { name, dir, cssClass } of [
      {
        name: 'a .cjs file (always CommonJS)',
        dir: 'js',
        cssClass: 'paragraph-js',
      },
      {
        name: 'a .js file in a "type": "commonjs" project (CommonJS)',
        dir: 'js-cjs',
        cssClass: 'paragraph-js-cjs',
      },
      {
        name: 'a .js file in a "type": "module" project (ESM)',
        dir: 'js-esm',
        cssClass: 'paragraph-js-esm',
      },
      {
        name: 'a .mjs file (always ESM)',
        dir: 'mjs',
        cssClass: 'paragraph-mjs',
      },
    ]) {
      test(name, async () => {
        const result = await convert('content', {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, dir),
        })
        assert.ok(
          result.includes(`<p class="${cssClass}">content</p>`),
          `Unexpected output:\n${result}`
        )
      })
    }
  })

  // A helpers file must be loaded regardless of its extension and module
  // format, just like the render templates it supports.
  describe('should load a helpers file regardless of extension/format', () => {
    for (const { name, dir, cssClass, greeting } of [
      {
        name: 'ESM helpers.js with named exports',
        dir: 'js-esm-helpers',
        cssClass: 'paragraph-esm-helpers',
        greeting: 'esm-helper',
      },
      {
        name: 'ESM helpers.mjs with a default export object',
        dir: 'mjs-helpers',
        cssClass: 'paragraph-mjs-helpers',
        greeting: 'mjs-helper',
      },
    ]) {
      test(name, async () => {
        const result = await convert('content', {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, dir),
        })
        assert.ok(
          result.includes(`<p class="${cssClass}">${greeting}:content</p>`),
          `Unexpected output:\n${result}`
        )
      })
    }
  })

  test('should handle a given node', async () => {
    const doc = await load('content', {
      safe: 'safe',
      backend: '-',
      template_dir: join(TEMPLATES_DIR, 'nunjucks'),
    })
    const templateConverter = doc.getConverter()
    assert.equal(templateConverter.handles('paragraph'), true)
    assert.equal(templateConverter.handles('admonition'), false)
  })

  test('should convert a given node', async () => {
    const { Block } = await import('../src/block.js')
    const doc = await load('content', {
      safe: 'safe',
      backend: '-',
      template_dir: join(TEMPLATES_DIR, 'nunjucks'),
    })
    const templateConverter = doc.getConverter()
    const paragraph = Block.create(doc, 'paragraph', {
      source: 'This is a <test>',
    })
    const result = await templateConverter.convert(paragraph, 'paragraph')
    assert.equal(
      result,
      '<p class="paragraph-nunjucks">This is a &lt;test&gt;</p>'
    )
  })

  test('should get templates', async () => {
    const doc = await load('content', {
      safe: 'safe',
      backend: '-',
      template_dir: join(TEMPLATES_DIR, 'nunjucks'),
    })
    const templateConverter = doc.getConverter()
    const templates = templateConverter.getTemplates()
    assert.ok(templates.paragraph, 'Expected paragraph template')
    assert.equal(templates.admonition, undefined)
  })

  test('should get the template converter caches', async () => {
    TemplateConverter.clearCache()
    const templateDir = join(TEMPLATES_DIR, 'nunjucks')
    await load('content', {
      safe: 'safe',
      backend: '-',
      template_dir: templateDir,
    })
    const cache = TemplateConverter.getCache()
    const templatesPattern = resolve(templateDir, '*').replace(/\\/g, '/')
    assert.ok(cache.scans[templatesPattern], 'Expected scan cache entry')
    assert.ok(
      cache.scans[templatesPattern].paragraph,
      'Expected paragraph in scan cache'
    )
    const templateFilePath = resolve(templateDir, 'paragraph.njk')
    assert.ok(
      cache.templates[templateFilePath],
      'Expected template file in template cache'
    )
  })

  test('should replace an existing template', async () => {
    const doc = await load('content', {
      safe: 'safe',
      backend: '-',
      template_dir: join(TEMPLATES_DIR, 'nunjucks'),
    })
    const templateConverter = doc.getConverter()
    const template = nunjucks.compile(
      '<p class="paragraph nunjucks">{{ node.getContent() }}</p>'
    )
    templateConverter.register('paragraph', template)
    const templates = templateConverter.getTemplates()
    assert.ok(templates.paragraph, 'Expected replaced paragraph template')
  })

  test('should register a new template', async () => {
    const doc = await load('content', {
      safe: 'safe',
      backend: '-',
      template_dir: join(TEMPLATES_DIR, 'nunjucks'),
    })
    const templateConverter = doc.getConverter()
    const template = nunjucks.compile(`<article class="message is-info">
  <div class="message-header">
    <p>{{ node.getAttribute('textlabel') }}</p>
  </div>
  <div class="message-body">
    {{ node.getContent() }}
  </div>
</article>`)
    templateConverter.register('admonition', template)
    const templates = templateConverter.getTemplates()
    assert.ok(
      templates.admonition,
      'Expected admonition template to be registered'
    )
  })

  test('should create an isolated environment per template directory', async () => {
    const result = await convert(
      `
image:a.png[]

image::b.png[]
`,
      {
        safe: 'safe',
        backend: 'html5',
        template_dirs: [
          join(TEMPLATES_DIR, 'nunjucks-ctx-a'),
          join(TEMPLATES_DIR, 'nunjucks-ctx-b'),
        ],
      }
    )
    assert.equal(
      result,
      `<p class="paragraph"><img class="inline" src="https://cdn.jsdelivr.net/a.png"/></p>
<img src="https://cdn.statically.io/b.png"/>`
    )
  })

  test('should wait for an asynchronous configure function in the helpers file', async () => {
    const result = await convert('content', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'nunjucks-async-helpers'),
    })
    assert.ok(
      result.includes('<p class="paragraph-async-helpers">content!</p>'),
      `Unexpected output:\n${result}`
    )
  })

  test('should allow to use different template engines inside the same directory', async () => {
    const result = await convert(
      `This a paragraph with an inline image image:b.png[].
And here's a block image:

image::b.png[]
`,
      {
        safe: 'safe',
        backend: 'html5',
        template_dir: join(TEMPLATES_DIR, 'mixed'),
      }
    )
    assert.equal(
      result,
      `<p class="paragraph-handlebars">This a paragraph with an inline image <img class="inline" src="https://cdn.jsdelivr.net/b.png"/>.
And here&#8217;s a block image:</p>
<div class="imageblock">
<div class="content">
<img src="b.png" alt="b">
</div>
</div>`
    )
  })

  test('should resolve Nunjucks include', async () => {
    const result = await convert(
      `
* foo
* bar
* baz
`,
      {
        safe: 'safe',
        backend: 'html5',
        template_dir: join(TEMPLATES_DIR, 'nunjucks-include'),
      }
    )
    assert.equal(
      result.replace(/\r/g, '').replace(/\n/g, ''),
      '<ul class="ulist"><p>foo</p><p>bar</p><p>baz</p></ul>'
    )
  })

  test('should configure Nunjucks environment using the template_engine_options', async () => {
    const result = await convert(
      'Simple paragraph with an inline image image:cat.png[]',
      {
        safe: 'safe',
        backend: 'html5',
        template_dir: join(TEMPLATES_DIR, 'nunjucks'),
        template_cache: false,
        template_engine_options: {
          nunjucks: {
            autoescape: false,
            web: { async: true },
          },
        },
      }
    )
    assert.equal(
      result,
      '<p class="paragraph-nunjucks">Simple paragraph with an inline image <span class="image"><img src="cat.png" alt="cat"></span></p>'
    )
  })

  test('should configure Handlebars environment using the template_engine_options', async () => {
    const result = await convert(
      'Simple paragraph with an inline image image:cat.png[]',
      {
        safe: 'safe',
        backend: 'html5',
        template_dir: join(TEMPLATES_DIR, 'handlebars'),
        template_cache: false,
        template_engine_options: {
          handlebars: { noEscape: true },
        },
      }
    )
    assert.equal(
      result,
      '<p class="paragraph-handlebars">Simple paragraph with an inline image <span class="image"><img src="cat.png" alt="cat"></span></p>'
    )
  })

  test('should configure Pug templates using the template_engine_options', async () => {
    const result = await convert('image:cat.png[]', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'pug'),
      template_cache: false,
      template_engine_options: {
        pug: { doctype: 'xml' },
      },
    })
    assert.equal(
      result,
      '<p class="paragraph-pug"><img src="cat.png"></img></p>'
    )
  })

  test('should configure EJS templates using the template_engine_options', async () => {
    const result = await convert('A simple paragraph.', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'ejs-custom-delimiters'),
      template_cache: false,
      template_engine_options: {
        ejs: {
          delimiter: '?',
          openDelimiter: '[',
          closeDelimiter: ']',
        },
      },
    })
    assert.equal(result, '<p class="paragraph-ejs">A simple paragraph.</p>')
  })

  test('should resolve conflicts consistently when the same template exists in multiple directories', async () => {
    let result = await convert('a simple paragraph', {
      safe: 'safe',
      backend: 'html5',
      template_dirs: [
        join(TEMPLATES_DIR, 'nunjucks'),
        join(TEMPLATES_DIR, 'nunjucks-ctx-b'),
      ],
    })
    assert.equal(result, '<p class="paragraph">a simple paragraph</p>')

    result = await convert('a simple paragraph', {
      safe: 'safe',
      backend: 'html5',
      template_dirs: [
        join(TEMPLATES_DIR, 'nunjucks-ctx-b'),
        join(TEMPLATES_DIR, 'nunjucks'),
      ],
    })
    assert.equal(result, '<p class="paragraph-nunjucks">a simple paragraph</p>')
  })

  test('should resolve conflicts consistently when the same template exists in the same directory', async () => {
    const result = await convert('a simple paragraph', {
      safe: 'safe',
      backend: 'html5',
      template_dir: join(TEMPLATES_DIR, 'conflict'),
    })
    assert.equal(result, '<p class="paragraph-nunjucks">a simple paragraph</p>')
  })

  test('should cache helpers', async () => {
    const options = {
      safe: 'safe',
      backend: 'html5',
      template_cache: true,
      template_dir: join(TEMPLATES_DIR, 'helpers'),
    }
    const first = await convert('image::test.png[]', options)
    assert.equal(first, 'value')
    const second = await convert('image::test.png[]', options)
    assert.equal(second, 'value')
  })

  describe('Using Handlebar helpers', () => {
    test('should render the id', async () => {
      const content = `
[#id1]
content`
      const result = (
        await convert(content, {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, 'handlebars-json'),
        })
      ).replace(/\s{2,}|\r?\n|\r/g, '')
      const expected =
        '<div id="id1" class="paragraph-handlebars"><p>content</p>\n</div>'.replace(
          /\s{2,}|\r?\n|\r/g,
          ''
        )
      assert.ok(
        result.includes(expected),
        `Expected:\n${expected}\nIn:\n${result}`
      )
    })

    test('should render additional classes of the paragraph', async () => {
      const content = `
[#id1.text-center]
content`
      const result = (
        await convert(content, {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, 'handlebars-json'),
        })
      ).replace(/\s{2,}|\r?\n|\r/g, '')
      const expected = `<div id="id1" class="paragraph-handlebars text-center">
  <p>content</p>
</div>`.replace(/\s{2,}|\r?\n|\r/g, '')
      assert.ok(
        result.includes(expected),
        `Expected:\n${expected}\nIn:\n${result}`
      )
    })

    test('should render the title of the paragraph', async () => {
      const content = `
.MyTitle
[#id1.text-center]
content`
      const result = (
        await convert(content, {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, 'handlebars-json'),
        })
      ).replace(/\s{2,}|\r?\n|\r/g, '')
      const expected = `<div id="id1" class="paragraph-handlebars text-center">
  <div class="title">MyTitle</div>
  <p>content</p>
</div>`.replace(/\s{2,}|\r?\n|\r/g, '')
      assert.ok(
        result.includes(expected),
        `Expected:\n${expected}\nIn:\n${result}`
      )
    })

    test('should render an ordered list', async () => {
      const content = `
. Item1
. Item2`
      const result = (
        await convert(content, {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, 'handlebars-json'),
        })
      ).replace(/\s{2,}|\r?\n|\r/g, '')
      const expected = `<div class="olist arabic">
  <ol class="arabic">
    <li><p>Item1</p>
    </li>
    <li><p>Item2</p>
    </li>
  </ol>
</div>`.replace(/\s{2,}|\r?\n|\r/g, '')
      assert.ok(
        result.includes(expected),
        `Expected:\n${expected}\nIn:\n${result}`
      )
    })

    test('should render a nested ordered list', async () => {
      const content = `
. Item1
.. Item1.1`
      const result = (
        await convert(content, {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, 'handlebars-json'),
        })
      ).replace(/\s{2,}|\r?\n|\r/g, '')
      const expected = `<div class="olist arabic">
      <ol class="arabic">
        <li><p>Item1</p>
          <div class="olist loweralpha">
          <ol class="loweralpha">
            <li><p>Item1.1</p></li>
          </ol>
        </div>
        </li>
      </ol>
</div>`.replace(/\s{2,}|\r?\n|\r/g, '')
      assert.ok(
        result.includes(expected),
        `Expected:\n${expected}\nIn:\n${result}`
      )
    })

    test('should recognize the reversed option of the list', async () => {
      const content = `
[%reversed]
. Item1
. Item2`
      const result = (
        await convert(content, {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, 'handlebars-json'),
        })
      ).replace(/\s{2,}|\r?\n|\r/g, '')
      const expected = `<div class="olist arabic">
  <ol class="arabic" reversed="true">
    <li><p>Item1</p>
    </li>
    <li><p>Item2</p>
    </li>
  </ol>
</div>`.replace(/\s{2,}|\r?\n|\r/g, '')
      assert.ok(
        result.includes(expected),
        `Expected:\n${expected}\nIn:\n${result}`
      )
    })

    test('should recognize the start attribute of the list', async () => {
      const content = `
[start=4]
. Item1
. Item2`
      const result = (
        await convert(content, {
          safe: 'safe',
          backend: 'html5',
          template_dir: join(TEMPLATES_DIR, 'handlebars-json'),
        })
      ).replace(/\s{2,}|\r?\n|\r/g, '')
      const expected = `<div class="olist arabic">
  <ol class="arabic" start="4">
    <li><p>Item1</p>
    </li>
    <li><p>Item2</p>
    </li>
  </ol>
</div>`.replace(/\s{2,}|\r?\n|\r/g, '')
      assert.ok(
        result.includes(expected),
        `Expected:\n${expected}\nIn:\n${result}`
      )
    })
  })
})
