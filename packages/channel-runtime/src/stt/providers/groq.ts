import { OpenAICompatibleSTTProvider } from "./openai-whisper"

export class GroqProvider extends OpenAICompatibleSTTProvider {
  constructor(opts: { apiKey?: string; model?: string; baseURL?: string }) {
    super({ ...opts, name: "groq", errorLabel: "Groq" })
  }
}
