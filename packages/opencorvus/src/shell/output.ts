import { StringDecoder } from "node:string_decoder"

/** Own each pipe's decoded text; live consumers can still observe the returned
 * chunks in arrival order without discarding the final stream identities. */
export class ShellOutputAccumulator {
  private readonly streams = {
    stdout: { decoder: new StringDecoder("utf8"), text: "" },
    stderr: { decoder: new StringDecoder("utf8"), text: "" },
  }
  private bytesValue = 0
  private ended = false

  append(stream: "stdout" | "stderr", chunk: Buffer): string {
    if (this.ended) throw new Error("Shell output accumulator is already ended")
    this.bytesValue += chunk.length
    const value = this.streams[stream]
    const text = value.decoder.write(chunk)
    value.text += text
    return text
  }

  end(): string {
    if (this.ended) return ""
    this.ended = true
    let tail = ""
    for (const value of [this.streams.stdout, this.streams.stderr]) {
      const text = value.decoder.end()
      value.text += text
      tail += text
    }
    return tail
  }

  get outputBytes() {
    return this.bytesValue
  }

  get result(): string {
    const stdout = this.streams.stdout.text
    const stderr = this.streams.stderr.text
    return stdout || stderr ? JSON.stringify({ stdout, stderr }, null, 2) : ""
  }
}
