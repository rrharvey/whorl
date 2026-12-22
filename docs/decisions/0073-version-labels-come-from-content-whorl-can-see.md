# 0073. A version label comes from the content when Whorl can see it

**Status:** accepted. Recorded on 2026-12-22, for
[#118](https://github.com/rrharvey/whorl/issues/118).

## Context

The prompt, skills, price sheets, hooks, resolvers and guardrails each carry a version
the developer bumps by hand. After a forgotten bump, new runs carry the old label and
nothing reports it. A prompt with no version is always labeled `agent@1`, whatever it says.

The criteria for a fix:

- Doing nothing gives a correct label.
- A label the developer wrote is recorded exactly as written.
- Whorl never claims that code is unchanged when it cannot know.

## Decision

**Text and data get an automatic label.** The version becomes optional for the system
prompt, a skill and `staticPriceSheet`. Left out, it is the start of the content's hash,
such as `sha256:9f2c41d07ab3`. A skill's hash covers the text the model reads, so an
edited skill loads again by itself.

**The run summary carries the prompt's hash.** Experiments and scorers then see a changed
prompt even when its label is hand-written and stale.

**Code keeps its required version.** Hooks, resolvers and guardrails are functions, and
Whorl cannot see what a function calls.

**`whorl-dev` warns about a likely forgotten bump.** At start it compares each function's
source text, and a hand-labeled prompt's text, with what it last saw under that version.
A difference prints one line, once. The hashes sit in a small file beside the database.

## Consequences

- An unlabeled prompt changes from `agent@1` to a hash. Old records keep their label.
- A prompt built per user gets a label per user. Such a host should write its own.
- `load_skill` reads an unlabeled skill's text before it can say "already loaded".
- An edit to a helper that a hook calls gives no warning. Reformatting a hook gives a
  needless one.
- A hand-labeled skill or price sheet gets no warning. Leaving the version out is the fix.

## Options rejected

- **Warn when one version gives different results,** as the issue proposed. Hooks and
  guardrails see new input on every step, so their results differ when nothing changed.
- **Label code by hashing its source.** A changed helper would keep the old label, and a
  bundler could change the label with no edit.
- **Add the hash to hand-written labels.** It would change names that hosts already
  search and group by.
