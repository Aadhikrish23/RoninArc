# RoninArc product document

Version 3.0.0 (December 2026). Status: early beta, shared with invited testers.

## What it is

RoninArc is a personal game library and backlog tracker for Windows PC gamers, with an Android companion app and an AI assistant you talk to in plain language.

It brings every game you own into one place, whatever store it came from. You track what you're playing, what's next and what you finished, and you can rate, review, take notes and make collections. It launches installed games and records how long you play.

## Who it's for

- **PC gamers with games spread over Steam, Epic and other launchers.** They have a backlog they've lost track of and want one place to see it, without keeping a spreadsheet.
- **People who like talking to their tools.** They'd rather say "I finished Celeste, 9/10" than click through forms.
- **Beta testers (now):** friends of the developer trying it in daily use and reporting problems.

## The problem

- Owned games are scattered across launchers, each with its own library and no shared view.
- Backlogs grow without anyone noticing what's started, paused or abandoned.
- Generic tracking sites need everything typed in by hand, don't know what you own, and can't launch anything.

## Principles

- **Offline-first.** The library, ratings, reviews, notes, collections, dashboard and game launching all work with no internet. Data lives on the user's own PC.
- **The assistant acts.** It changes the library, not just chats. It checks its plan against what the user actually said, so it doesn't change things nobody asked for.
- **Your real library.** Import what you own from Steam and Epic, and launch installed games from RoninArc.
- **Honest beta.** Problems are easy to report, and nothing secret goes into a report.
- **No keys on users' machines.** API keys stay in keygate. Each install gets its own limited token.

## Features by platform

### Windows desktop app (main product)

- **Account:**
  - Sign-up needs internet: it creates the PC account and the cloud account together (same id, email and password), and the email is unique everywhere. Sign-up asks for a name (shown in the app, doesn't have to be unique), an email and a password, with "Remember me". After that the app works offline. Forgot password and change password need internet.
  - A PC account made before email sign-in (no email) still signs in with its old name and is asked once to add an email (password-confirmed); Settings keeps offering it until it's added.
  - Change password, sign out everywhere, delete the account.
- **Library:**
  - Search IGDB and add games.
  - Statuses: Plan to Play, Playing, Paused, Completed, Dropped.
  - Filters and sorting.
  - A game page with summary, screenshots, genres, critic and community scores, and time to beat.
- **Ratings and reviews:** 1–10 with optional text, one per game.
- **Notes:** any number per game.
- **Collections:** create, rename, delete, add and remove games.
- **Home:** only the games installed on this PC.
- **Dashboard:** continue playing, backlog progress, and playtime browsable by week and day.
- **Recommendations:**
  - "Play next" from the backlog (Plan to Play, Paused, or Playing untouched for 30 days; never games with no status).
  - "Discover" picks from IGDB linked to what you play: the same series, studio or style.
  - Each pick says why. "Not interested" brings in the next one.
- **Steam and Epic:**
  - Sign in once to import the whole owned library, and resync whenever.
  - Installed games are found on the PC and can be launched.
  - Steam's Web API leaves out free games, demos and playtests, so the desktop app also reads the owned list from the signed-in Steam store when it can.
  - Owned games that aren't installed get an "Open in Steam/Epic" button.
- **Launching and play time:** launch from an exe or through Steam/Epic. The session ends when the game's own process closes.
- **AI assistant** (floating button and full page). It understands requests like these:
  - "add elden ring"
  - "I finished celeste, 9/10"
  - "make a soulslike collection and put ds3 in it"
  - "create a God of War collection with all my God of War games"
  - "add the Batman Arkham games, make a Batman collection and put them in it" (if one game is unclear, it does the rest and asks only about that one)
  - "what should I play tonight? I've got 2 hours"
  - "launch hades"
  - "undo that"

  It also answers general game questions.
- **Cloud sync and the phone:**
  - There is nothing to turn on. The account is linked to RoninArc Cloud from the moment it is made, and the library syncs in the background (changes go up within seconds; offline changes go up when the PC is back online).
  - Sign in with the same email and password on a new PC or on the phone and the library follows.
  - If the password was changed elsewhere (a reset, the phone), the next sign-in on the PC, online, takes the new one.
- **Updates:** automatic, from GitHub releases, downloading only what changed. A found update is required: the app asks you to restart into it.
- **Support:** crashes are reported automatically through Sentry (scrubbed of passwords, emails and game data); updates are checked at launch and required.
- **Appearance:** light and dark themes.

### Android app (companion)

- Sign in with email and password, sign up (name, email, password) and forgot password against RoninArc Cloud. While the cloud wakes up, it says "Waking up the server…" instead of failing.
- An empty library shows "Your games live on your PC": sign in on the PC with the same email and the library syncs by itself, or add a game here.
- Library home with collections and recommendations; all games; game page with status, rating, review and notes; collection pages.
- Add games from IGDB search.
- Dashboard with backlog progress, activity, and playtime by week and day.
- The AI assistant.
- Settings in the same one-column style as the desktop: account, change password, delete account, app version.

### Landing page

A static site with what RoninArc is, examples of talking to the assistant, and download buttons for the latest Windows installer and Android APK.

## Where data lives

- **On the PC:** everything, in an embedded PostgreSQL database in the user's app data folder (RoninArc 2.x kept it in MongoDB; the first start of 3.0.0 moves it over and leaves the old folder untouched).
- **In RoninArc Cloud:** a copy of each account's library. Executable paths and Steam/Epic sign-ins never leave the PC.
- **Sent to services:** game searches go to IGDB, chat messages go to the AI model, and Steam/Epic library requests go to those stores. All of these pass through keygate.

## Non-goals (for now)

- Buying, downloading or installing games (RoninArc opens the store page instead).
- Social features: friends, sharing, public profiles.
- Achievements and trophies.
- macOS, Linux or iOS apps.
- GOG, Xbox, EA or Ubisoft imports.
- A web version for everyday use. The UI runs in a browser for development, but launching games and store sign-ins need the desktop app.

## Known limits

- The installer isn't code-signed, so Windows shows "Windows protected your PC" on install.
- The cloud runs on Render's free plan, so the first request after a quiet period can take about a minute (the apps wait and say so).
- Playtime is only tracked for games launched through RoninArc.
- The AI has a daily limit per person in the cloud, and per install through keygate.
- A PC account made before sign-up created the cloud account, whose email already has a separate cloud account, does not sync until that cloud account is removed.
- From 2.0.0 the APK is signed with the release key, so testers with an older app must uninstall it first.

## Success measures for the beta

- Testers keep using it for a week of normal play without a blocking bug.
- Most assistant requests do what was asked on the first try (tracked through playtest rounds and the AI logs).
- Every reported bug gets a reproducing test in `e2e/` before it's marked fixed.
