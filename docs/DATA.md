# Data and contribution workflow

[Back to README](../README.md)

Paths in prose and commands are relative to the repository root.

## Data model

All data lives in [packages/catalogue/data/graph.json](../packages/catalogue/data/graph.json) as a single property graph:

- **Nodes** (`genre`, `artist`, `instrument`, `label`, `place`, `track`, `scene`, `event`, `festival`) with stable `type:slug` ids, optional `period` (`start`/`end`/`precision`/`estimated`/`estimateNote`), `family` lanes, descriptions, and editorial confidence in the overall entry.
- **Edges** with a type, optional `period`, `confidence` (`low`/`medium`/`high`), `note`, and source URLs. Lineage edge types (`influences`, `derived_from`, `subgenre_of`, `fusion_of`, `cross_pollination`, `revival_of`) carry an orientation so the JSON reads naturally in both directions (see `LINEAGE_ORIENTATION` in [packages/catalogue/src/types.ts](../packages/catalogue/src/types.ts)).
- Every node has at least two distinct HTTPS `sources` URLs. The detail panel links the selected node's sources and shows the website beside each link.

### Discovering instruments worldwide

Use the [MusicBrainz instrument list](https://musicbrainz.org/instruments) to find instrument
types and alternate names. Cross-check candidates with
[Musical Instrument Museums Online](https://mimo-international.com/MIMO/DEFAULT/instrument-families.aspx)
and [Grinnell’s collection](https://omeka-s.grinnell.edu/s/MusicalInstruments/page/about), which
helps identify instruments by region and cultural association. Use the individual museum,
archive, or heritage records to support the timeline anchor and each genre connection.

These catalogs do not measure how widely instruments are played. For candidate discovery,
[Wikimedia pageviews](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/)
could measure recent reader interest across language editions. MusicBrainz credits could
measure documented use in recordings. Both have coverage biases, so keep the signals
separate and select candidates across regions and instrument families. Do not use either
signal as a historical prominence curve.

### Music festivals

Festivals are searchable and open in the detail panel. A festival node represents
a festival institution or a standalone gathering. A History event can describe a
specific edition, performance, or turning point.

The [festival coverage register](./graph/evidence/festivals.md) lists entries,
dates, and source audits. The [festival editing guide](./GRAPH.md#music-festival-enrichment)
covers chronology, sourcing, and `festival_related` edges. The [node type reference](./GRAPH.md#node-types)
defines all nine entity types.

## Graph contribution workflow

See [docs/GRAPH.md](./GRAPH.md) for the full schema, validation rules, and an editing guide (also suitable as a prompt for LLM-assisted enrichment).

Graph changes follow one pipeline, with one owner per step:

| Step | Question | Skill | Agent |
|---|---|---|---|
| Research | What is missing? | — | `graph-researcher` (proposes a merge patch, edits nothing) |
| Edit | Apply the change and its coupled files | `graph-edit` | `graph-editor` (orchestrates the steps below) |
| Translate | Is every text in every locale overlay? | `graph-translate` | `graph-translator` |
| Validate | Is the data mechanically correct? | `graph-validate` | `graph-validator` (read-only) |
| Fact-check | Is each claim true and sourced? | `graph-fact-check` | `graph-fact-checker` (writes evidence) |
| Review | Is this change set ready to merge? | `graph-review` | `graph-reviewer` (read-only gate) |

Validation is deterministic: `pnpm validate:graph` runs the data and graph test suites (schema,
ids, edge directions, canonical JSON formatting, overlay coverage for every locale, evidence and
coverage-tracker bookkeeping). The [Graph quality](../.github/workflows/graph-quality.yml)
workflow runs it, plus a `review-status.json` freshness check, on every pull request touching graph data
or docs. The skills in [.agents/skills](../.agents/skills) bundle `lookup.mjs` (query `graph.json` by id,
name, or pending evidence) and `diff.mjs` (semantic diff of graph changes and overlays against a git ref).

Every graph entry needs a source-backed description of one to three sentences. For an artist,
start with their musical role and use a concrete detail such as a recording, instrument, or scene
to explain their place in the graph. When adding or revising a description, record which
source supports the new claims in the entry’s evidence note and update the French, German,
Italian, and Spanish overlays. Graph validation rejects blank or missing descriptions
and checks translation coverage.

### Issue-to-pull-request automation

Graph contributions can be submitted with the
[Graph contribution issue form](../.github/ISSUE_TEMPLATE/graph-contribution.yml). A maintainer
starts the cloud-agent workflow by applying the `graph:approved` issue label. The workflow launches
the `graph-editor` custom agent to verify and implement the proposal, then asks it to open a pull
request. The `graph:agent-started` label prevents the same issue from starting another task. Pull
requests still require CI and human review; the agent does not merge them.
The workflow also recognizes an existing Copilot bot assignment, including GitHub's `Copilot`
REST login, so retrying a run that failed after assignment does not start another task. It adds
the started label after either a verified new assignment or an already-started guard result.
Copilot cloud currently does not support the custom agent's web-search tool, so
the issue should include source links; the agent must leave out claims it cannot
independently verify with the tools and source material available to it.
New genres also need at least three sourced key-artist relationships; a genre's origin source
alone is not sufficient for a complete addition.
The agent does not render audio or artwork: a new genre is listed in `PENDING_GENRE_PREVIEWS`
([genrePreviews.ts](../packages/catalogue/src/genrePreviews.ts)), which hides its player until a maintainer renders
and reviews its preview locally with the preview pipeline. New instruments likewise wait for the
local artwork pipeline.
To keep runs cheap and short, the agent follows the "Cost and time budget" in the
[graph-edit skill](../.agents/skills/graph-edit/SKILL.md): it limits the change to the request,
uses one authoritative source per claim, avoids subagents for small changes, runs targeted tests
while iterating, and stops with a gap report instead of searching at length.
The [Copilot setup workflow](../.github/workflows/copilot-setup-steps.yml) installs Node.js 26
and the project dependencies for agent sessions running on GitHub Actions; it does not apply to
cloud sandbox sessions.

To enable this for the repository:

1. Enable GitHub Copilot cloud agent and Actions for the repository.
2. Create the `graph:approved` and `graph:agent-started` issue labels in repository settings.
3. Add a `COPILOT_AGENT_TOKEN` repository Actions secret containing a fine-grained personal access
   token with read access to metadata and read/write access to **Actions, Contents, Issues, and Pull
   requests** for this repository. The token must belong to an account with Copilot cloud agent
   access. Do not put it in the workflow or repository files.
4. Apply `graph:approved` to a graph contribution issue. The workflow records successful task starts
   with `graph:agent-started`; a failed run can be retried after correcting its cause.

### Source access and blocked tasks

Copilot's default firewall allows development dependencies, not arbitrary research websites.
Before starting a contribution, review its sources and add the specific trusted domains or
HTTPS paths under **Settings > Copilot > Internet access > Copilot in the cloud > Custom
allowlist**, keeping the firewall enabled. For the Soca example, these source paths are:

- `https://www.britannica.com/art/soca-music`
- `https://daily.redbullmusicacademy.com/2016/06/ras-shorty-i-the-soul-of-calypso/`

Additional artist sources and redirect destinations may need their own reviewed rules.
Allowlisting does not bypass a publisher's login, paywall or anti-bot restrictions: Britannica and
Smithsonian Magazine, for example, answer automated requests with a 403 "Just a moment…" challenge.
Keep `en.wikipedia.org` and `musicbrainz.org` allowlisted so the agent can discover real source URLs
through their APIs instead of guessing them; it prefers hosts the graph already cites.
See [GitHub's firewall documentation](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-the-firewall).

The [source access record](./graph/source-access.json) tracks the repository's custom allowlist,
historical firewall blocks, and maintainer decisions to keep sources blocked. The daily
workflow refreshes it from GitHub and commits only when its contents change. Domain rules cover
the listed host and its subdomains. Path-specific rules remain visible in the allowlist and
require the original warning to determine whether they cover a particular blocked request.

Apply `graph:source-denied` to a blocked-source issue to record a decision to keep the host
blocked, and record the reason on the issue. Removing the label reverses the decision on the
next sync. GitHub's Copilot settings govern live access, so narrow or remove overlapping
allowlist rules there if needed.

To enable live allowlist sync, set the repository Actions secret `COPILOT_FIREWALL_READ_TOKEN`
to a fine-grained token scoped to this repository with **Copilot agent settings: Read**.
If GitHub denies settings access, the workflow logs a warning, keeps its last allowlist, and
continues updating observed blocks and deny decisions from issues. Automatic closure resumes
when the workflow can read the live settings again.

The [Graph blocked sources workflow](../.github/workflows/graph-blocked-sources.yml) checks the
past seven days of completed Copilot Actions runs daily. It uses the Copilot-linked graph issue
to identify graph work, then checks the job logs, PR body, and Copilot comments for firewall
warnings. Each new hostname gets one issue labeled `graph:blocked-source` with a link to the
original warning. Each issue uses the `[Source]` title prefix. Open the warning for the exact address
and command, and check whether it is a source you want to allow.

If you approve a source, add the narrowest trusted rule in Copilot's internet access settings.
The workflow closes the issue as completed when a live domain rule covers its hostname.
Review and close path-specific approvals and decisions to keep a source blocked in GitHub.
Repeat blocks do not reopen closed issues. You can run the workflow from **Actions > Graph blocked
sources > Run workflow** with a specific Copilot Actions run ID to check an older run. If the
job logs have expired or are unavailable, the workflow can still read warnings preserved on the PR.

A green assignment workflow means Copilot was assigned, not that graph editing succeeded.
Check the agent session and PR for blocked-source warnings and completed validation.
If an existing PR is blocked, fix access and ask `@copilot` in that PR to continue the graph
workflow; rerunning the assignment workflow will not resume an already-started task.
Do not merge an empty or blocked PR.

The workflow uses the built-in Actions token only to read and label the triggering issue. The
separate agent token is only used to assign the issue to Copilot. This issue-assignment API is in
public preview; review
[GitHub's Copilot API guide](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api)
for current requirements before enabling the automation.

## Dataset scope and editorial caveats

The expanded starter dataset connects at least three key artists to every genre
and adds seven cited tracks. Artist pages document the people and groups;
genre pages are cited on artist-to-genre relationships. These are curated
representative examples, not exhaustive discographies or a popularity ranking.

The historical expansion adds **27 genre/era nodes**: seven Western classical
traditions (Medieval through minimalism), blues, eight jazz styles (early jazz,
swing, bebop, cool jazz, hard bop, modal jazz, free jazz, and fusion), and eleven
rock branches (rock and roll through grunge). Each has at least three cited
representative artists. Classical-era succession uses influence and qualified
continuity/derivation links, not subgenre claims; jazz fusion has
multiple parents. Blues, jazz harmony, and krautrock connect the new branches to
the original catalogue. Origins and era boundaries are approximate and overlapping,
not exact invention dates or popularity measurements. New nodes deliberately have
neutral bars rather than invented prominence histories.

The [connectivity register](./graph/evidence/disconnected-entries.md) explicitly
records sourced standalone events and unresolved track attributions. Stable IDs
are retained without inventing relationships; tests enforce this exact exception
set as well as the live-edge evidence tracker and generated review-status index.

Composer dates describe approximate creative/professional activity, not birth
years. Some new band periods span documented breaks and reunion appearances;
their descriptions identify this career-envelope limitation. They are not
claims of uninterrupted activity.

[graphLocale.ts](../packages/catalogue/src/graphLocale.ts) loads the canonical JSON and applies locale overlays. [graph.ts](../packages/catalogue/src/graph.ts) indexes a loaded graph and provides queries such as neighbors, traversal, and search. Validation, changelog generation, and published downloads also use the repository files.

[apps/web/src/graph/catalogue.test.ts](../apps/web/src/graph/catalogue.test.ts) enforces dataset integrity: unique ids, no dangling edge endpoints, known types only, sane periods, and no orphan nodes.

## Instrument artwork

See the [instrument artwork guide](./artwork/README.md) for briefs, drawing, validation, and review.
