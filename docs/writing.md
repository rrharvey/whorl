# How to write Whorl's docs

This guide is for anyone writing a page, a README, a code comment or a commit message
for Whorl. It sets six targets for the voice, and shows one short example for each kind
of page. The [user guide](./user-guide.md) is the model to read before you start.

The checks do the mechanical part for you. `pnpm docs:check` fails on a broken link, a
name the code lacks, an example that does not compile, phrases that tell history, and
the two banned words. It warns on semicolons in prose, em-dash asides and
`rather than`. Run it with `--warnings` to see each one. So this guide spends its words
on what a check cannot judge: whether a reader who knows nothing about Whorl can follow
the page.

Picture the reader as a working developer who has never seen Whorl. They landed on your
page from a search, and they want to get something done. Every target below serves that
reader. If a sentence would make them stop and reread, rewrite it.

Each page opens with a summary of 200 to 250 words under the title, with no heading of
its own. Keep the page under 3,000 words, and split it when it grows past that. A page
says what the code does today. The full reasons and the options that lost go in a
decision record in `docs/decisions/`. Open questions go in GitHub issues.

## The six targets

**Lead with the reader's goal.** Open with what the thing does for the reader and when
to use it. Then say how it works.

**Open with something the reader already knows.** The first paragraph describes a problem
or a situation in plain words, with no Whorl term the page has not explained. Never open with
who should read the page, which page comes before it, or a list of parts the reader has not
met. A glossary link does not count as an explanation. The five pages of the
[reading path](./start-here.md#the-reading-path) go further: the whole page is for someone
new. Put how to extend Whorl, internal class names and edge cases on another page, and link
it at the end.

**Name who acts.** The subject of a sentence is the class, package, person or reader
that does the thing. "The `LogWriter` assigns `seq` numbers," never "seq assignment
happens in one place." An option or a code value is never the subject: "With `run`, the
value is cleared when the turn ends."

**Define every term.** Link a Whorl word to the [glossary](./glossary.md) the first time
a page uses it, even a common one such as turn or step. Replace any other term of art
with plain English. "Projection" is the one word the docs teach on purpose, with the git
working tree as its analogy.

**Put the reason beside the rule.** Each rule gets one sentence of why, right next to
it. A reader who knows why can handle the case the rule did not foresee.

**Write like a colleague at a whiteboard.** Short sentences, normal word order, verbs
over nouns. "Validates," never "performs validation." Say each fact in full, because a
reader may land in the middle of the page.

## One example per kind of page

**A concept page** explains how a part of Whorl works, such as
[how a turn runs](./how-a-turn-runs.md).

> A turn is what happens between a user sending one message and the agent finishing its
> answer. The user's message goes on the conversation stream, and it reaches the disk
> before anything else happens.

**A guide** walks the reader through a task, such as the
[user guide](./user-guide.md).

> **How long the value lasts: `scope`**
>
> - `conversation`: the value stays until a hook or tool changes it. Use it for things
>   like a user's settings.
> - `run`: the value is cleared when the turn ends. Use it for anything that goes stale.

**A reference page** is for lookup, such as [event types](./event-types.md). Use tables
there, and keep each cell to a phrase. Anything that needs two sentences becomes a short
heading with bullets under it.

**A decision record** says what was decided and why, in four parts: context, decision,
consequences and the options rejected. State the decision in plain past tense with the
reason flat, as in [record 0039](./decisions/0039-cost-is-derived-from-tokens.md).

> Events record token counts and never dollars. Prices change, and nobody may fix a
> stored event.

## Words to avoid

- Two words are banned, and the check fails on them. Say records hold stand-in ids, and
  only the host maps one to a person. Say the new writer takes over and the old
  writer's next write is rejected.
- Never say what the law requires. Say what the system does, and that a question
  "needs legal review, not an engineering decision."
- Code comments stand alone. Explain the fact right there, and never send the reader to
  a docs page to understand it.
