#!/usr/bin/env node
import { formatReport } from "./format.js";
import { runDemo } from "./scenario.js";

const report = await runDemo();
process.stdout.write(formatReport(report));
process.exitCode = report.ok ? 0 : 1;
