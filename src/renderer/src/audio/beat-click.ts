/** A monitor-only click: never consumes a ROM voice or enters the exported score. */
export class BeatClick {
  private age = Infinity
  private frequency = 1000
  private countFrame = 0
  private countFrames = 0
  private framesPerBeat = 1
  private lastBeat = -1
  private meter = 4

  constructor(private readonly sampleRate: number) {}

  get counting(): boolean {
    return this.countFrame < this.countFrames
  }

  startCount(beats: number, bpm: number, meter: number): void {
    this.reset()
    this.meter = Math.max(1, Math.round(meter))
    this.framesPerBeat = (this.sampleRate * 60) / Math.max(1, bpm)
    this.countFrames = Math.round(Math.max(0, beats) * this.framesPerBeat)
  }

  reset(): void {
    this.age = Infinity
    this.countFrame = 0
    this.countFrames = 0
    this.lastBeat = -1
  }

  /** Exactly one frame of pre-roll; song transport stays frozen until this ends. */
  countSample(): number {
    if (!this.counting) return 0
    const beat = Math.floor(this.countFrame / this.framesPerBeat)
    if (beat !== this.lastBeat) {
      this.trigger(beat % this.meter === 0)
      this.lastBeat = beat
    }
    this.countFrame++
    return this.sample()
  }

  trigger(accent: boolean): void {
    this.age = 0
    this.frequency = accent ? 1600 : 1000
  }

  sample(): number {
    if (this.age >= this.sampleRate * 0.025) return 0
    const t = this.age++ / this.sampleRate
    return Math.sin(2 * Math.PI * this.frequency * t) * Math.exp(-t * 200) * 0.16
  }
}
