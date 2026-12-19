// The built-in converters are loaded lazily and kept in a global registry, so a backend that another
// test already used is always available. These tests are in their own file, and each one uses a
// different backend, so that the document header is the first to ask for the converter.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import { SafeMode } from '../src/constants.js'
import { Converter } from '../src/converter.js'
import { convertString, documentFromString } from './harness.js'

const convert = (input, opts = {}) =>
  convertString(input, { safe: SafeMode.SAFE, ...opts })

describe('Backend set in the document header', () => {
  test('should load the manpage converter', async () => {
    const output = await convert(
      '= foo(1)\n:doctype: manpage\n:backend: manpage\n\n== NAME\n\nfoo - puts some foo on the bar'
    )
    assert.ok(output.includes('.TH "FOO" "1"'), output)
  })

  test('should load the converter for an alias and an attribute reference', async () => {
    const doc = await documentFromString(
      '= Title\n:format: docbook\n:backend: {format}\n\ncontent',
      { safe: SafeMode.SAFE }
    )
    assert.equal(doc.getAttribute('backend'), 'docbook5')
    assert.equal(doc.getAttribute('outfilesuffix'), '.xml')
    assert.match(await doc.convert(), /<simpara>content<\/simpara>/)
  })

  test('should use the last backend set in the document header', async () => {
    const doc = await documentFromString(
      '= Title\n:backend: docbook5\n:backend: html5\n\ncontent',
      { safe: SafeMode.SAFE }
    )
    assert.equal(doc.getAttribute('backend'), 'html5')
    assert.equal(doc.getAttribute('outfilesuffix'), '.html')
    assert.match(await doc.convert(), /<p>content<\/p>/)
  })

  test('should ignore the backend set in the document header if the backend is set by the API', async () => {
    const doc = await documentFromString(
      '= Title\n:backend: docbook5\n\ncontent',
      { safe: SafeMode.SAFE, backend: 'html5' }
    )
    assert.equal(doc.getAttribute('backend'), 'html5')
    assert.equal(doc.getAttribute('outfilesuffix'), '.html')
    assert.match(await doc.convert(), /<p>content<\/p>/)
  })

  test('should not load a converter if the entry unsets the backend', async () => {
    const create = Converter.create
    const requested = []
    Converter.create = (backend, ...args) => {
      requested.push(backend)
      return create.call(Converter, backend, ...args)
    }
    try {
      for (const entry of [':!backend: docbook5', ':backend!: docbook5']) {
        const output = await convert(`= Title\n${entry}\n\ncontent`)
        assert.match(output, /<p>content<\/p>/, entry)
      }
    } finally {
      Converter.create = create
    }
    assert.deepEqual(requested, ['html5', 'html5'])
  })

  test('should fail if there is no converter for the backend', async () => {
    await assert.rejects(
      convert('= Title\n:backend: unknown\n\ncontent'),
      /missing converter for backend 'unknown'/
    )
  })

  test('should report a missing converter without the context of the load, like Asciidoctor', async () => {
    const message =
      "asciidoctor: FAILED: missing converter for backend 'unknown'. Processing aborted."
    await assert.rejects(convert('content', { backend: 'unknown' }), {
      name: 'NotImplementedError',
      message,
    })
    await assert.rejects(convert('= Title\n:backend: unknown\n\ncontent'), {
      name: 'NotImplementedError',
      message,
    })
  })
})
