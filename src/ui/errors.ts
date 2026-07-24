import pc from "picocolors";
import { p } from "./prompts.js";
import { CancelledError, StackPackError, toErrorMessage } from "../utils/errors.js";

/**
 * Reports an error inside a session that stays interactive afterwards, such as
 * the main menu. Everything goes through the prompt logger and therefore
 * stdout: writing to stderr while the next prompt is drawing on stdout lets
 * the two interleave, which leaves the menu on screen but out of step with the
 * prompt actually listening for keys.
 */
export function logError(error: unknown): void {
  if (error instanceof CancelledError) {
    p.log.info("Cancelled — no project files were changed.");
    return;
  }
  p.log.error(toErrorMessage(error));
  if (error instanceof StackPackError) {
    for (const hint of error.hints) {
      p.log.message(pc.dim(hint));
    }
  }
}

/**
 * Prints an actionable error. Returns the exit code the process should use.
 */
export function printError(error: unknown, options: { changesApplied?: boolean } = {}): number {
  if (error instanceof CancelledError) {
    console.log("");
    console.log("Operation cancelled.");
    console.log(
      options.changesApplied
        ? "Some changes may have been applied before cancellation. Check .stackpack/backups for backups."
        : "No project files were changed.",
    );
    return 0;
  }
  console.error("");
  console.error(pc.red(`✗ ${toErrorMessage(error)}`));
  if (error instanceof StackPackError) {
    for (const hint of error.hints) {
      console.error(`  ${hint}`);
    }
  }
  return 1;
}
