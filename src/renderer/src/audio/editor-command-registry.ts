/** Commands are named independently of the button, key or menu that invokes them. */
export interface EditorCommand<Id extends string = string> {
  readonly id: Id
  readonly label: string
  readonly shortcut?: string
  readonly canExecute: () => boolean
  readonly execute: () => void | Promise<void>
}

/** A small registry now; the stable seam for menus, keybindings and macros later. */
export class EditorCommandRegistry<Id extends string = string> {
  readonly #commands = new Map<Id, EditorCommand<Id>>()

  constructor(commands: readonly EditorCommand<Id>[]) {
    for (const command of commands) {
      if (this.#commands.has(command.id)) throw new Error(`duplicate editor command: ${command.id}`)
      this.#commands.set(command.id, command)
    }
  }

  command(id: Id): EditorCommand<Id> {
    const command = this.#commands.get(id)
    if (!command) throw new Error(`unknown editor command: ${id}`)
    return command
  }

  canExecute(id: Id): boolean {
    return this.command(id).canExecute()
  }

  execute(id: Id): boolean {
    const command = this.command(id)
    if (!command.canExecute()) return false
    void command.execute()
    return true
  }
}
