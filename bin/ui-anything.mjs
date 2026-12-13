#!/usr/bin/env node
/**
 * Thin executable wrapper. All logic lives in `src/cli.mjs` so the package can
 * be imported (and tested) without spawning a process.
 */

import process from "node:process";
import { main } from "../src/cli.mjs";

const code = await main(process.argv.slice(2));
process.exit(code);
