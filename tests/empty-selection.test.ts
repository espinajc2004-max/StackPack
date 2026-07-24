import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir, removeDir, writeFileIn, writeViteReactProject } from "./helpers.js";

// The empty-selection path is prompt-driven, so the answer is stubbed while
// everything else — plan building, review rendering — runs for real.
const { selectMock } = vi.hoisted(() => ({ selectMock: vi.fn() }));

vi.mock("../src/ui/prompts.js", async () => {
  const actual =
    await vi.importActual<typeof import("../src/ui/prompts.js")>("../src/ui/prompts.js");
  return { ...actual, p: { ...actual.p, select: selectMock, note: vi.fn() } };
});

const { reviewAndInstall } = await import("../src/commands/shared.js");
const { runSaveInteractive } = await import("../src/commands/save.js");
const { createEmptySelection } = await import("../src/dashboard/state.js");
const { detectProject } = await import("../src/engine/detect-project.js");

const dirs: string[] = [];

beforeEach(() => {
  selectMock.mockReset();
});

afterEach(async () => {
  while (dirs.length > 0) await removeDir(dirs.pop() as string);
});

async function reviewEmptySelection(): Promise<string> {
  const dir = await makeTempDir();
  dirs.push(dir);
  await writeViteReactProject(dir);
  return reviewAndInstall({
    context: await detectProject(dir),
    selection: createEmptySelection(),
    dryRun: false,
    allowReturnToDashboard: true,
  });
}

describe("review with nothing selected", () => {
  it("lets the user finish instead of trapping them in the dashboard loop", async () => {
    selectMock.mockResolvedValue("finish");
    await expect(reviewEmptySelection()).resolves.toBe("none-selected");
  });

  it("still offers a way back to the dashboard", async () => {
    selectMock.mockResolvedValue("back");
    await expect(reviewEmptySelection()).resolves.toBe("back");
  });

  it("treats cancel as a cancellation, not as finishing", async () => {
    selectMock.mockResolvedValue("cancel");
    await expect(reviewEmptySelection()).resolves.toBe("cancelled");
  });

  it("refuses an unsupported project before asking for a preset name", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    // A real manifest, but not a framework a preset can describe.
    await writeFileIn(dir, "package.json", JSON.stringify({ name: "plain", dependencies: {} }));

    await expect(runSaveInteractive({ cwd: dir })).rejects.toThrow(/cannot be saved as a preset/i);
    // The name and location questions must never have been reached.
    expect(selectMock).not.toHaveBeenCalled();
  });

  it("refuses a folder with no manifest before asking for a preset name", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);

    await expect(runSaveInteractive({ cwd: dir })).rejects.toThrow(/package\.json/i);
    expect(selectMock).not.toHaveBeenCalled();
  });

  it("offers finishing as the first option", async () => {
    selectMock.mockResolvedValue("finish");
    await reviewEmptySelection();

    const [{ options }] = selectMock.mock.calls[0] as [
      { options: Array<{ value: string; label: string }> },
    ];
    expect(options[0]?.value).toBe("finish");
    expect(options.map((option) => option.value)).toEqual(["finish", "back", "cancel"]);
  });
});
