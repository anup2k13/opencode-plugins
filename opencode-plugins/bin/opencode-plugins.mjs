#!/usr/bin/env node
import { main } from "../src/cli.mjs"

main().catch((err) => {
  process.stdout.write("\x1b[?25h")
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
