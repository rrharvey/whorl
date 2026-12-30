# 0083. A skill says who may call it, and a person calls one with a message

**Status:** accepted. Recorded on 2026-12-30, from the maintainer's request.

## Context

Only the model could load a skill. A user who knew which one they wanted could only ask in words and
hope. Some tasks, such as closing an account, should start only when a person chooses to. Chat apps
have a habit for this: `/fix-issue 123` calls a skill, and the rest of the line is its input.

## Decision

- Each skill has `calledBy`: `'model'`, `'person'` or `'both'`. The default is `'model'`.
- A message calls one skill, through `skill` on the send. The message's text is the skill's
  arguments.
- The model reads the skill in its tag, then the text after `ARGUMENTS:`, outside the tag.
- The client reads a typed slash command. The host takes only `skill` and `text`.
  `parseSkillCall` does the reading for a page.
- `listSkills` gives a client the name, description and argument hint of each skill a person may
  call. The host answers the same for a model-only skill and one that does not exist.
- The model is never told about a `'person'` skill before someone calls it.

## Consequences

- Upgrading changes nothing for existing agents, and shows their users nothing new.
- A called skill costs no extra model call. It counts as loaded, so its tools turn on.
- Calling a skill again sends only the new arguments.
- The log holds the exact text the model read. Clients get only the name.
- Whorl escapes a `<skill>` tag that a user or the model writes, so nobody can fake one.

## Options rejected

- **`'both'` as the default.** An upgrade would show every existing skill to an app's users.
- **The host reads `/name` from the text.** It cannot tell a command from a message that starts with
  a slash, and a button has no slash at all.
- **Arguments placed inside the skill's text.** The user's words would gain the host's authority,
  and each call would send the skill again.
- **Several skills on one message.** The arguments would belong to none of them.
- **Writing the call as if the model had made it.** The record would say the model chose a skill it
  did not.
