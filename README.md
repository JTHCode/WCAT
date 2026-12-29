# WCAT

WCAT runs a supervised editorial workflow on one trusted computer. The release lab serves a local copy of the draft as escaped text. It cannot update a public site. See the [development roadmap](ROADMAP.md).

## Start from a checkout

Install Git and Node.js 24 LTS. No npm installation, provider account or Obsidian plug-in is needed for manual work. Run these commands in the directory containing this README after checking out this revision.

```sh
node --version
node server.mjs --test
node server.mjs
```

Open <http://127.0.0.1:4387>. Keep the terminal running. The preview service needs port 4398. Stop with Ctrl+C. Both servers are loopback only, with no multi-user authentication. Do not forward these ports or run multiple copies against one database.

### Supervised smoke test

1. Create a fictional project with **Neither** selected. Add a brief, authorize it and submit a Markdown draft.
2. Open the task for review. Have a separate reviewer check it, enter notes and choose **Request changes**. Submit the revised draft, inspect the diff and record a passing review. WCAT cannot prove that two people used different identities on a shared desktop.
3. Choose **Open lab** before sign-off. Enter an intended outcome, positive weekly baseline, comparison period and follow-up date. Use today for a quick test. Approve the revision, then click **Publish**. Inspect the local page and verified status.
4. **Restore** returns the previous local page, initially blank. Publish the approved draft again. Optional simulated samples use distinct Sundays in chronological order. Two adjacent low weeks trigger investigation.
5. Restart the server, open the due task and record findings. Only the currently verified revision can complete lab follow-up. A changed editorial context requires a new review. Use **Request changes** and resubmit first.

## Coordinate a team assignment

1. Verify the project’s permitted client(s) using the instructions below. In the vault put approved references, dates and excerpts in **Sources.md**. Use fictional data for a first run.
2. In **Open conversation**, describe one outcome, for example “Help beginning gardeners select a pot with adequate drainage. Compare this page with our existing guidance.” Optionally paste a private working copy of the page. Choose **Plan assignment**. The Analyst supplies evidence. The Orchestrator compares it with the open backlog and produces a proposed brief or explains why to wait. **Consult** remains advisory.
3. Close the conversation and inspect the brief under **Needs you**. Choose **Authorize and run** to let WCAT draft and route work to a different permitted provider for independent review. The primary selection defaults to Codex when both are available. A single-provider project stops for human review. **Continue team** resumes an interrupted assignment with a fresh confirmation.
4. A reviewer can send a draft back to its author. Each batch permits up to three drafts and three reviews. An invalid verdict, unavailable provider or exhausted budget pauses the work. Inspect the last job and revision history before retrying. Sign-off and local release remain separate owner actions.

Public search is optional, off by default and limited to the Analyst during planning and the Reviewer during coordinated review. Queries may leave the project via the selected client. Leave search off when the inputs are sensitive. Check citations yourself. The harness provides a page copy, the latest draft, escaped lab preview HTML and basic Markdown diagnostics. It does not grant a shell, production access or a live browser. Functional website testing and production integration belong to Phase 4.

Role instructions are in Agents/. The Developer and Reviewer receive applicable guides from Skills/. Each role gets shared project knowledge and its own note (Strategist.md for the Orchestrator). Task outputs, including feedback and citations, are shared across providers on the assignment. SQLite retains revision history. Generated/Task-*.md and Generated/Draft-*.md are regenerated copies. Keep original material outside Generated.

### Offline team regression test

Stop WCAT and run `python3 -B test_team.py` on Linux with Node 24, Python 3 and Bubblewrap. The test launches disposable fictional clients and data, exercises both provider paths, and checks role separation, a wait decision, revision routing, retry limits and invalid reviews. It uses no real subscription or search service.

## Storage and upgrades

Stop the server and back up both WCAT-local.sqlite (including any sidecar files) and WCAT/Vaults together before upgrading. They live under %LOCALAPPDATA% on Windows and under the home directory on Linux unless LOCALAPPDATA is set. Keep these files private and outside Git. Open an individual numbered vault in Obsidian if desired. WCAT regenerates the Generated folder.

Startup recognizes legacy five-line profiles and preserves free-form text. Old unscoped project proposals must be resubmitted. Older unpublished approvals need fresh review. An already overwritten profile requires an earlier backup to recover. To roll back an upgrade, stop WCAT, save the current data separately and restore the matching code and backup together.

## Optional subscription clients

On Windows install WSL 2 with the Ubuntu distribution. Run the following setup inside Ubuntu. Native Linux uses the same setup directly. Run Node from the project root on Windows or Linux. Use a Linux filesystem for the client installations.

- Install Python 3 and Bubblewrap (Ubuntu packages python3 and bubblewrap). User namespaces must be available. Stop if sandbox checks fail.
- Install only the desired native Linux client from the [Codex CLI](https://developers.openai.com/codex/cli/) or [Claude Code](https://code.claude.com/docs/en/setup) instructions. The executable on PATH must be a standalone binary. A JavaScript launcher will not work inside the sandbox. Existing WCAT private installations are also recognized.
- Run `python3 isolate.py check Codex` or `python3 isolate.py check Claude` in the project root. These offline checks use fictional directories. Running without arguments checks both.
- Sign in using `codex login` with ChatGPT or `claude auth login --claudeai` with Claude Pro or Max in that Linux account. The clients must use their standard file-based credentials. Never paste tokens into chat or vaults. Refresh expired sessions through the official client.
- Check plan usage and disable extra usage, auto-reload and paid overages in account settings. **WCAT cannot independently verify remaining allowance or account billing switches.** Do not confirm if unsure. Each verification sends a small fictional prompt. Actual runs send project data to the selected provider.
- In an authorized project select **Verify Codex** or **Verify Claude**. Each check lasts one hour and is invalidated by instruction changes. Use **Run role** on a task. A second allowed provider can review a generated draft. Otherwise a person must inspect it and use **Owner review**. Framework approvals record a decision for manual implementation.

If a provider pauses, check the displayed reason, sandbox, sign-in and plan, then verify that provider again. No automatic paid fallback is configured.
