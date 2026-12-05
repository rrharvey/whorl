# Caching the front of the request

Providers charge less for the front of a request when it matches the front of the
previous one. The default assembly policy, `whorl/default`, decides where that stable
front ends on each step and marks it. Each provider's renderer turns the marks into
that provider's own cache markings. The policy names the positions because only the
code that laid out the request knows which part will stay the same.

The answer depends on two things. The first is where the slot block sits. The second is
whether the policy trimmed any old turns this step. With the slot block after the
conversation and nothing trimmed, the next request is this one with new messages on the
end. So the mark goes on the last message, and only the slot block is sent at full
price. With the slot block in front, the policy marks the end of the slot block too. It
bets the slots hold still, which they usually do. When they change, the conversation is
cached again, and on Anthropic a cache write costs a quarter more than plain input.

Trimming moves the mark back to the system prompt, because trimming rewrites the front
of the conversation. A result that a tool asked to keep does not change this. The
policy still drops the turns around it, and that is what moves the mark.

The policy uses at most two marks. Anthropic accepts four. This page assumes
[`default-assembly-policy.md`](./default-assembly-policy.md), which covers the regions
and the trimming rules.

## Where the mark goes

Providers cache the unchanged front of a payload, so requests that share a long prefix
cost less. The policy marks **the end of the stable prefix**, the longest front of the
payload that the next step should render identically. The renderer writes the provider's
cache marking at each marked block. The policy only names the positions, because only the
policy that laid out the payload knows what is stable.

Two things decide where the prefix ends: where the slots went, and whether anything was
dropped this step. With `slotBlockPosition: after` and nothing dropped, the next
step's payload is this one with new nodes on the end, so everything through the last
transcript block is stable, and the cut goes there. The slot block after it is the only
part sent at full price. Dropping anything moves the cut to the system prompt, because
eviction rewrites the front of the transcript, which is exactly what the prefix was made
of.

With the block in front, the policy marks two places: the end of the slot block and the
last transcript block. The policy bets that the slots hold still, because slot content
usually changes far less often than the transcript grows. When the bet holds, the
provider reads the whole payload through the transcript from its cache. When the slots
changed, the transcript part misses, and the provider writes it to the cache again. The
marker on the slot block still lets it find the system prompt. On Anthropic a cache write
costs a quarter more than plain input, so a host whose slots change on most steps should
keep `after`. Eviction leaves only the slot block marked, because the transcript behind it
is not stable.

An agent can split its slots. Each slot may declare a `position` of its own, so the slots
that hold still go in front and the ones that change go after. The policy marks the slot
block in front and the last transcript block, as above, and never the block after. A
change to a slot after the transcript then costs only that block, and a step whose front
slots held still reads everything else from the cache.

We considered marking the transcript only when the slots matched the previous step, and
did not build it. A run starts with no record of the previous turn's slots, so the check
would fail on the first step of every turn. A rule that reads only this step's layout also
lets a rebuild place the markers without another turn's record.

A slot block with no members renders nothing, so the payload has the same shape under
either setting and gets the same marker. Anthropic accepts up to four markings per
request, and this policy uses at most two.

What moves the cut is whether anything was dropped, never how much room was left. The
tempting rule, "the stable part is whatever eviction cannot reach," cannot be made true:
eviction is oldest-first, so the unreachable nodes are the newest ones, at the end, and a
prefix made of those is not a prefix. A step can even be over budget having dropped
nothing, when everything left on the path is pinned.

The cut lands on the last transcript block that came from a node, because the record
names the position by node id. A synthesized tool result is a block with no node behind
it, so the cut goes in front of it. When there is nothing stable to name, a run with no
system prompt or slot block in front on a step where the cut fell back, the record
carries no `cacheBreakpoint`.
