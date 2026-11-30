/**
 * Shared output helper for --json flag.
 *
 * Every command collects a result object. If --json is set, print it as
 * one JSON line and exit. Otherwise, the command prints human output as usual.
 */

/** Print JSON result and exit with appropriate code */
export function jsonOut(data: Record<string, unknown>, exitCode: number = 0): never {
  console.log(JSON.stringify(data));
  process.exit(exitCode);
}

/** Check if --json is in args (before parseArgs is available) */
export function hasJsonFlag(args: string[]): boolean {
  return args.includes("--json");
}

/** Exit with error in human or json mode */
export function fail(json: boolean, message: string, extra?: Record<string, unknown>): never {
  if (json) {
    console.log(JSON.stringify({ ok: false, reason: message, ...extra }));
  } else {
    console.error(`❌ ${message}`);
  }
  process.exit(1);
}

/** Exit with success in json mode, noop in human mode */
export function succeed(json: boolean, data: Record<string, unknown>): void {
  if (json) {
    console.log(JSON.stringify({ ok: true, ...data }));
    process.exit(0);
  }
}
