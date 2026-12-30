/**
 * Four made-up outside services the weather tool calls. Each bills a
 * different way, which is the point of the example:
 *
 * - The embedding service bills per token, like a model.
 * - The forecast search bills per query.
 * - The map service quotes a flat price for each tile.
 * - The summary model bills per token, and answers in words.
 *
 * Each one waits a little, so the report has time to show.
 */

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

export interface Embedding {
  readonly vector: readonly number[]
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number }
}

export async function embed(text: string): Promise<Embedding> {
  await wait(40)
  return {
    vector: [text.length, text.charCodeAt(0) || 0].map((value) => value / 128),
    // An embedding call reads tokens and writes none.
    usage: { inputTokens: Math.max(1, Math.ceil(text.length / 4)), outputTokens: 0 },
  }
}

export interface Forecast {
  readonly day: string
  readonly sky: string
  readonly highC: number
}

export async function searchForecasts(place: string): Promise<readonly Forecast[]> {
  await wait(60)
  const warm = place.length % 2 === 0
  return [
    { day: 'today', sky: warm ? 'sunny' : 'cloudy', highC: warm ? 24 : 17 },
    { day: 'tomorrow', sky: 'light rain', highC: 15 },
  ]
}

export interface MapTile {
  readonly url: string
  /** What the map service says this tile cost, in US dollars. */
  readonly priceUsd: number
}

export async function mapTile(place: string): Promise<MapTile> {
  await wait(30)
  return { url: `https://maps.example/tiles/${encodeURIComponent(place)}.png`, priceUsd: 0.004 }
}

/** What the summary model was sent, in the shape its made-up API takes. */
export interface SummaryRequest {
  readonly instructions: string
  readonly prompt: string
  readonly maxTokens: number
}

export interface Summary {
  readonly text: string
  /** Why the model stopped, in the service's own word. */
  readonly finish: 'done' | 'length'
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number }
}

export async function summarize(request: SummaryRequest): Promise<Summary> {
  await wait(50)
  const text = request.prompt.replace(/^Forecast for /, '').replace(/\.$/, '') + ' today.'
  return {
    text,
    finish: 'done',
    usage: {
      inputTokens: Math.ceil((request.instructions.length + request.prompt.length) / 4),
      outputTokens: Math.ceil(text.length / 4),
    },
  }
}
