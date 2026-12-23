<div align="center">

# t3+ for T3 Code

Pixel-art bots, profiles, a dithered glow and usage widgets for the T3 Code desktop app.

<img src="media/home.gif" alt="t3+ new-thread page: glow behind a glass composer, usage widgets, bots in the sidebar" width="100%">

[Install](#install) · [Glow](#glow-and-glass) · [Sidebar](#sidebar) · [Usage](#usage) · [Progress](#progress) · [Settings](#settings) · [Walkthrough](#walkthrough)

</div>

## Install

You need macOS, the T3 Code desktop app and Node 22.2+. Copy this to your coding agent (Claude Code, Codex or T3 Code itself):

```text
Install t3+ for T3 Code on this Mac:
1. git clone https://github.com/arjundgupta/t3plus ~/.t3plus
2. sh ~/.t3plus/build.sh   (needs Node 22.2 or newer)
3. Load it every time T3 Code starts, and start its service:
   mkdir -p ~/Library/LaunchAgents && for job in autostart service; do sed "s#__HOME__#$HOME#g" ~/.t3plus/launchd/com.t3plus.$job.plist > ~/Library/LaunchAgents/com.t3plus.$job.plist && (launchctl bootout gui/$(id -u)/com.t3plus.$job 2>/dev/null; launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.t3plus.$job.plist); done
4. node ~/.t3plus/t3plus.mjs setup
   It says what else to do, if anything.
```

Settings are in T3 Code under Settings → t3+.

- **Update:** t3+ tells you when a new version is out. Run `git -C ~/.t3plus pull && sh ~/.t3plus/build.sh && node ~/.t3plus/t3plus.mjs on`. Coming from 0.24 or older on T3 Code 0.1.16-nightly.20261208.5927 or newer? Run steps 3 and 4 of the install again.
- **Turn off:** `node ~/.t3plus/t3plus.mjs off` (it loads again when T3 Code restarts)
- **Uninstall:** on T3 Code 0.1.16-nightly.20261208.5927 and newer, first choose View → Restore Bundled Frontend in T3 Code. Then run `node ~/.t3plus/t3plus.mjs off; for job in autostart service; do launchctl bootout gui/$(id -u)/com.t3plus.$job; rm ~/Library/LaunchAgents/com.t3plus.$job.plist; done; rm -rf ~/.t3plus`, and quit and reopen T3 Code.

### How it loads

It depends on your T3 Code version:

- **0.1.13 and older:** t3+ gets in through T3's debugger, which it opens for a moment at each launch.
- **0.1.16-nightly.20261208.5927 and newer:** T3 shows t3+'s copy of its own page, chosen in View → Use Custom Frontend… (`setup` does this). A small script in that page connects to t3+'s service, a background process on 127.0.0.1, which loads t3+ into the page. Only T3's page and t3+'s own commands get in: each needs a token kept in `~/.t3plus/state`. When T3 Code updates, t3+ builds its copy again and T3 reloads into it. If the app is replaced while T3 Code is still open, t3+ waits until T3 Code starts again. T3 is never restarted. t3+ keeps one copy, so with two T3 apps open at once (say two channels), it follows the newest one.
- **0.1.14 up to, but not including, 0.1.16-nightly.20261208.5927:** these can't load t3+. Update T3 Code.

**T3 Code closes right after it opens?** You have t3+ 0.23 or older with a newer T3 Code. Run `git -C ~/.t3plus pull && sh ~/.t3plus/build.sh`, then open T3 Code.

## Glow and glass

A dithered glow sits behind a glass composer. It uses your T3 theme color, or any color you pick.

<img src="media/glow-colors.gif" alt="The glow cycling through accent colors" width="100%">

Three pixel looks, plus a smooth one:

| Bayer | Grain | Spectrum |
|:---:|:---:|:---:|
| <img src="media/look-bayer.png" alt="Bayer look"> | <img src="media/look-grain.png" alt="Grain look"> | <img src="media/look-spectrum.png" alt="Spectrum look"> |

Or use your own image:

<img src="media/image-mode.png" alt="Image background behind the new-thread page" width="100%">

## Sidebar

<table>
<tr>
<th width="33%">Bots</th>
<th width="33%">Profiles</th>
<th width="33%">Status view</th>
</tr>
<tr valign="top">
<td><img src="media/sidebar-bots.gif" alt="Bots in the sidebar: animated faces, latest messages and a subagent strip" width="100%"></td>
<td><img src="media/profiles.gif" alt="Swiping between two profiles: the list slides and the sky changes color" width="100%"></td>
<td><img src="media/status.gif" alt="The Status view: threads grouped by status, with bots in status colors, sliding between profiles" width="100%"></td>
</tr>
<tr valign="top">
<td>

Every thread is a pixel-art bot with a face, a name and its latest message.

- **Moods:** eyes closed when idle, animated while working.
- **Subagents:** small faces under the bot. Finished ones dim.
- **Status badges:** a tile on each face. Off by default.
- **Looks:** pick a shape and color per bot.

</td>
<td>

Dots at the bottom of the sidebar. Each profile has its own projects and open thread.

- **Switch:** swipe with two fingers, click a dot, or press Ctrl+Shift+1–9.
- **Move a project:** drag it onto a dot, or right-click it.
- **Edit:** right-click a dot to rename it or set its icon and colors.

</td>
<td>

The button next to the dots groups threads into Needs you, Working, Done and Idle.

- **Complete:** shows threads T3's list hides, like approvals and failed runs.
- **Status colors:** orange needs you, red failed, yellow working, green done, blue idle. Off by default.
- **Swipe:** switches profiles here too.

</td>
</tr>
</table>

Five styles for bots you haven't customized:

| Classic | Sports | Space | Fruit | Blobs |
|:---:|:---:|:---:|:---:|:---:|
| <img src="media/style-classic.png" width="150" alt="Classic bots"> | <img src="media/style-sports.png" width="150" alt="Sports bots"> | <img src="media/style-space.png" width="150" alt="Space bots"> | <img src="media/style-fruit.png" width="150" alt="Fruit bots"> | <img src="media/style-blobs.gif" width="150" alt="Blobs bots, gently animated"> |

Blobs are always moving. They look around, blink and breathe.

## Usage

Under the new-thread composer: your Codex and Claude pools, a tokens-per-day heatmap and this month's spend. Hover for details.

<img src="media/widgets.gif" alt="Hovering the pool, usage and activity widgets" width="100%">

<table>
<tr>
<td width="260"><img src="media/details.png" alt="Thread details with the Claude pool and the thread's spend" width="260"></td>
<td>

Thread details show the provider's pool and what the thread has cost.

All data is read on your Mac, from T3's database, T3's local API and your Claude and Codex logs. The only network request t3+ makes is a daily check of this repo for a new release.

</td>
</tr>
</table>

## Progress

Long-running work the open thread is waiting on shows in a glass strip above its composer: a release script's steps, a build's percent, a test run's time, or the thread's subagents. Done turns green and leaves after a few seconds. A failure stays, with its reason, until you close it. Work that stops reporting goes gray.

<img src="media/progress.png" alt="The progress strip above the composer: iOS release dry run, step 4 of 6, Archive" width="100%">

Agents report work with `t3p`, a small helper in `~/.t3plus/t3p` with no dependencies. Put it on your PATH once: `ln -sf ~/.t3plus/t3p/t3p ~/.local/bin/t3p`.

- `t3p run <id> --title "Release dry run" --steps steps.json -- ./release.sh` runs a command and follows it, through a pseudo-terminal so tools still draw their bars. It moves to a step when a line matches that step's pattern (`[{ "name": "Archive", "expectSec": 720, "match": "ARCHIVE" }]`) or on a `::t3p step Archive` line, and reads the command's own `62%` or `[34/120]`. Output and exit code pass through unchanged.
- `t3p start`, `step`, `set`, `done` and `fail` report by hand, `t3p follow` reads a log file and `t3p watch` polls a status command.
- Outside a T3 thread it reports nothing, so a script that uses it still runs anywhere.
- For agents that prefer tools, `t3p/mcp-server.mjs` is an MCP server with `progress_start`, `progress_update` and `progress_finish`.

Agents only use it when told to. Add a rule like this to your global agent instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`), and give agents the MCP server in T3 Code's settings with the full path, `node /Users/you/.t3plus/t3p/mcp-server.mjs`:

```md
- When `t3p` is on the PATH and a shell command will likely take more than ~30 seconds
  (builds, test suites, deploys, uploads, long scripts), run it as
  `t3p run <short-id> --title "<what it is>" [--steps "A,B,C"] -- <command>` so it shows
  above the thread's composer in T3 Code. Output and exit code pass through unchanged.
- For work you track yourself rather than one command, use the progress MCP tools:
  progress_start, progress_update, progress_finish.
```

Subagents need nothing: t3+ reads them from T3. Each task is one small file in `~/.t3plus/progress`.

## Settings

Everything is in Settings → t3+, with previews.

<img src="media/settings.png" alt="The t3+ section in T3 Code's settings: the Applying bar and the background preview" width="100%">

- **Per profile and device:** the bar at the top picks what you're changing. Use for all makes a setting the same everywhere again.
- **Profiles only:** turns off everything else. Your other choices come back when you turn it off.
- **Bot colors:** a color picked for a bot goes on its project's icon in T3 too.
- **Settled search:** a search under Settled in the sidebar finds any settled thread, by title, project or what was said.
- **Changelog:** at the bottom. Click it to see what changed.

<img src="media/settings-features.png" alt="t3+ features in Settings: bot style, status colors with a preview, status badges, subagents" width="100%">

## Walkthrough

[![Watch the 50-second walkthrough](media/walkthrough-poster.png)](media/walkthrough.mp4)

## License

PolyForm Noncommercial 1.0.0. See [LICENSE](LICENSE).
