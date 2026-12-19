#!/usr/bin/env node
import { Options, Invoker } from '../../lib/cli.js'

class FailingInvoker extends Invoker {
  async convertFiles() {
    throw new Error('conversion failed')
  }
}

// a CLI built on Invoker handles the error and picks its own exit code
try {
  await new FailingInvoker(new Options().parse(process.argv)).invoke()
} catch (e) {
  console.error(`failing-cli: ${e.message}`)
  process.exitCode = 42
}
