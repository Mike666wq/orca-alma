// Orca's bridge validates every `plugin.request` input and storage write as JSON (`z.json()`), and a
// member holding `undefined` is not JSON: the whole call is refused with `invalid_params`. Everything
// the panel sends goes through here first, so `{ a: undefined }` becomes `{}` instead of a refusal.
export const json = value => {
  if (Array.isArray(value)) return value.map(item => json(item) ?? null)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, json(item)]))
  }
  return value
}
