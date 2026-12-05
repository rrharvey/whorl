# `@rrharvey/whorl-slots`

A slot is a named piece of state — an open file, a user preference, a list of search results
— that the model sees alongside the message transcript, not as part of it. Where the
transcript only ever grows, a slot's contents can be set, added to, or removed. Each member
held in a slot is either an inline value, shown to the model as recorded, or a reference
that host-supplied code turns into text at the moment the slot is shown. The log records an
inline value in full. For a reference it records only a version id and a hash of the text,
so the host must keep every version it pins, or the step that read it cannot be rebuilt.
Instead of being added as a new message, a slot's current members are turned into text fresh
each turn and placed in their own block, so what the model sees always reflects the latest
state rather than accumulating a history of every past change. This package defines what a
slot declaration looks like, the fixed set of operations that can change one, and the code
that replays those operations into a slot's current state.
