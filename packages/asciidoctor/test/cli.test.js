import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { Options, Invoker } from '../lib/cli.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CLI = join(__dirname, '..', 'bin', 'asciidoctor')

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', ...opts })
}

describe('CLI smoke tests', () => {
  test('--version prints version info', () => {
    const result = cli(['--version'])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /Asciidoctor\.js/)
    assert.match(result.stdout, /CLI version/)
  })

  test('-V prints version info', () => {
    const result = cli(['-V'])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /Asciidoctor\.js/)
  })

  test('--help prints usage', () => {
    const result = cli(['--help'])
    assert.equal(result.status, 0)
    assert.match(result.stderr, /asciidoctor \[options\.\.\.\] files\.\.\./)
    assert.match(result.stderr, /--backend/)
  })

  test('-h prints usage', () => {
    const result = cli(['-h'])
    assert.equal(result.status, 0)
    assert.equal(result.stderr, `${new Options().buildHelpText()}\n`)
    assert.match(result.stderr, /^ {2}-h, --help /m)
  })

  test('no arguments prints usage', () => {
    const result = cli([])
    assert.equal(result.status, 0)
    assert.match(result.stderr, /asciidoctor \[options\.\.\.\] files\.\.\./)
  })

  test('an unknown option reports the error and usage without converting the file', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      writeFileSync(join(tmpDir, 'doc.adoc'), 'A paragraph.')
      const result = cli(['--nope', 'doc.adoc'], { cwd: tmpDir })
      assert.equal(result.status, 1)
      assert.equal(result.stderr, `asciidoctor: invalid option: --nope\n${new Options().buildHelpText()}\n`)
      assert.equal(result.stdout, '')
      assert.equal(existsSync(join(tmpDir, 'doc.html')), false)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('a boolean option with a value reports the error and usage', () => {
    const result = cli(['--embedded=x', '-'], { input: 'A paragraph.' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^asciidoctor: .*--embedded.*does not take an argument\nasciidoctor \[options/)
    assert.equal(result.stdout, '')
  })

  test('a string option without a value reports the error and usage', () => {
    const result = cli(['doc.adoc', '-o'])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^asciidoctor: Option '-o' argument missing\nasciidoctor \[options/)
    assert.equal(result.stdout, '')
  })

  test('a string option accepts a value that starts with a dash as a separate argument', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      writeFileSync(join(tmpDir, 'doc.adoc'), 'A paragraph.')
      const result = cli(['-e', '-o', '-out.html', '--destination-dir', '-dir', 'doc.adoc'], { cwd: tmpDir })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stderr, '')
      assert.equal(
        readFileSync(join(tmpDir, '-dir', '-out.html'), 'utf8'),
        '<div class="paragraph">\n<p>A paragraph.</p>\n</div>'
      )
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('convert stdin to stdout', () => {
    const result = cli(['-'], { input: '= Hello World\n\nA paragraph.' })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /<h1>Hello World<\/h1>/)
    assert.match(result.stdout, /<p>A paragraph\.<\/p>/)
  })

  test('should write stdin to stdout when -D is specified without -o', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const result = cli(['-e', '-D', tmpDir, '-'], { input: 'content' })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /<p>content<\/p>/)
      assert.deepEqual(readdirSync(tmpDir), [])
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('should accept document from stdin and write to output file', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const outFile = join(tmpDir, 'sample-output.html')
      const input = 'content\n\ndocname: {docname}\n\ndocfile: {docfile}\n\ndocdir: {docdir}\n\noutfile: {outfile}'
      const result = cli(['-e', '-a', 'attribute-missing=drop', '-o', outFile, '-'], { input, cwd: tmpDir })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '')
      const output = readFileSync(outFile, 'utf8')
      assert.match(output, /<p>content<\/p>/)
      assert.match(output, /<p>docname: <\/p>/)
      assert.match(output, /<p>docfile: <\/p>/)
      assert.match(output, /<p>docdir: .+<\/p>/)
      assert.match(output, /<p>outfile: .*sample-output\.html<\/p>/)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('should create the missing directories of the output file when reading from stdin', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const result = cli(['-e', '-o', 'a/b/out.html', '-'], { input: 'content', cwd: tmpDir })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '')
      assert.match(readFileSync(join(tmpDir, 'a', 'b', 'out.html'), 'utf8'), /<p>content<\/p>/)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('should resolve the output file from the destination directory when reading from stdin', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const result = cli(['-e', '-D', 'dest', '-o', 'out.html', '-'], { input: 'content', cwd: tmpDir })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '')
      assert.match(readFileSync(join(tmpDir, 'dest', 'out.html'), 'utf8'), /<p>content<\/p>/)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test("should write stdin to stdout when the output file is '' or -", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      for (const outFile of ['', '-']) {
        const result = cli(['-e', '-o', outFile, '-'], { input: 'content', cwd: tmpDir })
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /<p>content<\/p>/)
      }
      assert.deepEqual(readdirSync(tmpDir), [])
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('--embedded converts without document structure', () => {
    const result = cli(['-e', '-'], { input: '= Hello\n\nA paragraph.' })
    assert.equal(result.status, 0)
    assert.doesNotMatch(result.stdout, /<!DOCTYPE html>/)
    assert.match(result.stdout, /<p>A paragraph\.<\/p>/)
  })

  test('convert file to stdout with -o -', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const inputFile = join(tmpDir, 'input.adoc')
      writeFileSync(inputFile, '= Hello World\n\nA paragraph.')
      const result = cli(['-o', '-', inputFile])
      assert.equal(result.status, 0)
      assert.match(result.stdout, /<h1>Hello World<\/h1>/)
      assert.match(result.stdout, /<p>A paragraph\.<\/p>/)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('large output to a pipe is complete for stdin and -o -', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const inputFile = join(tmpDir, 'input.adoc')
      const input = 'A'.repeat(2 * 1024 * 1024)
      const expected = `<div class="paragraph">\n<p>${input}</p>\n</div>`
      const maxBuffer = 4 * 1024 * 1024
      writeFileSync(inputFile, input)
      for (const result of [
        cli(['-e', '-'], { input, maxBuffer }),
        cli(['-e', '-o', '-', inputFile], { maxBuffer }),
      ]) {
        assert.equal(result.status, 0, result.stderr)
        assert.equal(result.stdout.length, expected.length)
        assert.equal(result.stdout, expected)
      }
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('a warning still sets the failure status after writing to a pipe', () => {
    const result = cli(['-e', '--failure-level', 'WARN', '-'], {
      input: '= Title\n\n=== Skipped level\n\n' + 'A'.repeat(2 * 1024 * 1024),
      maxBuffer: 4 * 1024 * 1024,
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /section title out of sequence/)
    assert.ok(result.stdout.endsWith('</p>\n</div>\n</div>'))
  })

  test('a reader that stops early does not make the command fail', async () => {
    const child = spawn(process.execPath, [CLI, '-e', '-'])
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => (stderr += chunk))
    // Close the read end of the pipe after the first chunk, like `head` does.
    child.stdout.once('data', () => child.stdout.destroy())
    child.stdin.on('error', () => {})
    child.stdin.end('A'.repeat(2 * 1024 * 1024))
    const [status] = await once(child, 'close')
    assert.equal(stderr, '')
    assert.equal(status, 0)
  })

  test('the command exits when a required library keeps the event loop alive', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const library = join(tmpDir, 'keepalive.cjs')
      writeFileSync(library, 'setInterval(() => {}, 1000)\n')
      const result = cli(['-r', library, '-e', '-'], { input: 'Hello', timeout: 30000 })
      assert.equal(result.signal, null, 'the command should not be killed by the timeout')
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '<div class="paragraph">\n<p>Hello</p>\n</div>')
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('--verbose prints processing information to stderr, not to the output on stdout', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const inputFile = join(tmpDir, 'input.adoc')
      writeFileSync(inputFile, '= Hello World\n\nA paragraph.')
      const result = cli(['-v', '-e', '-o', '-', inputFile])
      assert.equal(result.status, 0, result.stderr)
      assert.equal(
        result.stdout,
        '<div class="paragraph">\n<p>A paragraph.</p>\n</div>'
      )
      assert.match(result.stderr, /^converting file .*input\.adoc$/m)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('convert file to output directory', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const inputFile = join(tmpDir, 'input.adoc')
      writeFileSync(inputFile, '= Hello World\n\nA paragraph.')
      const result = cli(['-D', tmpDir, inputFile])
      assert.equal(result.status, 0)
      const output = readFileSync(join(tmpDir, 'input.html'), 'utf8')
      assert.match(output, /<h1>Hello World<\/h1>/)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('should output to explicit file in destination directory if set', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const inputFile = join(tmpDir, 'input.adoc')
      const destDir = join(tmpDir, 'test_output')
      writeFileSync(inputFile, '= Hello World\n\nA paragraph.')
      const result = cli(['-o', 'out.html', '-D', destDir, inputFile])
      assert.equal(result.status, 0)
      assert.deepEqual(readdirSync(destDir), ['out.html'])
      const output = readFileSync(join(destDir, 'out.html'), 'utf8')
      assert.match(output, /<h1>Hello World<\/h1>/)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('writes the alternate man pages next to the main man page', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const outfile1 = join(tmpDir, 'eve.1')
      const outfile2 = join(tmpDir, 'islifeform.1')
      const outfile3 = join(tmpDir, 'signoflife.1')
      const input = `= eve(1)
Andrew Stanton
v1.0.0
:doctype: manpage
:manmanual: EVE
:mansource: EVE

== NAME

../eve, islifeform, ../../../../tmp/signoflife - analyzes an image to determine if it's a picture of a life form

== SYNOPSIS

*eve* ['OPTION']... 'FILE'...

== ANALYSIS

docname: {docname}
`
      const result = cli(['-b', 'manpage', '-o', outfile1, '-'], { input })
      assert.equal(result.status, 0, result.stderr)
      const outfile1Contents = readFileSync(outfile1, 'utf8')
      assert.ok(outfile1Contents.includes('eve, islifeform, signoflife'))
      assert.ok(outfile1Contents.includes('docname: eve'))
      assert.equal(readFileSync(outfile2, 'utf8').trimEnd(), '.so eve.1')
      assert.equal(readFileSync(outfile3, 'utf8').trimEnd(), '.so eve.1')
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('backend set in the document header is used if not set on the command line', () => {
    const result = cli(['-'], { input: '= Hello\n:backend: docbook5\n\nA paragraph.' })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /<article xmlns="http:\/\/docbook\.org\/ns\/docbook"/)
  })

  test('--backend docbook5 produces DocBook output', () => {
    const result = cli(['-b', 'docbook5', '-'], { input: '= Hello\n\nA paragraph.' })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /<article/)
    assert.match(result.stdout, /xmlns="http:\/\/docbook\.org\/ns\/docbook"/)
  })

  test('-a sets a document attribute', () => {
    const result = cli(['-a', 'myattr=myvalue', '-e', '-'], { input: '{myattr}' })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /myvalue/)
  })

  test('reports an error without a backtrace when --trace is not set', () => {
    const result = cli(['-b', 'unknown', '-'], { input: 'A paragraph.' })
    assert.equal(result.status, 1)
    // same output as Asciidoctor
    assert.equal(
      result.stderr,
      "asciidoctor: FAILED: missing converter for backend 'unknown'. Processing aborted.\n  Use --trace to show backtrace\n"
    )
    assert.doesNotMatch(result.stderr, /^\s+at /m)
  })

  test('reports a missing input file without a backtrace when --trace is not set', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const result = cli([join(tmpDir, 'missing.adoc')])
      assert.equal(result.status, 1)
      assert.match(result.stderr, /no such file or directory.*missing\.adoc/)
      assert.match(result.stderr, /^ {2}Use --trace to show backtrace$/m)
      assert.doesNotMatch(result.stderr, /^\s+at /m)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('reports an error with a backtrace when --trace is set', () => {
    const result = cli(['--trace', '-b', 'unknown', '-'], {
      input: 'A paragraph.',
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /missing converter for backend 'unknown'/)
    assert.match(result.stderr, /^\s+at /m)
  })
})

const POSTPROCESSOR_EXTENSION = join(__dirname, 'fixtures', 'postprocessor-extension.js')
const POSTPROCESSOR_EXTENSION_CJS = join(__dirname, 'fixtures', 'postprocessor-extension.cjs')
const NO_REGISTER_EXTENSION = join(__dirname, 'fixtures', 'no-register-extension.js')

describe('--extension option', () => {
  test('--extension loads and registers the extension', () => {
    const result = cli(['--extension', POSTPROCESSOR_EXTENSION, '-'], {
      input: '= Hello\n\nParagraph.',
    })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /<!-- postprocessor-extension -->/)
  })

  test('--require does not call the register export', () => {
    const result = cli(['--require', POSTPROCESSOR_EXTENSION, '-'], {
      input: '= Hello\n\nParagraph.',
    })
    assert.equal(result.status, 0)
    assert.doesNotMatch(result.stdout, /<!-- postprocessor-extension -->/)
  })

  test('--extension applies to all input files', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'asciidoctor-test-'))
    try {
      const fileA = join(tmpDir, 'a.adoc')
      const fileB = join(tmpDir, 'b.adoc')
      writeFileSync(fileA, '= Doc A\n\nFirst.')
      writeFileSync(fileB, '= Doc B\n\nSecond.')
      const result = cli(['--extension', POSTPROCESSOR_EXTENSION, '-D', tmpDir, fileA, fileB])
      assert.equal(result.status, 0)
      assert.match(readFileSync(join(tmpDir, 'a.html'), 'utf8'), /<!-- postprocessor-extension -->/)
      assert.match(readFileSync(join(tmpDir, 'b.html'), 'utf8'), /<!-- postprocessor-extension -->/)
    } finally {
      rmSync(tmpDir, { recursive: true })
    }
  })

  test('--extension works with a CommonJS extension (module.exports.register)', () => {
    const result = cli(['--extension', POSTPROCESSOR_EXTENSION_CJS, '-'], {
      input: '= Hello\n\nParagraph.',
    })
    assert.equal(result.status, 0)
    assert.match(result.stdout, /<!-- cjs-postprocessor-extension -->/)
  })

  test('--extension can be repeated to load multiple extensions', () => {
    const result = cli(
      ['--extension', POSTPROCESSOR_EXTENSION, '--extension', POSTPROCESSOR_EXTENSION, '-'],
      { input: '= Hello\n\nParagraph.' }
    )
    assert.equal(result.status, 0)
    assert.match(result.stdout, /<!-- postprocessor-extension -->/)
  })

  test('--extension logs a warning when the extension does not export a register function', () => {
    const result = cli(['--extension', NO_REGISTER_EXTENSION, '-'], {
      input: '= Hello\n\nParagraph.',
    })
    assert.equal(result.status, 0)
    assert.match(result.stderr, /does not export a register function/)
  })
})

const EXTENDED_CLI = join(__dirname, 'fixtures', 'extended-cli.js')
const FAILING_CLI = join(__dirname, 'fixtures', 'failing-cli.js')

function extendedCli(args, opts = {}) {
  return spawnSync(process.execPath, [EXTENDED_CLI, ...args], { encoding: 'utf8', ...opts })
}

describe('CLI extensibility', () => {
  describe('Options', () => {
    test('addOption registers a custom boolean option', () => {
      const opts = new Options()
      opts.addOption('watch', { type: 'boolean', short: 'w', describe: 'watch for changes' })
      opts.parse(['node', 'asciidoctor', '-w', 'file.adoc'])
      assert.equal(opts.values.watch, true)
      assert.deepEqual(opts.positionals, ['file.adoc'])
    })

    test('addOption registers a custom string option', () => {
      const opts = new Options()
      opts.addOption('theme', { type: 'string', describe: 'PDF theme', metavar: '<theme>' })
      opts.parse(['node', 'asciidoctor', '--theme', 'dark', 'file.adoc'])
      assert.equal(opts.values.theme, 'dark')
    })

    test('addOption returns this for chaining', () => {
      const opts = new Options()
      const ret = opts.addOption('watch', { type: 'boolean' })
      assert.equal(ret, opts)
    })

    test('buildHelpText includes standard options', () => {
      const help = new Options().buildHelpText()
      assert.match(help, /--backend/)
      assert.match(help, /--require/)
    })

    test('buildHelpText includes custom option', () => {
      const opts = new Options()
      opts.addOption('watch', { type: 'boolean', short: 'w', describe: 'watch for changes' })
      const help = opts.buildHelpText()
      assert.match(help, /-w, --watch/)
      assert.match(help, /watch for changes/)
    })

    test('getProgramName() can be overridden to change the usage line', () => {
      class MyOptions extends Options {
        getProgramName() {
          return 'my-tool'
        }
      }
      const help = new MyOptions().buildHelpText()
      assert.match(help, /^my-tool \[options\.\.\.\] files\.\.\./)
    })

    test('getUsageLine() can be overridden to change the argument summary', () => {
      class MyOptions extends Options {
        getUsageLine() {
          return `${this.getProgramName()} [options...] <input>`
        }
      }
      const help = new MyOptions().buildHelpText()
      assert.match(help, /^asciidoctor \[options\.\.\.\] <input>/)
    })

    test('getHelpDescription() can be overridden', () => {
      class MyOptions extends Options {
        getHelpDescription() {
          return 'Convert AsciiDoc to my format.'
        }
      }
      const help = new MyOptions().buildHelpText()
      assert.match(help, /Convert AsciiDoc to my format\./)
    })

    test('getHelpPreamble() can be overridden as a last resort', () => {
      class MyOptions extends Options {
        getHelpPreamble() {
          return 'Usage: my-tool <args>'
        }
      }
      const help = new MyOptions().buildHelpText()
      assert.match(help, /^Usage: my-tool <args>/)
    })
  })

  describe('Invoker', () => {
    test('version() can be overridden', () => {
      class MyInvoker extends Invoker {
        version() { return `My Tool using ${super.version()}` }
      }
      const inv = new MyInvoker(new Options().parse(['node', 'asciidoctor']))
      assert.match(inv.version(), /^My Tool using/)
      assert.match(inv.version(), /Asciidoctor\.js/)
    })

    test('subclass --version uses overridden version()', () => {
      const result = extendedCli(['--version'])
      assert.equal(result.status, 0)
      assert.match(result.stdout, /^Extended CLI using/)
      assert.match(result.stdout, /Asciidoctor\.js/)
    })

    test('subclass --help includes custom options', () => {
      const result = extendedCli(['--help'])
      assert.equal(result.status, 0)
      assert.match(result.stderr, /--custom-flag/)
      assert.match(result.stderr, /a custom flag/)
      assert.match(result.stderr, /--theme/)
      assert.match(result.stderr, /PDF theme name/)
    })

    test('subclass --help uses overridden getProgramName()', () => {
      const result = extendedCli(['--help'])
      assert.equal(result.status, 0)
      assert.match(result.stderr, /^extended-cli \[options\.\.\.\] files\.\.\./)
    })

    test('an unknown option reports the subclass program name and help', () => {
      const result = extendedCli(['-Z', 'doc.adoc'])
      assert.equal(result.status, 1)
      assert.match(result.stderr, /^extended-cli: invalid option: -Z\nextended-cli \[options/)
      assert.match(result.stderr, /--custom-flag/)
      assert.equal(result.stdout, '')
    })

    test('subclass convertFiles() receives custom option values', () => {
      const result = extendedCli(['-F', '--theme', 'dark', 'doc.adoc'])
      assert.equal(result.status, 0)
      assert.match(result.stdout, /extended:doc\.adoc:custom-flag=true:theme=dark/)
    })

    test('subclass convertFiles() works without custom flags', () => {
      const result = extendedCli(['doc.adoc'])
      assert.equal(result.status, 0)
      assert.match(result.stdout.trim(), /extended:doc\.adoc:custom-flag=false:theme=$/)
    })

    for (const args of [['doc.adoc'], ['--trace', 'doc.adoc']]) {
      test(`invoke() rejects when subclass convertFiles() throws (${args.join(' ')})`, () => {
        const result = spawnSync(process.execPath, [FAILING_CLI, ...args], { encoding: 'utf8' })
        // the caller of invoke() handles the error and picks the exit code, with and without --trace
        assert.equal(result.status, 42)
        assert.equal(result.stderr, 'failing-cli: conversion failed\n')
      })
    }
  })
})
