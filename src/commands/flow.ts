import type { ProjectContext } from "../schemas/project-context.js";
import type { Preset } from "../schemas/preset.js";
import type { SetupSelection } from "../dashboard/state.js";
import { runDashboard } from "../dashboard/main-dashboard.js";
import { reviewAndInstall, offerToSavePreset } from "./shared.js";
import type { CommandRunner } from "../package-manager/execute.js";

/**
 * Dashboard <-> review loop shared by new, add, and apply. The user can jump
 * back and forth until they install, finish a dry run, or cancel.
 */
export async function dashboardInstallLoop(params: {
  context: ProjectContext;
  selection: SetupSelection;
  dryRun: boolean;
  startAtReview?: boolean;
  runner?: CommandRunner;
  /** The preset this setup was loaded from, if any (save-and-load flow). */
  sourcePreset?: Preset;
}): Promise<"installed" | "dry-run" | "cancelled" | "none-selected"> {
  let atReview = params.startAtReview === true;
  for (;;) {
    if (!atReview) {
      await runDashboard(params.context, params.selection);
    }
    const result = await reviewAndInstall({
      context: params.context,
      selection: params.selection,
      dryRun: params.dryRun,
      runner: params.runner,
      allowReturnToDashboard: true,
    });
    if (result === "back") {
      atReview = false;
      continue;
    }
    if (result === "installed") {
      await offerToSavePreset(params.context, params.selection, {
        sourcePreset: params.sourcePreset,
      });
      return "installed";
    }
    // Nothing was selected, so there is no setup worth saving as a preset.
    if (result === "none-selected") return "none-selected";
    return result === "dry-run" ? "dry-run" : "cancelled";
  }
}
