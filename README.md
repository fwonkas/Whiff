# Whiff

Whiff records your Rocket League matches, practice and replays while you play, and shows you how you play over time: results, per-match stats, replay analysis and the trends behind your wins and losses. It runs on your own PC, from the system tray, and keeps everything there.

It reads the game's official [Stats API](https://www.rocketleague.com/developer/stats-api), the same data feed streaming overlays use. It doesn't change the game or read its memory.

> Whiff is built with AI: it's written almost entirely by Claude (Anthropic's AI model) from one player's requests and feedback, which is to say it's vibe coded. Expect rough edges, and please report them.
>
> Not affiliated with or endorsed by Psyonix or Epic Games. Rocket League is a trademark of Psyonix.

## What you get

- **Every match recorded:** score, goals, assists, saves, shots, touches and your share of them, with whether you played solo or with known teammates. Ranked, tournaments, private matches and the extra modes; casual matches only if you want them.
- **Sessions:** your matches, newest first, with filters for mode, teammates, result, replay status and dates, and cards that sum up what's listed (win rate, MVP share, close games, per-match averages, numbers from your replays).
- **Match pages:** the goal timeline, a top-down map of every touch, the scoreboard and, from the saved replay, boost, positioning, 50/50s, races to the ball and moments worth reviewing. A **Watch** button jumps the game straight to any moment.
- **Practice:** freeplay and training sessions are recorded too. The Practice page lists your freeplay by day (time played, game speed, touches, touches per minute, aerial share, hit speed, goals and tags; freeplay under 5 minutes, mostly while queueing, is hidden unless you ask for it), beside cards for the last 14 days (freeplay each day, with that day's wins and losses), each of the last 12 weeks (freeplay beside win rate), warming up (play sessions that began with a freeplay session of 5+ minutes against those that didn't, on results; the cards count only freeplay of 5+ minutes unless short sessions are shown). The cards compare with ranked 1s, 2s and 3s only, unless Settings → Game & replays → "Compare practice with all matches" is on, and touches per minute over time.
- **Teammates:** everyone who's been on your team, with how many matches you've played together, your record and win rate with them (against your overall) and when you last played. Star a player to make them a known teammate. Each player has a page with your record together by mode, your averages with and without them, theirs with you, tags, Markdown notes and your matches together.
- **Trends:** what goes with winning. "What stands out in wins" compares each stat (from the game and from replay analysis) in your wins against your losses, biggest differences first, and says how sure that is ("Likely real", "Maybe", "Could be chance"); scoreboard stats like goals sit apart. "Over time" plots any stat per match with a running average, and "Splits" shows win rate, score and touch share solo or with teammates, by match of the night, time of day, after a win or a loss and by weekday. For 2s unless you pick other modes (several count together; Settings → General → Trends sets the default), ranked unless "All matches".
- **Replays:** reminders before an unsaved replay drops out of the game's Match History, and a button that plays your saved replays through the game, one after another, to fill in what live play doesn't show.
- **ballchasing.com (optional):** upload your replays automatically, and get back replays you uploaded but didn't save.

## Requirements

- Windows 10 or 11.
- Rocket League, from Epic Games or Steam.

## Install

1. Download `Whiff-Setup-<version>.exe` from the [latest release](https://github.com/fwonkas/Whiff/releases/latest).
2. Run it. It installs for your Windows user only and needs no administrator rights. Windows may warn that it doesn't recognize the app (the installer isn't code-signed): choose **More info**, then **Run anyway**.
3. Whiff opens its dashboard the first time it starts. After that it starts in the system tray (the area by the clock; it may be under the **^** arrow), including when you sign in to Windows. Settings → General can turn off starting at sign-in, open the dashboard every time, and take you to the Windows setting that keeps the icon on the taskbar.

## First run

1. **Turn on the Stats API.** It's off in the game by default. Whiff finds Rocket League and offers to turn it on; say yes, and allow the Windows permission prompt (the game's settings are in a protected folder). If Rocket League was running, restart it. A game update can turn it off again; Whiff notices and offers again.
2. **Play.** Start a match or some freeplay. Whiff recognizes you from your first match and asks once, in the dashboard, to confirm it picked the right player.
3. **Open the dashboard:** click the tray icon (it opens by itself the first time). Closing the window keeps Whiff running in the tray. The dashboard keeps itself up to date (new matches, saved and analyzed replays, uploads), so there's no need to refresh it.

The tray icon turns gray while recording is paused and gets an orange badge when an update is ready; hover over it for what Whiff is doing. Settings → General → Tray icon switches it to all white or all black, to suit your taskbar. Right-click it for the menu: launch Rocket League, open the dashboard, pause recording, replays, settings, updates and quit.

## Using it

### Sessions and matches

**Sessions** lists everything you've played. The chips above it filter by mode (1s, 2s, 3s or an extra mode), teammates, result, replay status, dates and stars; the filters are in the page address, so a bookmark keeps them. The cards beside the list describe exactly what's listed.

Star a match to keep it handy: the star at the start of its row, or beside the title on its page. The ★ chip lists only starred matches (with how many there are). Stars stay when matches are re-imported.

Tag matches on their page: type a tag under the title and press Enter (tags you've used before are suggested), and remove one with its ×. Matches with a known teammate (starred on Teammates) are tagged with their name by themselves, shown with a person icon. Tags show in the list (when it gets narrow, Touch share, Touches and Stats make way for them first; on a phone they take a line of their own), and the tag chip lists the matches with one tag. A match's page also has notes: Add notes, or Edit, and write in Markdown (**bold**, lists, links); Ctrl+Enter saves. Tags and notes stay when matches are re-imported.

Click a match for its page. A match you left before it ended shows as **Left early**, unless all your teammates had already left: then it counts as the loss (or win) its score shows. If the result was settled for another reason, **Count it as a loss** (or win) on its page does the same. In **Replay review**, **Watch** opens the match's replay in the game, and each goal or moment has its own Watch button that jumps there a few seconds before. While watching, `Ctrl+Alt+R` goes back to where the last jump started.

While you're in freeplay or a training pack, the indicator at the top right shows how long you've played it, without time in the pause menu (the same time Practice counts).

**Teammates** lists your known teammates and anyone you've played with at least twice; **Everyone** adds the rest, and the search box finds anyone by name. The star makes a player a known teammate: their matches count as "With teammates" and get their name as a tag. A player's name opens their page, and so does a teammate's name on a match's scoreboard. There you can give a known teammate your own name for them, tag the player and keep notes (Markdown, like a match's).

### Saving replays

The game keeps your last 20 matches in **Match History**, and a replay can only be saved from there (in the game: Match History → choose the match → Save Replay). Saved replays give Whiff the most to work with. When a match you recorded is about to drop out of Match History unsaved, Whiff warns you: by default 5 matches before, then again just before it's gone (Settings → Notifications sets how early). Sessions' **Any replay** filter shows the matches that need attention.

Windows' focus settings can hide notifications while you play. To always see them, add Whiff under Windows Settings → System → Notifications → Set priority notifications.

### Playing saved replays

Live play only reports your own team's cars, and nothing at all for a match you didn't record. Playing a saved replay through the game fills that in: every player's data for recorded matches, and a whole new match for ones that weren't recorded.

Use **Play N** in the dashboard's header (it shows how many are left) or the tray's **Replays** menu. **Play new matches** plays only replays of matches Whiff didn't record; **Play all** plays the rest too, at double speed. It stops when you start a match or freeplay. Tick **Quit Rocket League when done** to close the game when the last one finishes, so you can start it and walk away.

### Keyboard shortcuts

They work while the game is in front. Change them in Settings → Shortcuts.

| Shortcut | What it does |
| --- | --- |
| `Ctrl+Alt+D` | Open the dashboard |
| `Ctrl+Alt+P` | Pause or resume recording |
| `Ctrl+Alt+B` | Start or stop playing saved replays |
| `Ctrl+Alt+R` | Go back to where the last replay jump started |
| `Ctrl+Alt+S` | Star the match whose replay is playing in the game (again to unstar it); Settings → Notifications → Stars turns its notification off |

## Settings

Open them from the gear in the dashboard's header, or **Settings…** in the tray menu. They save as you change them.

| Tab | What's there |
| --- | --- |
| General | Theme, the tray icon (Default, White or Black), start at sign-in, opening the dashboard at start, keeping the tray icon on the taskbar, what the Sessions link opens with |
| Player | Your player ID (found for you); known teammates are starred on the Teammates tab |
| Game & replays | Your replays at a glance, playing them, replay review lead time, whether to keep casual matches, your practice speed, the replays folder |
| Shortcuts | The keyboard shortcuts |
| Notifications | Which notifications show, and how early the Match History warning comes |
| Ballchasing | Your ballchasing.com API key and upload rules, and getting back replays you didn't save |
| Whiff service | Sync with your own Whiff service: its address and a token, test connection, sync now, and where the sync is |
| Data & network | The data folder, the port, and opening the dashboard from other devices |
| Advanced | The settings file and log, and pages still being built |

### Where things are kept

| What | Where |
| --- | --- |
| Settings | `%APPDATA%\Whiff\whiff.config.json` |
| Log | `%APPDATA%\Whiff\logs\collector.log` |
| Your data: the database and raw recordings | `%LOCALAPPDATA%\Whiff` (change it under Data & network) |

The raw recordings are everything the game sent, and the database is rebuilt from them, so they're the part to back up. Keep the data folder out of OneDrive or other sync folders: syncing a database while it's in use can damage it.

### On your phone

The dashboard is a web page, served by Whiff on your PC at `http://localhost:49200`. To open it from your phone or another computer on the same network, turn on network access under Settings → Data & network, which then lists the addresses to use. Anyone on your network can then see your stats and send replay commands to the game, so leave it off on networks you don't trust.

### Whiff service (optional)

If you run a Whiff service (the self-hosted server), Settings → Whiff service connects this app to it: paste its address and a token made on the service's Devices page, then **Test connection**. Whiff sends your matches there, and your notes, tags, stars, known teammates and training packs follow you both ways: change one here or in the browser and the other side has it within a minute. If you change the same thing in both places, the later edit wins and the other is kept in the field's history. The first time, everything on this PC goes up, which can take a while; the page shows how far it is. If the service can't be reached, Whiff keeps your edits and sends them when it can. Finished raw recordings are also backed up to the service, in the background (switch it off in the same tab): the PC keeps its own copies, and the service's copy is for restoring if you lose them. Replays stay on this PC unless you ask otherwise: tick **Keep replay on server** on a match (under Replay review) to send that one, or turn on **Send all my saved replays to the service** in the same tab (off by default, since replay files are large). Unticking a match removes the service's copy after you confirm; the PC's file isn't touched. If the file is no longer on this PC, the service can fetch it from ballchasing for you: save your ballchasing API key on the service’s Devices page (it’s stored encrypted and used only for downloads). Deleting a match is still done here.

On the service itself, a match page has **Share this match**: make a link (it can expire in 7 or 30 days, or work until you turn it off) and send it to anyone. They see the score, goals, touch map, the scoreboard with player names and the replay analysis (positioning, boost, challenges), without signing in. They don't see your notes, tags, other matches or anyone's Epic ID on the page. Turn a link off and it stops working at once.

Tick **Let them watch the replay in Whiff** and the page also gets Watch and Jump to buttons (the goals and your moments to review). They open the replay in the Whiff app on the viewer's PC: Whiff asks first, downloads the replay file through the link into their replays folder and opens it in Rocket League at that moment. They need Whiff and the game; without Whiff the buttons do nothing. You need to have kept the replay on the service. Note that the replay file contains every player's Epic ID, so anyone who watches it in Whiff gets them.

### Running the service

The service is the same dashboard plus accounts, sync and share links, in one process. Its data (one folder per user, plus `server.db`) lives in one folder, so back that up.

**Docker**

```
docker compose up -d --build
docker compose exec -it whiff npm run server:user -- add <name> --admin
```

Then open `http://<host>:49300`, sign in, and make a device token on the Devices page for each desktop app. The data is in the `whiff-data` volume (`/data`). Behind an HTTPS reverse proxy, set `WHIFF_TRUST_PROXY=1` in `compose.yaml` so the login cookie is marked Secure and the proxy's client address is used for rate limits. The Dockerfile has not been built on a machine with Docker yet (the build steps were run by hand).

**Where recordings and replays go:** by default inside each user's folder in the data folder. Set `WHIFF_STORAGE_DIR` to keep them elsewhere (a bigger or network disk): recordings go in `<folder>/recordings/<user>/` and replays in `<folder>/replays/<user>/`, while the databases and keys stay in the data folder. The folder must exist and be writable by the service. Existing files aren't moved when you turn this on: move each user's `recordings/` and `replays/` over yourself, with the service stopped. (YunoHost asks for the folder at install; it has no default, since it depends on your setup.)

**Where recordings and replays go:** by default inside each user's folder in the data folder. Set `WHIFF_STORAGE_DIR` to keep them elsewhere (a bigger or network disk): recordings go in `<folder>/recordings/<user>/` and replays in `<folder>/replays/<user>/`, while the databases and keys stay in the data folder. The folder must exist and be writable by the service. Existing files aren't moved when you turn this on: move each user's `recordings/` and `replays/` over yourself, with the service stopped. (YunoHost asks for the folder at install; it has no default, since it depends on your setup.)

**From source:** `npm run build`, then `WHIFF_DATA_DIR=<folder> npm run server` and `npm run server:user -- add <name> --admin`. Settings come from `WHIFF_DATA_DIR`, `WHIFF_STORAGE_DIR`, `WHIFF_STORAGE_DIR`, `PORT` (49300), `HOST` (127.0.0.1), `WHIFF_WEB_ROOT`, `WHIFF_TRUST_PROXY`, `WHIFF_SSO_HEADER` and `WHIFF_SSO_ADMIN`.

**YunoHost:** `packaging/yunohost/` is a package for it (not tried on a real YunoHost yet). It needs a domain or subdomain of its own. The dashboard is behind YunoHost's login, and "Sign in with your YunoHost account" on the service's login page signs you in to an account of the same name, made the first time (the admin chosen at install becomes the service's admin; everyone else is a normal user). The desktop app's sync, the API, share links and the files they load are reachable without YunoHost's login, because the service checks tokens and links itself.

### ballchasing.com

With an API key from [ballchasing.com/upload](https://ballchasing.com/upload) (Settings → Ballchasing), Whiff uploads your saved replays, one a minute, newest first, without sending one twice, and titles each one on ballchasing by its playlist and start time ("Ranked Doubles 2026-11-14 20:13") instead of the name you typed when saving it. By default ranked and tournament matches upload as **public**, private matches as private and casual matches not at all; change that, or add a ballchasing group, per kind of match. A match Whiff didn't record counts as ranked until playing its replay through shows otherwise. With the key, Whiff can also download replays you uploaded but didn't save in the game.

## Updating

Whiff checks for updates when it starts and every few hours, and downloads a new version in the background. When one is ready, the tray icon gets an orange badge: choose **Install update and restart** in the tray menu, or it installs the next time you quit Whiff. **Check for updates** in the tray menu checks now and, if there's a new version, downloads it, installs it and restarts Whiff. The About page shows **Update available** next to the version once one is found; clicking it does the same. You can also install a newer `Whiff-Setup-<version>.exe` over the old one. Your settings and data stay.

## Uninstalling

Windows Settings → Apps → Installed apps → Whiff → Uninstall. Your settings and data stay in the folders above; delete those too to remove everything.

## Troubleshooting

- **"Game not running" while it is:** the Stats API is probably off (often after a game update). Choose **Turn on Rocket League's Stats API…** in the tray menu, then restart the game.
- **"Port 49200 is already in use":** another copy of Whiff, or something else, is using the port. Quit it, or change the port under Settings → Data & network.
- **A match is missing:** casual matches aren't kept unless you turn that on (Settings → Game & replays). A match nobody touched the ball in isn't kept either.
- **Something else:** the log (Settings → Advanced) usually says what happened.

## License and source

MIT. The source is at [github.com/fwonkas/Whiff](https://github.com/fwonkas/Whiff). To build or change Whiff, start with [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
