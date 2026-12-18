import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileQuery, projectFile } from "../../src/control/files.ts"

test("file queries retain path separators and file extensions", () => {
  expect(fileQuery("src slash auth dot t s.")).toBe("src/auth.ts")
  expect(fileQuery("src/my file.ts")).toBe("src/my file.ts")
})

test("attachments reject traversal, hidden paths, keys and symlink escapes", () => {
  const root = mkdtempSync(join(tmpdir(), "sayso-files-"))
  try {
    const project = join(root, "project")
    mkdirSync(project)
    for (const f of ["ok #1.ts", ".env", "private.pem", "credentials.json", "../outside"]) writeFileSync(join(project, f), "test")
    expect(projectFile(project, "ok #1.ts")?.url).toEndWith("ok%20%231.ts")
    for (const f of [".env", "private.pem", "credentials.json", "../outside", "..\\outside", "C:\\outside", "/outside", "missing"]) {
      expect(projectFile(project, f)).toBeUndefined()
    }
    if (process.platform !== "win32") {
      symlinkSync(join(root, "outside"), join(project, "link"))
      expect(projectFile(project, "link")).toBeUndefined()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
