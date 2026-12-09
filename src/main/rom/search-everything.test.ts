import { describe, expect, it } from 'vitest'
import { scoreOf, searchCatalogues } from './search-everything'

describe('how well a name answers what was typed', () => {
  it('prefers exact, then a start, then a word, then anywhere', () => {
    expect(scoreOf('Potion', 'potion')).toBe(100)
    expect(scoreOf('Potion', 'pot')).toBeGreaterThan(scoreOf('Super Potion', 'pot'))
    // A word inside beats one buried mid-word.
    expect(scoreOf('Super Potion', 'potion')).toBeGreaterThan(scoreOf('Teleporter', 'port'))
    expect(scoreOf('Rustboro', 'zz')).toBe(0)
  })

  it('reads a name the way it is typed and the way it is spelled', () => {
    // The files call it `Route18_2` and the person calls it "Route 18". Neither
    // is the wrong thing to type, so separators are taken out of both.
    expect(scoreOf('Route18_2', 'route 18')).toBeGreaterThan(0)
    expect(scoreOf('Route18_2', 'Route18')).toBeGreaterThan(0)
    expect(scoreOf('MauvilleCity_Gym', 'mauville city')).toBeGreaterThan(0)
    // And a shorter name still wins over a longer one that merely starts the same.
    expect(scoreOf('Route18', 'route18')).toBeGreaterThan(
      scoreOf('Route18_EastEntrance', 'route18')
    )
  })
})

describe('the things a catalogue offers', () => {
  const catalogue = (
    items: readonly { id: string; label: string; description?: string | null }[]
  ): ((editorId: string) => { items: typeof items }) => {
    return (editorId) => (editorId === 'trainers' ? { items } : { items: [] })
  }

  it('folds entries nobody could choose between into one row', () => {
    // A game holds six trainers called CALVIN. Six rows reading "CALVIN" that
    // all open the same filtered list are six rows nobody can pick from.
    const found = searchCatalogues(
      catalogue([
        { id: 'trainers:318', label: 'CALVIN' },
        { id: 'trainers:328', label: 'CALVIN' },
        { id: 'trainers:329', label: 'CALVIN' }
      ]),
      'calvin'
    )
    expect(found).toHaveLength(1)
    expect(found[0].label).toBe('CALVIN')
    expect(found[0].detail).toMatch(/3 with this name/u)
    // It goes to the catalogue editor, which takes an opening search — the
    // Trainer Workspace has no search box to land in.
    expect(found[0].destinationId).toBe('trainers')
  })

  it('searches by the constant where there is one, and the label where there is not', () => {
    const byConstant = searchCatalogues(
      (editorId) =>
        editorId === 'items'
          ? { items: [{ id: 'items:ITEM_POTION', label: 'Potion' }] }
          : { items: [] },
      'potion'
    )
    expect(byConstant[0].search).toBe('ITEM_POTION')

    // A numeric id is not something a search box can match, so the name is.
    const byName = searchCatalogues(catalogue([{ id: 'trainers:318', label: 'CALVIN' }]), 'calvin')
    expect(byName[0].search).toBe('CALVIN')
  })

  it('lets no one catalogue crowd out the rest', () => {
    const many = Array.from({ length: 30 }, (_, at) => ({
      id: `trainers:${at}`,
      label: `YOUNGSTER ${at}`
    }))
    expect(searchCatalogues(catalogue(many), 'youngster').length).toBeLessThanOrEqual(6)
  })

  it('says nothing for a catalogue this document does not have', () => {
    // A reader that refuses is not an error here: the palette offers what can
    // be read and stays quiet about the rest.
    const found = searchCatalogues(() => {
      throw new Error('this session is a ROM')
    }, 'potion')
    expect(found).toEqual([])
  })

  it('needs two letters, so one keystroke does not list the game', () => {
    expect(searchCatalogues(catalogue([{ id: 'trainers:1', label: 'CALVIN' }]), 'c')).toEqual([])
  })
})
