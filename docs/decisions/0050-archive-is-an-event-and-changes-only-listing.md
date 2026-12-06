# 0050. Archive is an event, and it changes only listing

**Status:** accepted. Recorded on 2026-12-06, when archive and permanent delete came to
the dev tools in release 1.12.0.

## Context

A developer who runs an agent for weeks gathers a long list of conversations. Most are
done with, but some are worth keeping, such as a good test case to review later. Whorl
could delete a conversation, but a deletion is permanent and freezes the conversation.
Nothing let a person put a conversation out of sight and bring it back. Any chat app
built on Whorl wants the same thing.

## Decision

Archive is two conversation events, `conversation.archived` and
`conversation.unarchived`, with no payload. The fold sets `archived` on the tree from
whichever came last. `ConversationWriter.archive` and `unarchive` write them. Archive
changes only listing: the dev tools list leaves an archived conversation out unless
asked. It still takes messages and runs, and its messages still reach the model.

Whether a new message unarchives a conversation is the host's choice, so the writer never
does it alone. The dev tools unarchive on a new message, the way a mail app does.

Delete stays Whorl's existing mark and destroy, for a conversation nobody wants back.

## Consequences

- Archive is undone any time, and the log shows who archived what and when.
- The CLI and the web UI read the same answer off the log, with no second record to keep
  in step.
- The audit trail does not take the events, because hiding a conversation from a list
  changes nothing a person is accountable for.
- Listing an archived conversation needs the fold, so a listing that skips folding cannot
  tell. The dev tools listing folds every conversation.

## Options rejected

- **A hidden list kept by the browser.** It lives in one browser, the CLI cannot see it,
  and it is a record of state outside the log.
- **A fresh database.** It splits history across files, and old conversations need a file
  swap to look at.
- **Delete alone.** Old conversations are what a developer reviews and takes eval cases
  from, and a deletion cannot be undone.
- **A date window alone.** It shortens the list, but a conversation worth keeping still
  drops out as it ages.
