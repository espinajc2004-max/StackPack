import fs from "node:fs";
import path from "node:path";
import type {
  InitializerSpec,
  IntegrationRecipe,
  PackageRequirement,
  PlannedFile,
  PlannedJsonEdit,
} from "../types.js";
import type { ProjectContext } from "../../schemas/project-context.js";
import type { CommandDefinition, PackageManager } from "../../package-manager/types.js";

/**
 * shadcn/ui is driven by its official CLI, not a package dependency. Adding
 * the Button component on a fresh project makes the CLI run its own init
 * questions first, then generates src/components/ui/button — so the user
 * gets a real component to test immediately.
 *
 * The CLI validates two prerequisites and aborts without them: Tailwind CSS
 * and a "@/*" import alias. Next.js projects created with Tailwind already
 * satisfy both. Vite projects satisfy neither, so this recipe prepares them
 * first, following the official shadcn Vite guide
 * (https://ui.shadcn.com/docs/installation/vite): install tailwindcss +
 * @tailwindcss/vite, import Tailwind in index.css, add the plugin and alias
 * to vite.config, and register the alias in tsconfig/jsconfig.
 */
const initializer: InitializerSpec = {
  description:
    "The official shadcn CLI runs interactively: it initializes components.json (asking its own questions) and adds the Button component so you can test it right away.",
  interactive: true,
  buildCommand(packageManager: PackageManager, cwd: string): CommandDefinition {
    switch (packageManager) {
      case "npm":
        return { command: "npx", args: ["shadcn@latest", "add", "button"], cwd, interactive: true };
      case "pnpm":
        return {
          command: "pnpm",
          args: ["dlx", "shadcn@latest", "add", "button"],
          cwd,
          interactive: true,
        };
      case "yarn":
        return {
          command: "yarn",
          args: ["dlx", "shadcn@latest", "add", "button"],
          cwd,
          interactive: true,
        };
      case "bun":
        return {
          command: "bunx",
          args: ["--bun", "shadcn@latest", "add", "button"],
          cwd,
          interactive: true,
        };
    }
  },
};

const aliasPaths = { "@/*": ["./src/*"] };

/**
 * Packages the shadcn CLI installs by itself: `init` adds the styling helpers
 * and the configured icon library, and every `add <component>` pulls whichever
 * primitives that component needs.
 *
 * Which primitive library those are is decided inside the CLI's own init
 * questions, at install time, and a preset has no say in it: shadcn v4 asks
 * "Select a component library" and recommends Base UI, so a project scanned
 * while it used Radix can legitimately be rebuilt on Base UI. Storing the old
 * primitives would therefore pin packages the new project may never import.
 * Everything else in the project stays an ordinary dependency.
 */
const SHADCN_MANAGED_PACKAGES = new Set([
  "class-variance-authority",
  "clsx",
  "tailwind-merge",
  "tw-animate-css",
  "tailwindcss-animate",
  "lucide-react",
]);

/** Primitive libraries the CLI can choose between and installs on its own. */
const MANAGED_PACKAGE_PREFIXES = [
  "@radix-ui/",
  // Base UI ships as one package with subpaths; both names have been used.
  "@base-ui/",
  "@base-ui-components/",
];

type ComponentsConfig = { registries?: Record<string, unknown> };

function readComponentsConfig(root: string): ComponentsConfig | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "components.json"), "utf8")) as
      ComponentsConfig | undefined;
  } catch {
    // Unreadable or malformed config: treat the project as plain shadcn.
    return undefined;
  }
}

/**
 * Third-party shadcn-compatible registries (Magic UI, Aceternity, ...) declare
 * themselves in components.json. Their components are copied files just like
 * shadcn's own, so a preset cannot carry them either — but unlike shadcn, the
 * packages they pull are not predictable, so those stay in the preset.
 */
export function detectThirdPartyRegistries(context: ProjectContext): string[] {
  const registries = readComponentsConfig(context.rootDirectory)?.registries;
  return registries ? Object.keys(registries).sort() : [];
}

/** True for packages the shadcn CLI owns end to end. */
export function isShadcnManagedPackage(name: string): boolean {
  return (
    MANAGED_PACKAGE_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    SHADCN_MANAGED_PACKAGES.has(name)
  );
}

/**
 * Rebuilds vite.config with the Tailwind plugin and @/* alias while keeping
 * the plugin variant the official template used (plain React, React
 * Compiler via @rolldown/plugin-babel, or SWC).
 */
function viteConfigContents(existingConfig: string): string {
  const usesSwc = existingConfig.includes("@vitejs/plugin-react-swc");
  const usesReactCompiler =
    existingConfig.includes("reactCompilerPreset") ||
    existingConfig.includes("@rolldown/plugin-babel");

  let reactImports = `import react from "@vitejs/plugin-react";`;
  let plugins = "react(), tailwindcss()";
  if (usesSwc) {
    reactImports = `import react from "@vitejs/plugin-react-swc";`;
  } else if (usesReactCompiler) {
    reactImports = `import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";`;
    plugins = "react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()";
  }

  return `import path from "path";
import tailwindcss from "@tailwindcss/vite";
${reactImports}
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [${plugins}],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
`;
}

function vitePreparation(context: ProjectContext): {
  packages: PackageRequirement[];
  filesToCreate: PlannedFile[];
  jsonEdits: PlannedJsonEdit[];
} {
  const isTypescript = context.language === "typescript";
  const packages: PackageRequirement[] = [
    {
      name: "tailwindcss",
      version: "latest",
      dependencyType: "dependency",
      reason: "Required by shadcn/ui.",
    },
    {
      name: "@tailwindcss/vite",
      version: "latest",
      dependencyType: "dependency",
      reason: "Official Tailwind CSS plugin for Vite.",
    },
  ];
  if (isTypescript && !("@types/node" in context.installedPackages)) {
    packages.push({
      name: "@types/node",
      version: "latest",
      dependencyType: "devDependency",
      reason: "Types for path.resolve in vite.config (per the shadcn guide).",
    });
  }
  const configFileName = isTypescript ? "vite.config.ts" : "vite.config.js";
  let existingConfig = "";
  try {
    existingConfig = fs.readFileSync(path.join(context.rootDirectory, configFileName), "utf8");
  } catch {
    // No existing config; the plain React template content is generated.
  }
  const filesToCreate: PlannedFile[] = [
    {
      path: "src/index.css",
      contents: `@import "tailwindcss";\n`,
      description: "Tailwind CSS entry (replaces the Vite template styles, per the shadcn guide).",
      requiredReason: "shadcn/ui fails without the Tailwind CSS import in this file",
    },
    {
      path: configFileName,
      contents: viteConfigContents(existingConfig),
      description: "Vite config with the Tailwind plugin and the @/* alias, per the shadcn guide.",
      requiredReason: "shadcn/ui needs the Tailwind plugin and @/* alias configured here",
    },
  ];
  // No baseUrl: TypeScript 6 deprecates it (TS5101) and paths alone resolve
  // relative to the tsconfig, which both tsc and the shadcn CLI accept.
  const jsonEdits: PlannedJsonEdit[] = [];
  if (isTypescript) {
    jsonEdits.push({
      path: "tsconfig.json",
      description: "Registers the @/* import alias for the shadcn CLI.",
      edits: [{ jsonPath: ["compilerOptions", "paths"], value: aliasPaths }],
    });
    if (fs.existsSync(path.join(context.rootDirectory, "tsconfig.app.json"))) {
      jsonEdits.push({
        path: "tsconfig.app.json",
        description: "Registers the @/* import alias for the app build.",
        edits: [{ jsonPath: ["compilerOptions", "paths"], value: aliasPaths }],
      });
    }
  } else {
    filesToCreate.push({
      path: "jsconfig.json",
      contents: `${JSON.stringify({ compilerOptions: { paths: aliasPaths } }, null, 2)}\n`,
      description: "Registers the @/* import alias for the shadcn CLI.",
    });
  }
  return { packages, filesToCreate, jsonEdits };
}

export const shadcnRecipe: IntegrationRecipe = {
  id: "shadcn",
  recipeVersion: 1,
  name: "shadcn/ui",
  category: "ui",
  status: "stable",
  installationSummary: "Official shadcn CLI (Vite projects get Tailwind + alias set up first)",
  officialSource: {
    documentationUrl: "https://ui.shadcn.com/docs/installation",
    lastVerifiedAt: "2026-07-19",
  },
  requires: [],
  runsAfter: [],
  conflictsWith: [],
  supportedProjects: [{ frameworks: ["react", "next"] }],
  installation: { type: "official-initializer", initializer },
  detectInstalled(context) {
    if (context.detectedFiles.includes("components.json")) {
      return { status: "installed", details: "components.json exists." };
    }
    return { status: "not-installed" };
  },
  scanProject(context) {
    if (!context.detectedFiles.includes("components.json")) return {};
    const notes = [
      "shadcn/ui component files are not stored in presets. After installing, add the ones you need with: npx shadcn@latest add <component>.",
      "The shadcn CLI asks which component library to build on, so the primitives it installs follow that answer rather than this project's current ones.",
    ];
    const registries = detectThirdPartyRegistries(context);
    if (registries.length > 0) {
      notes.push(
        `Third-party UI registries are configured (${registries.join(", ")}). Their components must be re-added from their own registry; only their npm packages are kept.`,
      );
    }
    return {
      managedPackages: Object.keys(context.installedPackages).filter(isShadcnManagedPackage),
      notes,
    };
  },
  createPlan(context) {
    const needsVitePrep = context.buildTool === "vite";
    const prep = needsVitePrep
      ? vitePreparation(context)
      : { packages: [], filesToCreate: [], jsonEdits: [] };
    return {
      packages: prep.packages,
      filesToCreate: prep.filesToCreate,
      jsonEdits: prep.jsonEdits,
      scripts: [],
      postInstallNotes: [
        ...(needsVitePrep
          ? [
              "Tailwind CSS and the @/* alias were configured following the official shadcn Vite guide.",
            ]
          : []),
        "Render <Button> from @/components/ui/button in any page to test shadcn/ui.",
        // Presets carry packages, never component source, so a new project
        // starts with the Button alone no matter how many components the
        // scanned project had.
        "Only the Button exists so far: component files are never carried over. Add the rest with npx shadcn@latest add <component>.",
        "Components from third-party registries (Magic UI, Aceternity, and similar) are not carried over either — re-add them from their own registry.",
      ],
      initializer,
    };
  },
};
