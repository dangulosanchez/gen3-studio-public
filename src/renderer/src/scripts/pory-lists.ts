/**
 * The id of the one `<datalist>` the Outline renders per family of the
 * project's constants — flags, variables, trainers, items — shared by every
 * field that picks from it, so twenty thousand options are built once.
 */
export function familyListId(prefix: string): string {
  return `pory-outline-${prefix.replace(/_$/u, '').toLowerCase()}`
}
