/** Lets queued decode promises settle (the fake engine resolves on the microtask queue). */
export async function decodeFrames(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
