import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  filterScannedPackages,
  runSave,
  scanProjectForPreset,
  scannedPackageKey,
} from "../src/commands/save.js";
import { buildPresetFromSelection } from "../src/commands/shared.js";
import { detectProject } from "../src/engine/detect-project.js";
import { presetSchema } from "../src/schemas/preset.js";
import { makeTempDir, removeDir, writeViteReactProject } from "./helpers.js";

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length > 0) await removeDir(dirs.pop() as string);
});

describe("project scan to preset", () => {
  it("preserves detected integration versions and safely classifies the full manifest", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await writeViteReactProject(dir);
    const packagePath = path.join(dir, "package.json");
    const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
    packageJson.dependencies = {
      ...packageJson.dependencies,
      zustand: "^4.5.0",
      "@reduxjs/toolkit": "^2.2.0",
      "react-redux": "^9.1.0",
      "react-hook-form": "^7.50.0",
      "@hookform/resolvers": "^3.3.0",
      zod: "^3.22.0",
      sonner: "^2.0.0",
      "@radix-ui/react-dialog": "^1.1.0",
      "@radix-ui/react-slot": "^1.2.0",
      "local-tool": "file:../local-tool",
      UPPERCASE: "1.0.0",
    };
    await fs.writeFile(packagePath, JSON.stringify(packageJson, null, 2));

    const context = await detectProject(dir);
    const scan = scanProjectForPreset(context);

    expect(scan.selection.stateManagement?.id).toBe("zustand");
    expect(scan.categoryCollisions).toContain("Redux Toolkit");
    expect(scan.selection.versionOverrides).toMatchObject({
      zustand: "^4.5.0",
      "react-hook-form": "^7.50.0",
      "@hookform/resolvers": "^3.3.0",
      zod: "^3.22.0",
    });
    expect(scan.selection.customPackages).toEqual(
      expect.arrayContaining([
        { name: "sonner", version: "^2.0.0", dependencyType: "dependency" },
        { name: "@reduxjs/toolkit", version: "^2.2.0", dependencyType: "dependency" },
        { name: "react-redux", version: "^9.1.0", dependencyType: "dependency" },
      ]),
    );
    expect(scan.skippedPackages.map((pkg) => pkg.name)).toEqual(
      expect.arrayContaining(["local-tool", "UPPERCASE"]),
    );

    const withoutForms = scanProjectForPreset(context, {
      selectedIntegrationIds: ["zustand"],
    });
    expect(withoutForms.selection.formsAndValidation).toBeUndefined();
    expect(withoutForms.selection.customPackages).toEqual(
      expect.arrayContaining([
        { name: "react-hook-form", version: "^7.50.0", dependencyType: "dependency" },
        { name: "@hookform/resolvers", version: "^3.3.0", dependencyType: "dependency" },
        { name: "zod", version: "^3.22.0", dependencyType: "dependency" },
      ]),
    );

    const sonner = scan.selection.customPackages.find((pkg) => pkg.name === "sonner");
    expect(sonner).toBeDefined();
    const chosenPackages = filterScannedPackages(scan.selection.customPackages, [
      scannedPackageKey(sonner!),
    ]);
    expect(chosenPackages).toEqual([
      { name: "sonner", version: "^2.0.0", dependencyType: "dependency" },
    ]);
    expect(chosenPackages.some((pkg) => pkg.name.startsWith("@radix-ui/"))).toBe(false);

    const preset = buildPresetFromSelection({
      name: "scanned-stack",
      scope: "local",
      context,
      selection: { ...scan.selection, customPackages: chosenPackages },
    });
    expect(() => presetSchema.parse(preset)).not.toThrow();
    expect(preset?.customPackages.dependencies).toEqual({ sonner: "^2.0.0" });
  });

  it("supports explicit all-packages and integrations-only save modes", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await writeViteReactProject(dir);
    const packagePath = path.join(dir, "package.json");
    const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
    packageJson.dependencies = {
      ...packageJson.dependencies,
      zustand: "^5.0.0",
      sonner: "^2.0.0",
      "@radix-ui/react-dialog": "^1.1.0",
    };
    await fs.writeFile(packagePath, JSON.stringify(packageJson, null, 2));
    await fs.writeFile(path.join(dir, "components.json"), "{}\n");

    await runSave("integrations-only", {
      cwd: dir,
      local: true,
      packageSelection: "none",
      integrationSelection: "all",
    });
    const integrationsOnly = JSON.parse(
      await fs.readFile(path.join(dir, ".stackpack", "integrations-only.json"), "utf8"),
    );
    expect(integrationsOnly.integrations.map((entry: { id: string }) => entry.id)).toContain(
      "zustand",
    );
    expect(integrationsOnly.customPackages).toEqual({ dependencies: {}, devDependencies: {} });

    await runSave("all-packages", {
      cwd: dir,
      local: true,
      packageSelection: "all",
      integrationSelection: "all",
    });
    const allPackages = JSON.parse(
      await fs.readFile(path.join(dir, ".stackpack", "all-packages.json"), "utf8"),
    );
    expect(allPackages.customPackages.dependencies).toMatchObject({ sonner: "^2.0.0" });
    // shadcn is selected here, so its CLI-managed primitive is never saved --
    // not even under --all-packages.
    expect(allPackages.customPackages.dependencies).not.toHaveProperty("@radix-ui/react-dialog");

    await runSave("without-ui", {
      cwd: dir,
      local: true,
      packageSelection: "none",
      integrationSelection: ["zustand"],
    });
    const withoutUi = JSON.parse(
      await fs.readFile(path.join(dir, ".stackpack", "without-ui.json"), "utf8"),
    );
    expect(withoutUi.integrations.map((entry: { id: string }) => entry.id)).toEqual(["zustand"]);
  });
});

/** A project carrying the packages the shadcn CLI installs for itself. */
async function writeShadcnProject(
  dir: string,
  options: { componentsJson?: string } = {},
): Promise<void> {
  await writeViteReactProject(dir);
  const packagePath = path.join(dir, "package.json");
  const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
  packageJson.dependencies = {
    ...packageJson.dependencies,
    "@radix-ui/react-dialog": "^1.1.0",
    "@radix-ui/react-slot": "^1.2.0",
    "class-variance-authority": "^0.7.1",
    clsx: "^2.1.1",
    "tailwind-merge": "^3.3.1",
    "lucide-react": "^0.548.0",
    sonner: "^2.0.0",
  };
  await fs.writeFile(packagePath, JSON.stringify(packageJson, null, 2));
  if (options.componentsJson !== undefined) {
    await fs.writeFile(path.join(dir, "components.json"), options.componentsJson);
  }
}

const MANAGED_BY_SHADCN = [
  "@radix-ui/react-dialog",
  "@radix-ui/react-slot",
  "class-variance-authority",
  "clsx",
  "lucide-react",
  "tailwind-merge",
];

describe("shadcn CLI-managed packages", () => {
  it("keeps them out of the preset and reports what was dropped", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await writeShadcnProject(dir, { componentsJson: "{}\n" });

    const scan = scanProjectForPreset(await detectProject(dir));

    // Only the package that shadcn does not own survives.
    expect(scan.selection.customPackages.map((pkg) => pkg.name)).toEqual(["sonner"]);
    expect(scan.managedPackages.map((pkg) => pkg.name).sort()).toEqual(MANAGED_BY_SHADCN);
    expect(scan.managedPackages.every((pkg) => pkg.owner === "shadcn/ui")).toBe(true);
    expect(scan.notes.join(" ")).toContain("npx shadcn@latest add");
  });

  it("returns them to the package picker when shadcn is deselected", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await writeShadcnProject(dir, { componentsJson: "{}\n" });

    const scan = scanProjectForPreset(await detectProject(dir), { selectedIntegrationIds: [] });

    const names = scan.selection.customPackages.map((pkg) => pkg.name).sort();
    expect(names).toEqual([...MANAGED_BY_SHADCN, "sonner"].sort());
    expect(scan.managedPackages).toEqual([]);
    expect(scan.notes).toEqual([]);
  });

  it("keeps Radix packages when the project does not use shadcn", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await writeShadcnProject(dir);

    const scan = scanProjectForPreset(await detectProject(dir));

    expect(scan.selection.customPackages.map((pkg) => pkg.name)).toContain(
      "@radix-ui/react-dialog",
    );
    expect(scan.managedPackages).toEqual([]);
  });

  it("also drops Base UI, which the CLI installs when that library is chosen", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await writeShadcnProject(dir, { componentsJson: JSON.stringify({ style: "base-vega" }) });
    const packagePath = path.join(dir, "package.json");
    const packageJson = JSON.parse(await fs.readFile(packagePath, "utf8"));
    packageJson.dependencies["@base-ui/react"] = "^1.6.0";
    await fs.writeFile(packagePath, JSON.stringify(packageJson, null, 2));

    const scan = scanProjectForPreset(await detectProject(dir));

    expect(scan.selection.customPackages.map((pkg) => pkg.name)).toEqual(["sonner"]);
    expect(scan.managedPackages.map((pkg) => pkg.name)).toContain("@base-ui/react");
  });

  it("names third-party UI registries whose components a preset cannot carry", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await writeShadcnProject(dir, {
      componentsJson: JSON.stringify({
        registries: { "@magicui": "https://magicui.design/r/{name}.json" },
      }),
    });

    const scan = scanProjectForPreset(await detectProject(dir));

    expect(scan.notes.join(" ")).toContain("@magicui");
  });
});
