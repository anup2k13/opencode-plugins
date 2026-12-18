import { describe, expect, test } from "bun:test"
import { splitGraphemes, VoiceDraft } from "../../src/control/draft.ts"

describe("VoiceDraft", () => {
  test("inserts formatted vs literal text, tracks segments, and bumps revisions only on change", () => {
    const draft = new VoiceDraft()
    expect(draft.revision).toBe(0)
    expect(draft.readWhole()).toBe("")

    const r1 = draft.apply({ kind: "insert", text: "refactor the auth module period" })
    expect(r1.changed).toBe(true)
    expect(r1.revision).toBe(1)
    expect(draft.text).toBe("refactor the auth module.")

    // Literal insert leaves commands untouched.
    const r2 = draft.apply({ kind: "insert", text: "delete this session", literal: true })
    expect(r2.revision).toBe(2)
    expect(draft.text).toBe("refactor the auth module. delete this session")

    // Empty insert is a no-op and does not bump revision.
    const noop = draft.apply({ kind: "insert", text: "" })
    expect(noop.changed).toBe(false)
    expect(noop.revision).toBe(2)

    // "scratch that" (deleteLast phrase) removes the entire last segment and its joiner cleanly.
    const scratch = draft.apply({ kind: "deleteLast", unit: "phrase" })
    expect(scratch.changed).toBe(true)
    expect(draft.text).toBe("refactor the auth module.")
  })

  test("deleteLast word, sentence, all and read-back helpers", () => {
    const draft = new VoiceDraft()
    draft.insert("First sentence here.")
    draft.insert("Second sentence now.")

    expect(draft.readWhole()).toBe("First sentence here. Second sentence now.")
    expect(draft.readLastSentence()).toBe("Second sentence now.")

    draft.apply({ kind: "deleteLast", unit: "word" })
    expect(draft.text).toBe("First sentence here. Second sentence")

    draft.apply({ kind: "deleteLast", unit: "sentence" })
    expect(draft.text).toBe("First sentence here.")
    expect(draft.readLastSentence()).toBe("First sentence here.")

    draft.apply({ kind: "deleteLast", unit: "all" })
    expect(draft.text).toBe("")
    expect(draft.readLastSentence()).toBe("")
  })

  test("newline and paragraph formatting", () => {
    const draft = new VoiceDraft()
    draft.insert("Line one")
    draft.apply({ kind: "newline" })
    draft.insert("Line two")
    expect(draft.text).toBe("Line one\nLine two")

    draft.apply({ kind: "newline", paragraph: true })
    draft.insert("Paragraph two")
    expect(draft.text).toBe("Line one\nLine two\n\nParagraph two")
  })

  test("replace nth occurrence with case preservation and mixed-case identifier preservation", () => {
    const draft = new VoiceDraft({ initialText: "User asked the user to update USER and cache." })

    // Replace 2nd occurrence of "user" ("user" lowercase -> "account").
    const res1 = draft.apply({ kind: "replace", find: "user", replace: "account", occurrence: 2 })
    expect(res1.changed).toBe(true)
    expect(draft.text).toBe("User asked the account to update USER and cache.")

    // Replace 1st occurrence ("User" Title Case -> "Account").
    draft.apply({ kind: "replace", find: "user", replace: "account", occurrence: 1 })
    expect(draft.text).toBe("Account asked the account to update USER and cache.")

    // Replace remaining uppercase "USER" -> "ACCOUNT".
    draft.apply({ kind: "replace", find: "user", replace: "account", occurrence: 1 })
    expect(draft.text).toBe("Account asked the account to update ACCOUNT and cache.")

    // Replace with mixed-case identifier ("useAuth") keeps identifier casing.
    draft.apply({ kind: "replace", find: "cache", replace: "useAuth" })
    expect(draft.text).toBe("Account asked the account to update ACCOUNT and useAuth.")

    // Out-of-range occurrence is a clean no-op.
    const oob = draft.apply({ kind: "replace", find: "account", replace: "x", occurrence: 9 })
    expect(oob.changed).toBe(false)
    expect(oob.reason).toBe("occurrence_out_of_range")
  })

  test("local undo and redo restore both text and segments", () => {
    const draft = new VoiceDraft()
    draft.insert("hello")
    draft.insert("world")
    expect(draft.text).toBe("hello world")

    expect(draft.apply({ kind: "undo" }).text).toBe("hello")
    expect(draft.apply({ kind: "redo" }).text).toBe("hello world")

    // Deleting last phrase still works after redo restored segments.
    expect(draft.apply({ kind: "deleteLast", unit: "phrase" }).text).toBe("hello")
    expect(draft.apply({ kind: "undo" }).text).toBe("hello world")

    // New edit clears redo stack.
    draft.insert("again")
    expect(draft.snapshot().canRedo).toBe(false)
    expect(draft.apply({ kind: "redo" }).changed).toBe(false)
  })

  test("Unicode grapheme safety: emoji, ZWJ clusters, combining marks, CJK, accents, and Windows paths", () => {
    // 1. ZWJ emoji and skin-tone modifier never split into broken surrogates.
    const emojiDraft = new VoiceDraft({ initialText: "Ship it 👨‍👩‍👧‍👦" })
    expect(splitGraphemes("👨‍👩‍👧‍👦")).toHaveLength(1)
    emojiDraft.deleteLast("word")
    expect(emojiDraft.text).toBe("Ship it")

    const rocketDraft = new VoiceDraft({ initialText: "Launch 🚀🔥" })
    rocketDraft.deleteLast("word")
    // Removing final emoji cluster leaves no unpaired surrogates.
    expect(rocketDraft.text.isWellFormed()).toBe(true)

    // 2. Combining marks (NFD "cafe\u0301") kept intact as one grapheme cluster.
    const accentDraft = new VoiceDraft({ initialText: "visit cafe\u0301" })
    accentDraft.deleteLast("word")
    expect(accentDraft.text).toBe("visit")

    const accentReplace = new VoiceDraft({ initialText: "Café menu and naïve test" })
    accentReplace.replace("café", "bistro")
    expect(accentReplace.text).toBe("Bistro menu and naïve test")

    // 3. CJK word segmentation.
    const cjkDraft = new VoiceDraft({ initialText: "こんにちは 世界" })
    cjkDraft.deleteLast("word")
    expect(cjkDraft.text).toBe("こんにちは")

    const cjkCompact = new VoiceDraft({ initialText: "こんにちは世界" })
    cjkCompact.deleteLast("word")
    expect(cjkCompact.text).toBe("こんにちは")

    // 4. Windows paths: preserves backslashes, word deletion deletes only final segment, sentence readback stays intact.
    const winDraft = new VoiceDraft({ initialText: "Open C:\\Users\\admin\\auth.ts. Check config." })
    expect(winDraft.readLastSentence()).toBe("Check config.")
    winDraft.deleteLast("sentence")
    expect(winDraft.text).toBe("Open C:\\Users\\admin\\auth.ts.")
    expect(winDraft.readLastSentence()).toBe("Open C:\\Users\\admin\\auth.ts.")
    winDraft.replace("C:\\Users\\admin\\auth.ts", "D:\\repo\\src\\auth.ts")
    expect(winDraft.text).toBe("Open D:\\repo\\src\\auth.ts.")
    winDraft.deleteLast("word")
    expect(winDraft.text).toBe("Open D:\\repo\\src\\")
  })
})
