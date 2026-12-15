import { describe, expect, test } from "bun:test"
import { ago, bar, duration, percent, resetLabel, severity } from "../src/format.ts"

describe("format", () => {
  test("bar shows the used share and never hides small usage", () => {
    expect(bar(0)).toBe("░░░░░░░░░░")
    expect(bar(1)).toBe("█░░░░░░░░░")
    expect(bar(48)).toBe("█████░░░░░")
    expect(bar(100)).toBe("██████████")
    expect(bar(150)).toBe("██████████")
  })

  test("durations", () => {
    expect(duration(30_000)).toBe("1m")
    expect(duration(45 * 60_000)).toBe("45m")
    expect(duration((4 * 60 + 58) * 60_000)).toBe("4h 58m")
    expect(duration(2 * 3_600_000)).toBe("2h")
    expect(duration((3 * 24 + 12) * 3_600_000)).toBe("3d 12h")
  })

  test("reset labels", () => {
    expect(resetLabel(null, 0)).toBe("reset time unknown")
    expect(resetLabel(100, 200)).toBe("resetting now")
    expect(resetLabel(3_600_000, 0)).toBe("resets in 1h")
    expect(ago(0, 10_000)).toBe("just now")
    expect(ago(0, 120_000)).toBe("2m ago")
  })

  test("severity and percent", () => {
    expect(severity(10)).toBe("normal")
    expect(severity(75)).toBe("warning")
    expect(severity(95)).toBe("critical")
    expect(percent(47.6)).toBe("48%")
  })
})
