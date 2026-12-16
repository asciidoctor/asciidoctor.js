// The built-in converters are loaded lazily and kept in a global registry, so a backend that another
// test already used is always available. These tests are in their own file, and each one uses a
// different backend, so that the document header is the first to ask for the converter.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import { SafeMode } from '../src/constants.js'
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

  test('should fail if there is no converter for the backend', async () => {
    await assert.rejects(
      convert('= Title\n:backend: unknown\n\ncontent'),
      /missing converter for backend 'unknown'/
    )
  })
})
