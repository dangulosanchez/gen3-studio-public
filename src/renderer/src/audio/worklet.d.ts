/**
 * AudioWorklet globals.
 *
 * These exist only inside the worklet's own scope, so the DOM lib does not
 * declare them and TypeScript needs telling.
 */
declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor()
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean
}

declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void

declare const sampleRate: number
declare const currentTime: number
