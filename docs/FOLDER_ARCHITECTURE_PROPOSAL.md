# Folder Architecture Presets

Status: proposal for a future StackPack release

Target release: `0.4.0`

## Purpose

Folder Architecture Presets let a user save and reuse a project's directory
architecture. A saved architecture may also describe where existing files
should be placed, but it never stores or distributes the contents of those
files.

This feature is separate from dependency presets but may later be referenced by
a dependency preset so a project can install its stack and organize its
existing starter files in one reviewed flow.

## Core rules

- Save directory paths, file names, and optional file-placement metadata.
- Never save source-code contents in an architecture preset.
- Never generate source files from templates.
- Only organize files that already exist in the target project.
- Never overwrite, move, rename, or delete a file without showing the action in
  the review.
- Require an explicit conflict decision before replacing an existing file.
- Create a backup before any approved move or replacement.
- Keep unrelated files and directories untouched.
- Validate every path so it remains inside the selected project root.

## Proposed commands

```bash
stackpack architecture list
stackpack architecture show <name>
stackpack architecture save <name>
stackpack architecture apply <name>
stackpack architecture apply <name> --dry-run
stackpack architecture delete <name>
```

`stackpack architecture save <name>` scans the current project and opens an
interactive picker. The user chooses which directories and optional file
placements belong to the architecture.

`stackpack architecture apply <name>` detects the target project, locates
matching existing files, shows the complete plan, resolves conflicts, creates a
backup, applies the approved operations, and verifies the result.

## Apply modes

The apply flow should offer three modes:

1. **Folders only** creates missing directories and does not touch files.
2. **Folders and matching files** creates directories and proposes moves for
   uniquely matched existing files.
3. **Choose every file manually** asks the user which existing file should fill
   each saved placement.

No mode creates a file whose contents did not already exist in the target
project.

## Example architecture

```text
src/
├── app/
├── features/
│   ├── auth/
│   │   ├── components/
│   │   ├── hooks/
│   │   └── services/
│   └── dashboard/
│       ├── components/
│       └── services/
└── shared/
    ├── components/
    ├── hooks/
    ├── lib/
    └── types/
```

An architecture manifest could represent that layout without storing any file
contents:

```json
{
  "schemaVersion": 1,
  "name": "feature-based",
  "root": "src",
  "project": {
    "framework": "react",
    "buildTool": "vite",
    "language": "typescript"
  },
  "directories": [
    "app",
    "features",
    "features/auth",
    "features/auth/components",
    "features/auth/hooks",
    "features/auth/services",
    "features/dashboard",
    "features/dashboard/components",
    "features/dashboard/services",
    "shared",
    "shared/components",
    "shared/hooks",
    "shared/lib",
    "shared/types"
  ],
  "filePlacements": [
    {
      "name": "App.tsx",
      "target": "app/App.tsx"
    },
    {
      "name": "App.css",
      "target": "app/App.css"
    }
  ]
}
```

`filePlacements` contains only names and target paths. It does not contain
source text, encoded files, download URLs, commands, or lifecycle hooks.

## Saving a custom architecture

When scanning an existing project, StackPack should:

1. Detect the supported project root.
2. Exclude `.git`, `node_modules`, build output, coverage output, caches, and
   StackPack backups.
3. Show a directory tree and let the user select directories.
4. Optionally show file names and let the user select placement metadata.
5. Reject absolute paths, traversal segments, symlinks, and paths outside the
   project root.
6. Show the final manifest before saving it globally or project-locally.

Example selection:

```text
Directories

[x] src/app
[x] src/features
[x] src/shared
[ ] src/assets

File placement metadata

[x] App.tsx -> src/app/App.tsx
[x] App.css -> src/app/App.css
[ ] logo.svg -> src/assets/logo.svg
```

Proposed storage:

```text
Global:        ~/.stackpack/architectures/<name>.json
Project-local: <project>/.stackpack/architectures/<name>.json
```

## Applying an architecture

For every saved file placement, StackPack should search only inside the target
project.

- One matching file: propose the move.
- Multiple matching files: require manual selection.
- No matching file: allow the user to choose another existing file or skip the
  placement.
- Free target path: propose the move.
- Occupied target path: require a conflict decision.

Example review:

```text
Folder Architecture
  feature-based

Directories to create
  + src/app
  + src/features
  + src/shared/components

Existing files to move
  ~ src/App.tsx -> src/app/App.tsx
  ~ src/App.css -> src/app/App.css

Already present
  = src/shared/hooks

Unresolved conflict
  ! src/app/App.tsx already exists
```

## File conflict decisions

If a target file already exists, offer:

- Keep the existing target file.
- Replace the target with the selected source file.
- Rename the incoming file.
- Choose another existing source file.
- Skip this placement.
- View the difference.
- Cancel the operation.

Replacement must never be the preselected choice. An approved replacement must
back up both the source and target states before changing either path.

## Import updates

Moving JavaScript or TypeScript files can break relative imports. File
organization mode must therefore:

1. Build the complete move map before editing anything.
2. Find affected relative imports and exports in moved files and their
   dependents.
3. Preview every import-path edit in the review.
4. Preserve configured path aliases.
5. Avoid guessing when a specifier cannot be resolved.
6. Run project detection and an appropriate build or typecheck after applying
   the plan.

If import rewriting cannot be performed safely, StackPack should offer folders
only or skip the affected file instead of producing a knowingly broken project.

## Backups and recovery

Backups should use the existing StackPack backup system:

```text
<project>/.stackpack/backups/<operation-id>/
```

The operation record should contain the approved directory creations, file
moves, replacements, renames, and import edits. If verification fails, the user
should be offered a restore using that record.

## Empty directories and Git

Git does not track empty directories. Folder-only mode creates the architecture
on the local filesystem, but those empty directories will not appear after a
clone.

StackPack must not add `.gitkeep` files automatically because this proposal
does not generate files. A committed project-local architecture manifest lets a
collaborator recreate the directories by running:

```bash
stackpack architecture apply <name>
```

## Security requirements

- Strict, versioned schema validation.
- Relative normalized paths only.
- Project-root containment for every directory and file operation.
- Reject symlinks and junctions that escape the project.
- Reject Windows reserved path names and cross-platform case collisions.
- Configurable maximum directory count, placement count, and nesting depth.
- No file contents, binaries, secrets, environment files, commands, hooks, or
  executable payloads in a manifest.
- No network access is required to save or apply an architecture.
- No silent overwrite, move, rename, or deletion.

## Required tests

- Save and load a folders-only architecture.
- Save and load custom file-placement metadata without file contents.
- Apply to fresh Vite JavaScript and TypeScript projects.
- Apply to supported Next.js projects.
- Existing directories remain unchanged.
- Folders-only mode never modifies a file.
- Unique file matches produce the expected move plan.
- Ambiguous and missing file matches require a safe decision.
- Every conflict choice behaves as reviewed.
- Backups restore replaced and moved files.
- Relative imports remain valid after approved moves.
- Path traversal, absolute paths, escaping symlinks, reserved names, and case
  collisions are rejected.
- Paths containing spaces and Unicode characters work on Windows, macOS, and
  Linux.
- Dry-run produces the complete plan and makes zero filesystem changes.
- The target project still builds after a successful architecture operation.

## Release direction

This feature is large enough for a minor pre-1.0 release:

```text
StackPack 0.4.0 - Folder Architecture Presets
```

The first release should prioritize folders-only mode, custom architecture
scanning, reviewed file-placement moves, conflict handling, backups, and dry
runs. Generated source templates, downloaded architectures, and executable
setup scripts are explicitly outside this proposal.
