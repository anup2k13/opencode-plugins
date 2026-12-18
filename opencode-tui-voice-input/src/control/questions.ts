import type { FormAnswerValue, FormView } from "./compat.ts"

/** Only submit values validated against the visible fields of the same form. */
export class Questions {
  private id = ""
  private index = 0
  private answers = new Map<string, FormAnswerValue>()

  private fields(form: FormView) {
    if (this.id !== form.id) {
      this.id = form.id
      this.index = 0
      this.answers.clear()
    }
    return form.fields.filter(f => !f.hidden)
  }

  describe(form: FormView): string {
    const field = this.fields(form)[this.index]
    if (!field || field.type === "external") return "Please answer this question on screen."
    const options = field.options.map((o, i) => `${i + 1}. ${o.label}`)
    const hint = field.type === "multiselect" ? "Say the numbers separated by and."
      : options.length ? "Say an option number." : field.type === "boolean" ? "Say yes or no." : "Say type, then your answer."
    return [form.title, field.title ?? field.description, ...options, hint].filter(Boolean).join(" ")
  }

  answer(form: FormView, input: unknown): string | Record<string, FormAnswerValue> {
    const fields = this.fields(form)
    const field = fields[this.index]
    if (!field || field.type === "external") return "Please answer this question on screen."
    const op = (input as { op?: string } | null)?.op
    if (op === "back") {
      this.index = Math.max(0, this.index - 1)
      return this.describe(form)
    }
    if (op === "skip") {
      if (field.required) return "This answer is required."
      this.answers.delete(field.key)
    } else {
      let value: FormAnswerValue | undefined
      if (field.options.length) {
        const picks = Array.isArray(input) ? input : [input]
        const values = new Set<string>()
        for (const pick of picks) {
          const matches = typeof pick === "number" ? field.options.slice(pick - 1, pick)
            : field.options.filter(o => o.label.toLowerCase() === String(pick).toLowerCase())
          if (matches.length !== 1) return this.describe(form)
          values.add(matches[0]!.value)
        }
        if (field.type === "multiselect") {
          if (values.size < (field.minItems ?? 1) || values.size > (field.maxItems ?? Infinity)) return this.describe(form)
          value = [...values]
        } else if (values.size === 1) value = [...values][0]
      } else if (field.type === "boolean" && typeof input === "boolean") value = input
      else if (field.type === "string" && typeof input === "string") value = input
      else if ((field.type === "integer" || field.type === "number") && /^-?\d+(\.\d+)?$/.test(String(input))) {
        if (field.type === "number" || Number.isInteger(Number(input))) value = Number(input)
      }
      if (value === undefined) return this.describe(form)
      this.answers.set(field.key, value)
    }
    if (this.index + 1 === fields.length) return Object.fromEntries(this.answers)
    this.index++
    return this.describe(form)
  }
}
