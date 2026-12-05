---
name: reader-test
description: Read one Whorl docs page as a newcomer would, and report the words they would not know, the sentences they would reread, and whether they know what to do next.
argument-hint: [path to a docs page, such as docs/metrics.md]
---

# Reader test

Read `$ARGUMENTS` the way a newcomer would, and report where that reader gets stuck. The
report tells the author what to fix before the page ships. The voice rules the page
should meet are in `docs/writing.md`.

## Who the reader is

A working developer. They know TypeScript, HTTP and how to call a model provider's API.
They have never seen Whorl, and they landed on this page first, from a search. They read
the summary under the title, then skim the headings, then read the section they need.

## How to run it

1. Read the page with line numbers, and nothing else. Do not read the code, other pages
   or the glossary to fill gaps, because the reader has not. A link counts as help only
   if its text tells the reader what they will find.
2. Go through the page top to bottom and note:
   - **Unknown words.** Every term a working developer would not use in everyday speech,
     used before the page defines it or links it to `glossary.md`. Whorl's own words
     count, such as turn, step, slot, run and projection. So do field and option names
     the page uses before saying what they are.
   - **Hard sentences.** A sentence the reader would read twice. Flag it when it runs past
     about 25 words, leans on an idea from an earlier section without restating it, makes
     an option or a code value its subject, hides who acts, or hangs its point on a
     trailing "so ... that" clause.
   - **Missing reasons.** A rule with no reason beside it.
3. Answer three questions about the whole page:
   - After the summary alone, can the reader say what the page is for and when they
     would need it?
   - After the page, what would the reader do next, and does the page link it?
   - Which section would the reader skip, because it is for someone else?
4. Write the report.

## The report

Keep it under 400 words, in this shape:

```
Reader test: <page>

Verdict: ready | needs work

Unknown words
- line N: "<word>" (used before it is defined)

Hard sentences
- line N: "<first words of the sentence>..." (<why it is hard>)

Missing reasons
- line N: <the rule>

What the reader knows after the summary: <one sentence>
What the reader does next: <one sentence, and whether the page links it>
What the reader would skip: <section, or "nothing">

Top three fixes
1. ...
```

A page is ready when it has no unknown words, at most two hard sentences, and the
summary alone tells the reader what the page is for. List every finding with its line,
so the author can go straight to it. Report what a reader would trip on, never a matter
of taste.
