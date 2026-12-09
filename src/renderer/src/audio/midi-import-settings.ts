/**
 * Resolves the source file's initial Program Change against the selected bank.
 *
 * A present slot wins even when it is percussion or fixed-pitch. Those are
 * legitimate Gen 3 instruments (notably noise-channel hats), and the import UI
 * can warn about their semantics without silently changing the arrangement.
 */
export function programVoiceInBank(
  initialProgram: number | null,
  voices: readonly { readonly voice: number }[]
): number | null {
  if (initialProgram === null) return null
  return voices.some((voice) => voice.voice === initialProgram) ? initialProgram : null
}
