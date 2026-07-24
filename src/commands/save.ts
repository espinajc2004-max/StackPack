import { guard, p } from "../ui/prompts.js";
import { detectProject } from "../engine/detect-project.js";
import { filterIntegrations } from "../engine/filter-integrations.js";
import { allRecipes } from "../integrations/registry.js";
import { createEmptySelection, selectedRecipes, type CustomPackage } from "../dashboard/state.js";
import { runDashboard } from "../dashboard/main-dashboard.js";
import { addToSelection } from "./selection-utils.js";
import { buildPresetFromSelection } from "./shared.js";
import { presetExists, savePreset } from "../storage/preset-store.js";
import { validatePresetName } from "../utils/names.js";
import { parsePackageSpecifier } from "../utils/package-specifier.js";
import { StackPackError } from "../utils/errors.js";
import type { ProjectContext } from "../schemas/project-context.js";
import type { SetupSelection } from "../dashboard/state.js";
import type { IntegrationAvailability } from "../engine/filter-integrations.js";

/**
 * Packages the official creators scaffold themselves. They are not saved in
 * presets because every new base project already ships them.
 */
const SCAFFOLD_PACKAGES = new Set([
  "next",
  "react",
  "react-dom",
  "vite",
  "typescript",
  "@types/react",
  "@types/react-dom",
  "@types/node",
  "eslint",
  "eslint-config-next",
  "eslint-plugin-react-hooks",
  "eslint-plugin-react-refresh",
  "@eslint/js",
  "@eslint/eslintrc",
  "globals",
  "typescript-eslint",
  "@biomejs/biome",
  "oxlint",
  "tailwindcss",
  "@tailwindcss/postcss",
  "postcss",
  "autoprefixer",
  "@vitejs/plugin-react",
  "@vitejs/plugin-react-swc",
  "@rolldown/plugin-babel",
  "babel-plugin-react-compiler",
  "@babel/core",
  "@types/babel__core",
]);

export type SkippedScannedPackage = {
  name: string;
  version: string;
  reason: string;
};

/** A package left out because a selected integration's CLI reinstalls it. */
export type ManagedScannedPackage = {
  name: string;
  version: string;
  /** Display name of the integration that owns it. */
  owner: string;
};

export type ProjectPresetScan = {
  selection: SetupSelection;
  availabilities: IntegrationAvailability[];
  skippedPackages: SkippedScannedPackage[];
  categoryCollisions: string[];
  managedPackages: ManagedScannedPackage[];
  /** Warnings from recipes about state a preset cannot carry. */
  notes: string[];
};

export type PackageSelectionMode = "all" | "choose" | "none";

export function scannedPackageKey(pkg: CustomPackage): string {
  return `${pkg.dependencyType}:${pkg.name}`;
}

export function filterScannedPackages(
  packages: CustomPackage[],
  selectedKeys: Iterable<string>,
): CustomPackage[] {
  const selected = new Set(selectedKeys);
  return packages.filter((pkg) => selected.has(scannedPackageKey(pkg)));
}

/**
 * Every dependency that is neither owned by a detected integration nor part
 * of the base scaffold is captured as a custom package, so the preset
 * reproduces the full portable tech stack. Unsupported npm specifiers are
 * reported instead of making the final preset fail schema validation.
 */
function collectExtraDependencies(
  context: ProjectContext,
  selection: SetupSelection,
): {
  packages: CustomPackage[];
  skipped: SkippedScannedPackage[];
  managed: ManagedScannedPackage[];
  notes: string[];
} {
  const recipeOwned = new Set<string>();
  const managedBy = new Map<string, string>();
  const notes: string[] = [];
  for (const { recipe, options } of selectedRecipes(selection)) {
    for (const pkg of recipe.createPlan(context, options).packages) {
      recipeOwned.add(pkg.name);
    }
    // Only selected recipes are consulted, so deselecting an integration
    // returns its managed packages to the ordinary package picker.
    const scanned = recipe.scanProject?.(context);
    for (const name of scanned?.managedPackages ?? []) managedBy.set(name, recipe.name);
    for (const note of scanned?.notes ?? []) notes.push(note);
  }
  const extras: CustomPackage[] = [];
  const skipped: SkippedScannedPackage[] = [];
  const managed: ManagedScannedPackage[] = [];
  const sections: Array<[Record<string, string>, CustomPackage["dependencyType"]]> = [
    [context.packageJson.dependencies ?? {}, "dependency"],
    [context.packageJson.devDependencies ?? {}, "devDependency"],
  ];
  for (const [packages, dependencyType] of sections) {
    for (const [name, version] of Object.entries(packages)) {
      if (recipeOwned.has(name) || SCAFFOLD_PACKAGES.has(name)) continue;
      const owner = managedBy.get(name);
      if (owner !== undefined) {
        managed.push({ name, version, owner });
        continue;
      }
      const parsed = parsePackageSpecifier(`${name}@${version}`);
      if (!parsed.ok) {
        skipped.push({ name, version, reason: parsed.reason });
        continue;
      }
      extras.push({ name, version, dependencyType });
    }
  }
  return { packages: extras, skipped, managed, notes };
}

/** Builds the exact selection that both `scan` and `save` use. */
export function scanProjectForPreset(
  context: ProjectContext,
  options: { selectedIntegrationIds?: Iterable<string> } = {},
): ProjectPresetScan {
  const selection = createEmptySelection();
  const availabilities = filterIntegrations(context, allRecipes);
  const selectedIntegrationIds =
    options.selectedIntegrationIds === undefined
      ? undefined
      : new Set(options.selectedIntegrationIds);
  const occupiedCategories = new Set<string>();
  const categoryCollisions: string[] = [];

  for (const availability of availabilities) {
    if (
      availability.compatibility !== "already-installed" &&
      availability.compatibility !== "partially-configured"
    ) {
      continue;
    }
    if (
      selectedIntegrationIds !== undefined &&
      !selectedIntegrationIds.has(availability.recipe.id)
    ) {
      continue;
    }
    const category = availability.recipe.category;
    if (category !== "testing" && occupiedCategories.has(category)) {
      categoryCollisions.push(availability.recipe.name);
      continue;
    }
    if (addToSelection(selection, availability.recipe.id, {}) && category !== "testing") {
      occupiedCategories.add(category);
    }
  }

  const { packages, skipped, managed, notes } = collectExtraDependencies(context, selection);
  selection.customPackages = packages;

  // Recognized integrations normally declare "latest" in their recipes.
  // A scanned preset must reproduce the versions in the source manifest.
  for (const { recipe, options } of selectedRecipes(selection)) {
    for (const pkg of recipe.createPlan(context, options).packages) {
      const installedVersion = context.installedPackages[pkg.name];
      if (installedVersion === undefined) continue;
      const parsed = parsePackageSpecifier(`${pkg.name}@${installedVersion}`);
      if (parsed.ok) selection.versionOverrides[pkg.name] = installedVersion;
      else skipped.push({ name: pkg.name, version: installedVersion, reason: parsed.reason });
    }
  }

  return {
    selection,
    availabilities,
    skippedPackages: skipped,
    categoryCollisions,
    managedPackages: managed,
    notes,
  };
}

function detectedIntegrationIds(scan: ProjectPresetScan): string[] {
  return scan.availabilities
    .filter(
      (availability) =>
        availability.compatibility === "already-installed" ||
        availability.compatibility === "partially-configured",
    )
    .map((availability) => availability.recipe.id);
}

async function chooseDetectedIntegrationIds(scan: ProjectPresetScan): Promise<string[]> {
  const detected = scan.availabilities.filter(
    (availability) =>
      availability.compatibility === "already-installed" ||
      availability.compatibility === "partially-configured",
  );
  if (detected.length === 0) return [];

  return guard(
    await p.multiselect({
      message: "Select detected integrations to include (space to toggle, enter to confirm)",
      options: detected.map((availability) => ({
        value: availability.recipe.id,
        label: availability.recipe.name,
        hint:
          availability.compatibility === "partially-configured"
            ? "partially configured"
            : "detected",
      })),
      initialValues: detected.map((availability) => availability.recipe.id),
      required: false,
    }),
  );
}

async function chooseScannedPackages(
  packages: CustomPackage[],
  requestedMode?: PackageSelectionMode,
): Promise<CustomPackage[]> {
  if (packages.length === 0) return [];

  const mode =
    requestedMode ??
    (guard(
      await p.select({
        message: `How should ${packages.length} other detected package(s) be saved?`,
        options: [
          {
            value: "choose",
            label: "Choose packages",
            hint: "include only what this preset really needs",
          },
          {
            value: "all",
            label: "Save all packages",
            hint: "preserve the previous full-scan behavior",
          },
          {
            value: "none",
            label: "Detected integrations only",
            hint: "do not save any other dependencies",
          },
        ],
      }),
    ) as PackageSelectionMode);

  if (mode === "all") return packages;
  if (mode === "none") return [];

  const dependencyOptions = packages
    .filter((pkg) => pkg.dependencyType === "dependency")
    .map((pkg) => ({
      value: scannedPackageKey(pkg),
      label: `${pkg.name}@${pkg.version}`,
      hint: "dependency",
    }));
  const devDependencyOptions = packages
    .filter((pkg) => pkg.dependencyType === "devDependency")
    .map((pkg) => ({
      value: scannedPackageKey(pkg),
      label: `${pkg.name}@${pkg.version}`,
      hint: "devDependency",
    }));
  const groups: Record<string, typeof dependencyOptions> = {};
  if (dependencyOptions.length > 0) groups.Dependencies = dependencyOptions;
  if (devDependencyOptions.length > 0) groups["Development dependencies"] = devDependencyOptions;

  const selectedKeys = guard(
    await p.groupMultiselect({
      message: "Select packages to include (space to toggle, enter to confirm)",
      options: groups,
      initialValues: [],
      required: false,
      selectableGroups: true,
    }),
  );
  return filterScannedPackages(packages, selectedKeys);
}

/**
 * A count per owning integration, with no package names. These packages never
 * reach the preset, so listing them would only pad the scan with dependencies
 * the user cannot act on — but the count still has to appear, or the totals
 * would not add up against the project's own manifest.
 */
export function describeManagedPackages(packages: ManagedScannedPackage[]): string {
  const countByOwner = new Map<string, number>();
  for (const pkg of packages) {
    countByOwner.set(pkg.owner, (countByOwner.get(pkg.owner) ?? 0) + 1);
  }
  const lines = [...countByOwner].map(([owner, count]) => `  ${count} reinstalled by ${owner}`);
  return ["Handled by an official CLI, not saved", ...lines].join("\n");
}

/**
 * A scanned preset can only ever describe what the project already has. This
 * lets the user extend it in the same pass, instead of saving first and then
 * running `stackpack presets edit`.
 */
async function offerToAddIntegrations(
  context: ProjectContext,
  selection: SetupSelection,
): Promise<void> {
  const wantsMore = guard(
    await p.confirm({
      message: "Add more integrations to this preset before saving?",
      initialValue: false,
    }),
  );
  if (!wantsMore) return;
  await runDashboard(context, selection, { reviewLabel: "Finish preset" });
}

/**
 * Fails unless the directory holds a project a preset can describe. Callers
 * run this before collecting any input, so an unsupported folder never costs
 * the user a preset name and a storage location first.
 */
async function requireSavableProject(cwd: string): Promise<ProjectContext> {
  const context = await detectProject(cwd);
  if (context.framework === "unknown" || context.language === "unknown") {
    throw new StackPackError("This project cannot be saved as a preset.", {
      hints: [
        "StackPack could not detect a supported framework and language here.",
        `Looked in: ${cwd}`,
        "Open a React (Vite) or Next.js project first, or create one with: stackpack new",
      ],
    });
  }
  return context;
}

/**
 * Saves the current project's detected setup as a preset: recognized
 * integrations plus the user's chosen portable dependencies as custom packages.
 */
export async function runSave(
  name: string,
  options: {
    local?: boolean;
    global?: boolean;
    cwd?: string;
    packageSelection?: PackageSelectionMode;
    integrationSelection?: "all" | string[];
    excludedIntegrationIds?: string[];
  },
): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  p.intro("StackPack — save preset");

  const validation = validatePresetName(name);
  if (!validation.ok) throw new StackPackError(`Invalid preset name: ${validation.reason}`);

  const context = await requireSavableProject(cwd);

  const initialScan = scanProjectForPreset(context);
  const detectedIds = detectedIntegrationIds(initialScan);
  let selectedIntegrationIds: string[];
  if (options.excludedIntegrationIds !== undefined) {
    const unknown = options.excludedIntegrationIds.filter((id) => !detectedIds.includes(id));
    if (unknown.length > 0) {
      throw new StackPackError(`Cannot exclude integration(s) that were not detected.`, {
        hints: [
          `Unknown or unavailable: ${unknown.join(", ")}`,
          `Detected integration ids: ${detectedIds.join(", ") || "(none)"}`,
        ],
      });
    }
    selectedIntegrationIds = detectedIds.filter(
      (id) => !options.excludedIntegrationIds?.includes(id),
    );
  } else if (Array.isArray(options.integrationSelection)) {
    const unknown = options.integrationSelection.filter((id) => !detectedIds.includes(id));
    if (unknown.length > 0) {
      throw new StackPackError(`Cannot select integration(s) that were not detected.`, {
        hints: [
          `Unknown or unavailable: ${unknown.join(", ")}`,
          `Detected integration ids: ${detectedIds.join(", ") || "(none)"}`,
        ],
      });
    }
    selectedIntegrationIds = options.integrationSelection;
  } else if (options.integrationSelection === "all") {
    selectedIntegrationIds = detectedIds;
  } else {
    selectedIntegrationIds = await chooseDetectedIntegrationIds(initialScan);
  }

  const scan = scanProjectForPreset(context, { selectedIntegrationIds });
  const selection = scan.selection;
  for (const skipped of scan.skippedPackages) {
    p.log.warn(
      `Skipping ${skipped.name}@${skipped.version}: it cannot be stored in a portable preset (${skipped.reason}).`,
    );
  }
  if (scan.categoryCollisions.length > 0) {
    p.log.warn(
      `These additional detected integrations share a single-choice dashboard category, so their dependencies are listed under other packages: ${scan.categoryCollisions.join(", ")}.`,
    );
  }
  for (const note of scan.notes) p.log.warn(note);

  p.note(
    [
      `Detected integrations\n  ${
        selectedRecipes(selection)
          .map(({ recipe }) => recipe.name)
          .join(", ") || "(none)"
      }`,
      `Other portable packages\n  ${selection.customPackages.length}`,
      ...(scan.managedPackages.length > 0 ? [describeManagedPackages(scan.managedPackages)] : []),
      "Only the selected integrations are included. You control the other packages next.",
    ].join("\n\n"),
    "Scanned preset contents",
  );

  selection.customPackages = await chooseScannedPackages(
    selection.customPackages,
    options.packageSelection,
  );

  // A scanned preset only describes what the project already has. Offering the
  // dashboard here means enriching it does not require a second command.
  if (options.packageSelection === undefined && options.integrationSelection === undefined) {
    await offerToAddIntegrations(context, selection);
  }

  const scope: "global" | "local" = options.local ? "local" : "global";
  const preset = buildPresetFromSelection({ name, scope, context, selection });
  if (!preset) {
    throw new StackPackError("This project cannot be represented as a preset.");
  }

  const storeOptions = { projectRoot: cwd };
  if (await presetExists(name, scope, storeOptions)) {
    const choice = guard(
      await p.select({
        message: `Preset "${name}" already exists`,
        options: [
          { value: "cancel", label: "Cancel" },
          { value: "replace", label: "Replace it" },
        ],
      }),
    );
    if (choice === "cancel") {
      p.outro("Nothing was saved.");
      return;
    }
  }

  const location = await savePreset(preset, scope, storeOptions);
  const extraCount =
    Object.keys(preset.customPackages.dependencies).length +
    Object.keys(preset.customPackages.devDependencies).length;
  p.log.success(
    `Preset saved with ${preset.integrations.length} detected integration(s) and ${extraCount} other package(s).\n  Location: ${location.filePath}`,
  );
  p.outro("Done.");
}

/** Menu version of save: asks for the preset name and storage location. */
export async function runSaveInteractive(options: { cwd?: string } = {}): Promise<void> {
  // Checked before the first question: being asked for a name and a location
  // only to be told the folder is unusable wastes the answers entirely.
  await requireSavableProject(options.cwd ?? process.cwd());

  const name = guard(
    await p.text({
      message: "Preset name",
      placeholder: "my-react-stack",
      validate(value) {
        const result = validatePresetName(value ?? "");
        return result.ok ? undefined : result.reason;
      },
    }),
  ).trim();
  const scope = guard(
    await p.select({
      message: "Where should the preset be saved?",
      options: [
        { value: "global", label: "Globally", hint: "usable in every project on this device" },
        { value: "local", label: "In this project only", hint: ".stackpack/ folder" },
      ],
    }),
  );
  await runSave(name, { local: scope === "local", cwd: options.cwd });
}
