import { describe, expect, it } from 'vitest'
import {
  blankComments,
  readDesignatedArray,
  readFieldsIn,
  readKeyedBlocks,
  readMacroCalls,
  readStructFields,
  splitTopLevel
} from './c-reader'

/**
 * Comments, and the byte offsets that survive them.
 *
 * `splitTopLevel` scans a comment-blanked copy and reports `text` sliced from
 * the original at the offsets that scan produced. Both halves of that need
 * holding down: the scan has to see through a comment, and the offsets have to
 * keep indexing the file, because `data-table-write.ts`, `fly-destinations.ts`
 * and `region-map-write.ts` all splice by them.
 */

/** `[key, text]` pairs, which is what nearly every assertion below wants. */
const fieldsOf = (source: string, prefix: string): [string, string][] => {
  const [block] = readKeyedBlocks(source, prefix)
  return [...readFieldsIn(block.body)].map(([name, span]) => [name, span.text])
}

describe('splitting past comments', () => {
  it('does not let a commented-out field swallow the field after it', () => {
    // Tauros Paldea, verbatim from gen_1_families.h: the comment's own comma
    // used to end the part, leaving the next part opening with `*/` where no
    // `.name` match could reach it, and `.backPic` simply vanished.
    const source = [
      '    [SPECIES_TAUROS_PALDEA_COMBAT] =',
      '    {',
      '        .frontAnimFrames = sAnims_SingleFramePlaceHolder,',
      '        /*.frontAnimId = ANIM_V_SQUISH_AND_BOUNCE,*/',
      '        .backPic = gMonBackPic_TaurosPaldeaCombat,',
      '        .backAnimId = BACK_ANIM_V_SHAKE_LOW,',
      '    },'
    ].join('\n')

    expect(fieldsOf(source, 'SPECIES_')).toEqual([
      ['frontAnimFrames', 'sAnims_SingleFramePlaceHolder'],
      ['backPic', 'gMonBackPic_TaurosPaldeaCombat'],
      ['backAnimId', 'BACK_ANIM_V_SHAKE_LOW']
    ])
  })

  it('reads the field after a line comment', () => {
    // The `//` form breaks a field two ways. A comment carrying a comma splits
    // the part as a block comment does. A comment carrying none is worse: it
    // just sits at the head of the following part, where `^\\.name` cannot see
    // past it, and only the field after *it* is lost. Both shapes here, so
    // neither can pass by accident.
    const source = [
      '[ITEM_POTION] = {',
      '    .price = 200,',
      '    // sold out',
      '    .holdEffect = HOLD_EFFECT_NONE,',
      '    // .importance = 1,',
      '    .pocket = POCKET_ITEMS,',
      '}'
    ].join('\n')

    expect(fieldsOf(source, 'ITEM_')).toEqual([
      ['price', '200'],
      ['holdEffect', 'HOLD_EFFECT_NONE'],
      ['pocket', 'POCKET_ITEMS']
    ])
  })

  it('ignores a brace inside a comment', () => {
    // A blanker that deleted comments instead of spacing them would be fine
    // here; one that skipped comments only for commas would count this `}` and
    // close the entry early.
    const source = '[MOVE_TACKLE] = {\n    .power = 40, /* } */\n    .accuracy = 100,\n}'

    expect(fieldsOf(source, 'MOVE_')).toEqual([
      ['power', '40'],
      ['accuracy', '100']
    ])
  })

  it('ignores a quote inside a comment', () => {
    // The scanner jumps over string literals, so an unpaired `"` in a comment
    // used to open a "string" that ran on until the next real quote and ate
    // every comma between. `don't` and `:(` are the same hazard in this project:
    // one stray delimiter in prose.
    const source = [
      '[MOVE_TACKLE] = {',
      '    .power = 40, /* the target " charges */',
      "    .accuracy = 100, // doesn't miss :(",
      '    .pp = 35,',
      '}'
    ].join('\n')

    expect(fieldsOf(source, 'MOVE_')).toEqual([
      ['power', '40'],
      ['accuracy', '100'],
      ['pp', '35']
    ])
  })

  it('does not treat a comment inside a string literal as a comment', () => {
    // `"http://x"` is the case that makes blanking order matter: the `//` is
    // data. Blanking it would truncate the literal and lose the closing quote,
    // and the scanner would then run off into the rest of the file.
    const source = [
      '[ITEM_POTION] = {',
      '    .url = "http://x",',
      '    .other = "/* not a comment */",',
      '    .pocket = POCKET_ITEMS,',
      '}'
    ].join('\n')

    expect(fieldsOf(source, 'ITEM_')).toEqual([
      ['url', '"http://x"'],
      ['other', '"/* not a comment */"'],
      ['pocket', 'POCKET_ITEMS']
    ])
  })

  it('drops a part that is nothing but a comment', () => {
    const parts = splitTopLevel('A, /* B */, C')
    expect(parts.map((part) => part.text)).toEqual(['A', 'C'])
  })
})

describe('spans a writer can splice by', () => {
  it('reports offsets into the original text, not the blanked copy', () => {
    const source = '[ITEM_POTION] = {\n    /* gone */\n    .price = 200,\n}'
    const [[, text]] = fieldsOf(source, 'ITEM_')
    const [block] = readKeyedBlocks(source, 'ITEM_')
    const span = readFieldsIn(block.body).get('price')

    expect(text).toBe('200')
    // The span covers the whole `.price = 200` part, which is what the writers
    // narrow from; what matters here is that it indexes `source` itself.
    expect(source.slice(span?.start, span?.end)).toBe('.price = 200')
  })

  it('starts a part after a leading comment rather than on it', () => {
    // The comment is no longer inside the part, so the value span a writer
    // derives cannot reach back over it.
    const source = 'A, /* note */ B'
    const parts = splitTopLevel(source)
    expect(parts[1].start).toBe(source.indexOf('B'))
    expect(parts[1].text).toBe('B')
  })

  it('keeps a comment that sits inside a value, exactly as written', () => {
    // `.description` on MOVE_G_MAX_ONE_BLOW really is written this way in the
    // project. `text` means "as written", and both `data-table-write.ts` and
    // `fly-destinations.ts` refuse to splice a value containing `//` or `/*` —
    // a refusal that only fires while the comment is still visible in the text.
    const source =
      '[MOVE_G_MAX_ONE_BLOW] = {\n    .description = COMPOUND_STRING( //ANIM TODO\n        "x"),\n}'
    const [[, text]] = fieldsOf(source, 'MOVE_')
    expect(text).toContain('//ANIM TODO')
  })

  it('leaves offsets unchanged for text with no comments in it', () => {
    const source = '{ .a = 1, .b = 2 }'
    expect(splitTopLevel(source)).toEqual(splitTopLevel(blankComments(source)))
  })
})

describe('the other readers inherit the same scan', () => {
  it('reads a designated array entry that follows a commented-out one', () => {
    const source = [
      'const u16 gTable[] = {',
      '    [KEY_A] = 1,',
      '    /*[KEY_B] = 2,*/',
      '    [KEY_C] = 3,',
      '};'
    ].join('\n')

    expect([...readDesignatedArray(source, 'gTable')].map(([k, v]) => [k, v.text])).toEqual([
      ['KEY_A', '1'],
      ['KEY_C', '3']
    ])
  })

  it('reads the entry after an #endif and a comment, and leaves the directive outside its span', () => {
    // The shape of object_event_graphics_info_pointers.h after the FRLG block:
    // VENTURE_GRUNT_M sat right there and was missing from every reader.
    const source = [
      'const struct T *const gTable[] = {',
      '    [KEY_A] = &a,',
      '#if IS_FRLG',
      '    [KEY_B] = &b,',
      '#endif // IS_FRLG',
      '',
      '// Characters in former FireRed slots.',
      '    [KEY_C] = &c,',
      '};'
    ].join('\n')

    const entries = readDesignatedArray(source, 'gTable')
    expect([...entries].map(([k, v]) => [k, v.text])).toEqual([
      ['KEY_A', '&a'],
      ['KEY_C', '&c']
    ])
    expect(source.slice(entries.get('KEY_C')!.start).startsWith('[KEY_C]')).toBe(true)
  })

  it('reads a struct field that follows a commented-out one', () => {
    const source = 'const struct T sInfo = {\n    .a = 1,\n    /*.b = 2,*/\n    .c = 3,\n};'

    expect([...readStructFields(source, 'sInfo')].map(([k, v]) => [k, v.text])).toEqual([
      ['a', '1'],
      ['c', '3']
    ])
  })

  it('reads a macro call that follows a commented-out one', () => {
    const source = [
      'const union AnimCmd sAnim[] = {',
      '    ANIMCMD_FRAME(0, 16),',
      '    /*ANIMCMD_FRAME(1, 16),*/',
      '    ANIMCMD_FRAME(2, 16),',
      '};'
    ].join('\n')

    expect(readMacroCalls(source, 'sAnim')).toEqual([
      { name: 'ANIMCMD_FRAME', args: ['0', '16'] },
      { name: 'ANIMCMD_FRAME', args: ['2', '16'] }
    ])
  })
})

describe('readKeyedBlocks with a starting offset', () => {
  it('skips a match before fromIndex without shifting the offsets of the one it keeps', () => {
    // `types_info.h`'s own trap, reduced to two lines: `[TYPE_STEEL]` states a
    // positional row before `gTypesInfo`, then its own struct entry after.
    // Passing `fromIndex` has to find the second one and report offsets into
    // `source` as it stands — not into a slice starting at that index — or a
    // writer splicing by them would corrupt the file.
    const source = [
      'const uq4_12_t gTypeEffectivenessTable[1][1] =',
      '{',
      '    [TYPE_STEEL] = {______},',
      '};',
      '',
      'const struct TypeInfo gTypesInfo[1] =',
      '{',
      '    [TYPE_STEEL] =',
      '    {',
      '        .palette = 13,',
      '    },',
      '};'
    ].join('\n')

    const withoutOffset = readKeyedBlocks(source, 'TYPE_')
    expect(withoutOffset).toHaveLength(2)
    expect([...readFieldsIn(withoutOffset[0].body)]).toEqual([])

    const marker = source.indexOf('struct TypeInfo gTypesInfo')
    const [block] = readKeyedBlocks(source, 'TYPE_', marker)

    expect(block.key).toBe('TYPE_STEEL')
    const [[name, span]] = [...readFieldsIn(block.body)]
    expect(name).toBe('palette')
    expect(span.text).toBe('13')
    // The span indexes the original, unsliced source.
    expect(source.slice(span.start, span.end)).toBe('.palette = 13')
  })

  it('finds nothing before fromIndex, rather than wrapping around', () => {
    const source = '[ITEM_A] = {\n    .price = 1,\n};'
    const pastEverything = source.length

    expect(readKeyedBlocks(source, 'ITEM_', pastEverything)).toEqual([])
  })
})
