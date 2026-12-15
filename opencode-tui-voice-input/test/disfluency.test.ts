import { describe, expect, test } from "bun:test"
import { tidySpeech } from "../src/disfluency.ts"

const full = (text: string) => tidySpeech(text, "full")
const light = (text: string) => tidySpeech(text, "light")

describe("filler sounds and stutters (light)", () => {
  test.each([
    ["Um, so, uh, run the tests.", "So run the tests."],
    ["Fix the bug uhm in the parser.", "Fix the bug in the parser."],
    ["I want to, uh, fix the parser.", "I want to fix the parser."],
    ["Hmm. Mm-hmm. Add a loading spinner.", "Add a loading spinner."],
    ["Can you, er, check the logs?", "Can you check the logs?"],
    ["Run the tests, um.", "Run the tests."],
    ["w- we need a new endpoint", "We need a new endpoint."],
    ["The sett- settings page is broken.", "The settings page is broken."],
    ["We-we should cache it.", "We should cache it."],
  ])("%s", (input, expected) => expect(light(input)).toBe(expected))

  test.each([
    ["Refactor the the login page.", "Refactor the login page."],
    ["I I I think it's broken.", "I think it's broken."],
    ["Go to the, the settings page.", "Go to the settings page."],
    ["Go to the go to the settings page.", "Go to the settings page."],
    ["Open the file, open the file and fix it.", "Open the file and fix it."],
  ])("repeat: %s", (input, expected) => expect(light(input)).toBe(expected))
})

describe("legitimate text is left alone", () => {
  test.each([
    "I know that that is wrong.",
    "It had had enough.",
    "The app is very very slow.",
    "The umbrella and humble hummus.",
    "I like the new design.",
    "Turn right at the second file.",
    "You know the drill: run the tests and push.",
    "Is this kind of approach okay?",
    "Wait for the build to finish.",
    "I'm sorry the build failed again.",
    "For each file, for each test, print the name.",
    "Done. Done.",
    "Never mind the warnings in the console.",
    "Add a spinner or something similar.",
  ])("%s", (input) => expect(full(input)).toBe(input))

  test("non-latin scripts", () => {
    expect(full("मुझे टेस्ट चलाने हैं")).toBe("मुझे टेस्ट चलाने हैं")
    expect(full("请运行测试")).toBe("请运行测试")
  })
})

describe("filler phrases, openers and closers (full)", () => {
  test.each([
    ["So, um, basically, the login page is, like, really slow.", "The login page is really slow."],
    ["Okay so basically I need a new endpoint for users.", "I need a new endpoint for users."],
    ["It's, you know, kind of broken.", "It's kind of broken."],
    ["Like, can you add dark mode?", "Can you add dark mode?"],
    ["I mean, the tests are failing.", "The tests are failing."],
    ["Add input validation and stuff, you know.", "Add input validation."],
    ["Make it faster, I guess.", "Make it faster."],
    ["Clean up the CSS or whatever.", "Clean up the CSS."],
    ["Yeah, so, right, let's add pagination.", "Let's add pagination."],
    ["Add tests for the parser, right?", "Add tests for the parser?"],
  ])("%s", (input, expected) => expect(full(input)).toBe(expected))

  test("light mode keeps filler phrases", () => {
    expect(light("It's, you know, broken.")).toBe("It's, you know, broken.")
  })
})

describe("self-corrections (full)", () => {
  test.each([
    ["Change the button color to red, sorry, blue.", "Change the button color to blue."],
    ["Use Postgres, no wait, use MySQL for the database.", "Use MySQL for the database."],
    ["Refactor the login page, no wait, the signup page.", "Refactor the signup page."],
    ["Set the timeout to five seconds, I mean ten seconds.", "Set the timeout to ten seconds."],
    ["Rename it to foo, sorry, to bar.", "Rename it to bar."],
    ["Deploy it to staging on Friday, no wait, to production.", "Deploy it to production on Friday."],
    ["Make the header sticky. Sorry, the footer.", "Make the footer sticky."],
    ["Add a button to the header, or rather, to the sidebar.", "Add a button to the sidebar."],
    ["I think we should rewrite it, no wait, let's first add tests for the parser.", "Let's first add tests for the parser."],
    ["Delete the old migrations, scratch that. Squash them into one.", "Squash them into one."],
    ["Add a dark mode toggle. Never mind. Fix the navbar instead.", "Fix the navbar instead."],
  ])("%s", (input, expected) => expect(full(input)).toBe(expected))

  test("an apology that starts a new request is not a correction", () => {
    expect(full("Fix the login bug. Sorry, can you also add tests for it?")).toBe("Fix the login bug. Can you also add tests for it?")
  })

  test("marker at the very end is just dropped", () => {
    expect(full("Make it blue, sorry.")).toBe("Make it blue.")
  })
})

describe("false starts (full)", () => {
  test.each([
    ["I want to, I want you to refactor the auth module.", "I want you to refactor the auth module."],
    ["Can you, can you please check the logs?", "Can you please check the logs?"],
    ["We need to, we need to add caching.", "We need to add caching."],
    ["So the, so the parser fails on empty input.", "The parser fails on empty input."],
    ["It's, it's the parser that fails.", "It's the parser that fails."],
  ])("%s", (input, expected) => expect(full(input)).toBe(expected))
})

describe("speech-model output without commas (real Parakeet transcripts)", () => {
  test.each([
    ["Okay? So, UM I Watu, I want you to uh refactor the the login page, no wait, the signup page.", "I want you to refactor the signup page."],
    ["Um so basically the cache is like kinda stale I guess.", "The cache is kinda stale."],
    ["Change the TTL to 5 minutes sorry, 10 minutes.", "Change the TTL to 10 minutes."],
    ["Set it to red I mean, blue.", "Set it to blue."],
    ["It takes like 30 seconds to build.", "It takes 30 seconds to build."],
    ["Put it in the settings page, you know what I mean.", "Put it in the settings page."],
    ["When I when I click the the save button it like it doesn't do anything, you know.", "When I click the save button it doesn't do anything."],
    ["Write a function that that takes a list of users and um sorts them by age, I mean by name.", "Write a function that takes a list of users and sorts them by name."],
    ["Hum let me think? Uh yeah, so can you add some error handling to the API calls and stuff?", "Can you add some error handling to the API calls?"],
    ["Okay, hold on. Add retries to the fetch call.", "Add retries to the fetch call."],
    ["So yeah. I want you to add a dark mode toggle to the settings page.", "I want you to add a dark mode toggle to the settings page."],
    ["Add caching. Okay, right. Then run the tests.", "Add caching. Then run the tests."],
  ])("%s", (input, expected) => expect(full(input)).toBe(expected))

  test.each([
    "Tell me everything you know.",
    "Is that something you know?",
    "That's what I guess.",
    "What I mean is the cache never expires.",
    "It's like a dog chasing its tail.",
    "It fails, it crashes on start.",
    "We need tests, we should add docs too.",
    "Make sure that that function is exported.",
    "Hold on to the session reference.",
    "Let me see the logs from yesterday.",
    "Sleep for one second, then retry.",
    "The fan hums when the build runs.",
    "Yes. Go ahead and apply the migration.",
  ])("unchanged: %s", (input) => expect(full(input)).toBe(input))
})

describe("the whole mess at once", () => {
  test("rambling dictation becomes a clean request", () => {
    const spoken =
      "Okay, so, um, I want to, I want you to, uh, refactor the the login page, no wait, the signup page, " +
      "and, like, make it, you know, faster and stuff."
    expect(full(spoken)).toBe("I want you to refactor the signup page, and make it faster.")
  })

  test("formatting: capitalisation, i → I, final punctuation", () => {
    expect(full("um so i think the cache is stale")).toBe("I think the cache is stale.")
    expect(full("how do i run the tests")).toBe("How do I run the tests?")
    expect(full("ok")).toBe("Ok")
  })

  test("keeps newlines from voice commands", () => {
    expect(full("First, um, fix the bug.\nThen, uh, add tests.")).toBe("First fix the bug.\nThen add tests.")
  })

  test("off is verbatim", () => {
    expect(tidySpeech("Um, the the thing.", "off")).toBe("Um, the the thing.")
  })
})
