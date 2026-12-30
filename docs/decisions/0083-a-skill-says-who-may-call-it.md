# 0083. A skill says who may call it, and a person calls one with a message

**Status:** accepted. Recorded on 2026-12-30, from the maintainer's request.

## Context

Only the model could load a skill, when a description fit the task. A user who knew which one they
wanted could only ask in words and hope. Some tasks, such as closing an account, should start only
when a person chooses to. An app also had no way to learn which skills it could offer.

## Decision

- Each skill has `calledBy`: `'model'`, `'person'` or `'both'`. The default is `'model'`.
- A person calls a skill with a message, through `skills` on the send. Its text is saved on that
  message and goes ahead of their words.
- The model is never told about a `'person'` skill before someone calls it.
- `listSkills` gives a client the names and descriptions a person may call. The host answers the same
  for a model-only skill and one that does not exist.

## Consequences

- Upgrading changes nothing for existing agents, and shows their users nothing new.
- A called skill costs no extra model call. It counts as loaded, so its tools turn on and it takes a
  place under `skillLimit`.
- The log holds the exact text the model read. Clients get only the name.
- A message is kept or dropped whole, so a long message stays in view with its skill.
- Whorl escapes a `<skill>` tag that a user or the model writes, so nobody can fake a called skill.

## Options rejected

- **`'both'` as the default.** An upgrade would show every existing skill to an app's users.
- **Writing the call as if the model had made it.** The record would say the model chose a skill it
  did not, and some model services check who made a tool call.
- **Asking the model in words to load the skill.** It costs a model call, and the model may not do it.
- **Reading `/name` from the message text.** Apps differ on what a slash means, so the app reads it
  and passes `skills`.
- **Two yes or no fields.** They allow a skill that nobody can call.
