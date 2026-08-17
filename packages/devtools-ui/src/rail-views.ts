/**
 * The rail shows one view at a time over the selected event. Four of them are
 * folds — the world as it stood at that point — one is the event's own record,
 * and one steps back to the whole run the event belongs to.
 *
 * Which one opens depends on what was selected, since each kind of event is
 * usually clicked to answer a different question.
 */

export type RailView = 'context' | 'metrics' | 'open' | 'position' | 'details' | 'run'

export const RAIL_VIEWS: readonly RailView[] = [
  'context',
  'metrics',
  'open',
  'position',
  'details',
  'run',
]

/** What each view is folding, said in the same words on every panel. */
export const VIEW_SCOPE: Record<RailView, string> = {
  context: 'the messages the model had, as of this event',
  metrics: 'tokens, time and calls counted up to this event',
  open: 'started before this event, not finished by it',
  position: 'where this event sits on the path on screen',
  details: 'this event alone, as it was recorded',
  run: 'this whole run, not just up to here',
}

/**
 * The view that answers the question the event was most likely clicked to ask.
 * Assembling context or sending a request is about what the model saw; a
 * response is about what it cost; a split is about where you are.
 */
export function defaultView(type: string): RailView {
  switch (type) {
    case 'context.assembled':
    case 'model.request.started':
    case 'message.appended': {
      return 'context'
    }
    case 'model.response.completed':
    case 'model.response.failed': {
      return 'metrics'
    }
    // A run ending is a question about the run, not about the row: how it came
    // out, whether its context checked out, what it scored and what it cost.
    case 'run.completed': {
      return 'run'
    }
    case 'run.started':
    case 'step.started':
    case 'tool.call.requested':
    case 'tool.call.started': {
      return 'open'
    }
    case 'branch.created':
    case 'path.moved': {
      return 'position'
    }
    default: {
      return 'details'
    }
  }
}
