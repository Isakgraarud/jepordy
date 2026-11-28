# 🎄 Julebord Quiz: a Jeopardy-style game with phone buzzers

A Christmas quiz for the company party:

- **TV** (`/screen`) shows the board, the questions, who buzzed first and the scores.
- **Phones** (`/play`): every team buzzes from one phone, from any network (Wi-Fi, 4G, 5G).
- **Host** (`/host`) is where you run the game from your phone or laptop. It is protected by a PIN.

The game runs on your Mac. A free **Cloudflare quick tunnel** gives it a public address, so phones don't have to be on your Wi-Fi. No Cloudflare account is needed.

---

## Contents

1. [One-time setup](#1-one-time-setup)
2. [Settings: PIN and questions](#2-settings-pin-and-questions)
3. [Start the game](#3-start-the-game)
4. [Connect the TV](#4-connect-the-tv)
5. [Players join](#5-players-join)
6. [Running the game (host)](#6-running-the-game-host)
7. [Editing the questions](#7-editing-the-questions)
8. [Test checklist (do this before the party!)](#8-test-checklist-do-this-before-the-party)
9. [Troubleshooting](#9-troubleshooting)
10. [What the files do](#10-what-the-files-do)

---

## 1. One-time setup

You type the commands below in the **Terminal** app. To open it, press `⌘ Space`, type `Terminal` and press Enter. Paste a command, then press Enter.

### 1a. Node.js (runs the game)

Check whether it is already installed:

```bash
node -v
```

If you see a version such as `v24.x.x` or anything from `v18` up, you're done. Otherwise, download the **LTS** installer from <https://nodejs.org>, run it, then close and reopen Terminal.

### 1b. cloudflared (the internet link)

The easiest way is with [Homebrew](https://brew.sh), which is already installed on this Mac:

```bash
brew install cloudflared
```

Check it:

```bash
cloudflared --version
```

<details>
<summary>Without Homebrew</summary>

1. Go to <https://github.com/cloudflare/cloudflared/releases/latest>.
2. Download `cloudflared-darwin-arm64.tgz` (for Apple Silicon Macs: M1/M2/M3/M4) or `cloudflared-darwin-amd64.tgz` (for older Intel Macs).
3. Double-click the file to unpack it, then run:
   ```bash
   sudo mv ~/Downloads/cloudflared /usr/local/bin/cloudflared
   sudo xattr -d com.apple.quarantine /usr/local/bin/cloudflared
   ```
</details>

### 1c. Install the project

In Terminal, go to the project folder. Type `cd `, with a space after it, then drag the project folder from Finder into the Terminal window and press Enter. Then run:

```bash
npm install
```

This downloads the three building blocks the game uses (Express, Socket.IO, qrcode) into a `node_modules` folder. You only need to do it once.

---

## 2. Settings: PIN and questions

All settings are in **`config.json`**. Open it in any text editor (TextEdit works, or WebStorm):

```json
{
  "port": 3000,
  "hostPin": "1234",
  "questionsFile": "placeholderQuestions.json",
  "answerSeconds": 10,
  "finalSeconds": 30,
  "earlyBuzzLockoutMs": 2000,
  "jackpotMaxWager": 500
}
```

| Setting | What it does |
|---|---|
| `hostPin` | **Change this!** The PIN for the host page. The game's address is public, so the PIN is what stops guests from opening your controls. Use something like 6 digits. |
| `questionsFile` | Which file the questions come from. See [Editing the questions](#7-editing-the-questions). |
| `answerSeconds` | Time a team gets to answer: after someone buzzes, and on a Daily Double or Jackpot. Use `0` for no countdown. You can also switch it off on the host page. |
| `finalSeconds` | Time the teams get to write their Final Round answer. |
| `earlyBuzzLockoutMs` | How long a team is locked out for buzzing too early, in milliseconds (2000 = 2 seconds). |
| `jackpotMaxWager` | The most a team can wager on a Jackpot, on top of the question's value. |
| `port` | Only change this if port 3000 is already used by something else. |

Keep the quotes and commas exactly as they are. Restart the game after changing `config.json`.

---

## 3. Start the game

In Terminal, in the project folder:

```bash
npm start
```

You will see something like:

```
🎄  Julebord Quiz is running!

   TV (big screen):       http://localhost:3000/screen
   Host panel:            http://localhost:3000/host     PIN: 1234
   Players on same Wi-Fi: http://192.168.1.23:3000/play

   ⏳ Starting the internet link (Cloudflare tunnel)...

   🌍 Internet address:  https://some-random-words.trycloudflare.com
      Players join at:   https://some-random-words.trycloudflare.com/play
      Host from phone:   https://some-random-words.trycloudflare.com/host

   ✅ Tunnel connected: phones can join from any network now.
```

- The `trycloudflare.com` address is **new every time you start**. The QR code on the TV updates automatically.
- Leave the Terminal window open during the whole party. While the game runs, the Mac won't go to sleep, as long as it is plugged in and the lid stays open.
- **To stop:** click the Terminal window and press `Ctrl + C`. You can also run `npm stop` from any other Terminal window in the project folder. Either way, the game is saved and the tunnel is closed.
- **Scores are saved** to `state.json` all the time. If you stop and start again, the teams, scores and used questions are still there. The tunnel address changes after a restart, so players then need to scan the new QR code. Their team and score come back when they rejoin with the same team name.
- `npm run local` starts the game **without** the tunnel. Players must then be on the same Wi-Fi as the Mac.

> **Tip:** The first minute after the tunnel starts, the address can be a little slow to work. Start the game about 10 minutes before you need it.

---

## 4. Connect the TV

1. Connect the Mac to the TV with HDMI.
2. Choose how the screen is shared:
   - **Mirror:** the TV shows the same as the Mac screen. This is simplest.
   - **Extend:** the TV is a second screen, and you drag the browser window onto it. You can then keep Terminal visible on the Mac.

   You set this in System Settings → Displays.
3. In **Chrome** (or Safari), open **<http://localhost:3000/screen>**.
4. **Click once** anywhere on the page. This turns on the sound and full screen. Press `F` to switch full screen on or off.
5. Turn the TV volume up for the buzzer sounds.

Open the TV page on the Mac itself (the `localhost` address). That also turns on the **keyboard buzzers**, a backup for when the network fails. Keys `1`–`9` and `0` buzz for teams 1–10, which are the small numbers on the scoreboard tiles.

### Host panel

On **your phone**, open the host address from the Terminal (`https://….trycloudflare.com/host`). You can also find it on the host page under *Connection* when you open it on the Mac. Enter the PIN once and your phone remembers it.

You can also run the host panel on the Mac: <http://localhost:3000/host>.

---

## 5. Players join

1. Each team scans the **QR code** on the TV with their phone camera, or types the address shown under it.
2. They type a **team name** and tap **Join the game**.
3. They keep the page open. The whole screen is the buzzer:

| Colour | Means |
|---|---|
| Grey **"Wait…"** | The question is being read. **Don't press!** Pressing now locks you out for 2 seconds. |
| Red **"BUZZ!"** | Buzzers are open. Press! |
| Green **"You're first!"** | You won the buzz. Answer out loud. The phone vibrates on Android; iPhones can't vibrate from a web page. |
| Dimmed **"‹team› was first"** | Another team was faster. |
| Dark **"Already answered"** | Your team answered this question wrong. |

If a phone goes to sleep, loses signal, or someone refreshes the page, it reconnects by itself with the same team and score. If a team switches phones, they join with **exactly the same team name** on the new phone and take over their team.

Number of teams: as many as you like. The scoreboard adapts, and keyboard buzzers cover the first 10. A team without a phone can be added on the host page and buzz with the keyboard.

---

## 6. Running the game (host)

Everything happens in the **Now** box at the top of the host page. It always shows the next sensible buttons.

1. **Start game: show the board** once everyone has joined. The QR code disappears from the TV once the game starts. If a team arrives late, tap **Show join screen on TV** while the board is showing, then **Start game** again when they have joined.
2. **Tap a square** on the board. The question appears full screen on the TV, and you see the answer on your phone.
3. Read the question out loud, then tap **🔔 Open buzzers**.
4. The server decides who was first: the first buzz to *arrive* wins. The TV shows the team with a sound, and the countdown starts.
5. Tap **✓ Correct** to add the points, or **✗ Wrong** to subtract them. After a wrong answer the buzzers reopen for everyone except that team.
6. **Nobody knows: show answer** shows the answer without points. **Back to board** continues the game.
7. **Cancel (mis-click)** undoes picking the wrong square, as long as no points were given.

**Daily Double** (hidden squares, marked ★ on your board only): the TV shows a splash. Choose the team that picked it and tap **Show question on TV**. There are no buzzers, and the team gets the normal countdown (`answerSeconds`) to answer. Points are doubled: Correct adds 2 × the value, Wrong subtracts 2 × the value.

**Jackpot** (hidden squares, marked $ on your board only): the TV shows a green splash. Choose the team that picked it, ask how much they want to wager **on top of** the question's value (0 to 500, set by `jackpotMaxWager`), type it and tap **Show question on TV**. There are no buzzers, and the team gets the normal countdown. Correct adds value + wager, Wrong subtracts value + wager. Example: a 300 question with a 500 wager is worth ±800.

When the countdown runs out, the TV shows "Time's up!". You still decide with ✓ or ✗, just like after a buzz.

**Think music:** the TV plays a short jazzy loop while the teams are thinking. That's while the buzzers are open, during a Daily Double or Jackpot countdown, and while teams write their Final Round answer. It stops as soon as someone buzzes, you mark or show the answer, or time runs out. Switch it off under *Settings* if you don't want it. The tune is original and made in the browser, like the other sounds.

**Final Round**: when the board is done, tap **⭐ Start Final Round**.
1. The TV shows the category, and each team types a wager on their phone (0 up to their score).
2. **Show final question on TV**. Teams type their answers during the countdown, and their answers are saved as they type.
3. When time is up (or you tap **Lock answers now**), reveal the answers one by one with **Reveal next answer on TV**, lowest score first, and mark each one ✓ or ✗.
4. **🏆 Show the winner** shows the final standings with a fanfare.

**Teams box:** adjust any score with − / + (the step is the current question's value, or whatever you type in *Score step*). Remove a team with ✕, or add a team without a phone.

**Settings:** turn the answer countdown on or off, turn the think music on or off, **Switch questions** to another questions file (see below), **Reload questions file** after editing it, and **Reset game…** (asks first, and can also remove all teams).

**Switching questions during the game:** pick a file in the list under *Settings* and tap **Switch questions**. The list shows every questions `.json` file in the game folder. The TV gets the new board straight away; teams and scores are kept unless you tick *Also set all scores to 0*. The choice is saved in `config.json`, so a restart keeps it. It works whenever no question or Final Round is open.

---

## 7. Editing the questions

The questions are in **`placeholderQuestions.json`**. You can edit that file directly. You can also copy it to a new file in the game folder (for example `julebordQuestions.json`) and either pick it with **Switch questions** on the host page, or set `"questionsFile": "julebordQuestions.json"` in `config.json`. You can keep several questions files and switch between them while the game runs.

The format:

```json
{
  "title": "Julebord Quiz",
  "dailyDoubles": 2,
  "jackpots": 1,
  "categories": [
    {
      "name": "Christmas Movies",
      "questions": [
        { "value": 100, "question": "Your question here", "answer": "The answer" },
        { "value": 200, "question": "Another question", "answer": "Another answer" }
      ]
    },
    {
      "name": "Next category",
      "questions": [ ... ]
    }
  ],
  "final": {
    "category": "Final Round category",
    "question": "The final question",
    "answer": "The final answer"
  }
}
```

- `title` is shown at the top of the TV.
- `dailyDoubles` is the number of hidden Daily Double squares. Use `0` for none. They are never placed in the cheapest row.
- `jackpots` is the number of hidden Jackpot squares (1 if you leave it out). Use `0` for none. They are never placed in the cheapest row or on a Daily Double.
- You can have **any number of categories and questions**. The board adapts. 5 × 5 fits a TV best.
- `final` is optional. Remove it to skip the Final Round.
- To put a line break inside a question, write `\n`.

**Common mistakes** (the game tells you which line is wrong when it starts):
- A missing comma `,` between two `{ … }` blocks, or between two `"key": "value"` lines.
- An extra comma after the **last** item in a list or block.
- Quotes inside your text: write `\"` instead of `"`, or use typographic quotes (“ ”).
- Paste the file into <https://jsonlint.com> to find problems quickly.

After editing, either restart the game or tap **Reload questions file** on the host page. Reloading keeps the tunnel address, so it is the better choice during the party. If the questions changed, the board starts fresh, while teams and scores are kept.

---

## 8. Test checklist (do this before the party!)

Do this a day or two before, with a colleague or two.

**Setup**
- [ ] `npm start` shows a `trycloudflare.com` address and "✅ Tunnel connected".
- [ ] You changed `hostPin` in `config.json`, and the old PIN no longer works.
- [ ] Your own questions are loaded, and the TV title is right.

**TV**
- [ ] The TV shows `http://localhost:3000/screen` in full screen after one click.
- [ ] The QR code shows the `trycloudflare.com` address, not a `192.168…` one.
- [ ] Sound works through the TV speakers (buzz, correct, wrong).
- [ ] The think music starts when you open the buzzers and stops when someone buzzes. Check the volume next to the buzz sound.

**Phones, the important part**
- [ ] **A phone on 4G/5G with Wi-Fi turned OFF** scans the QR code and joins.
- [ ] A second phone, on the office/venue Wi-Fi, joins as another team.
- [ ] An iPhone and an Android phone both work.
- [ ] The buzzer is grey while you read, turns red after **Open buzzers**, and goes green for the first team, dimmed for the others.
- [ ] Buzzing while grey shows "Too early!" and blocks for 2 seconds.
- [ ] **Wrong** subtracts points and reopens the buzzers for the other team only.
- [ ] Lock a phone for one minute, then unlock it. It reconnects with the same team and score.
- [ ] Refresh the player page. Same team, same score.

**Host**
- [ ] The host page opens on your phone through the tunnel address and asks for the PIN.
- [ ] Correct / Wrong / Nobody knows / Back to board all work.
- [ ] Manual +/− works, and removing a test team works.
- [ ] Play one Daily Double (look for the ★ on your host board). The countdown runs and Correct gives double points.
- [ ] Play one Jackpot (look for the $ on your host board) with a wager.
- [ ] Play the Final Round once with two phones, including the winner screen.

**Safety net**
- [ ] Press `Ctrl + C`, then `npm start` again. Scores are still there, and phones can rejoin after scanning the new QR code.
- [ ] The keyboard buzzers (keys `1`, `2`, …) work on the TV laptop.
- [ ] Note the "Same Wi-Fi" address from the host page, in case the tunnel fails on the night.
- [ ] **Reset game…** (with "Also remove all teams") before the guests arrive.

---

## 9. Troubleshooting

### The tunnel doesn't start / no `trycloudflare.com` address

- If the Terminal says **"cloudflared is not installed"**, run `brew install cloudflared` (see [1b](#1b-cloudflared-the-internet-link)) and start again.
- Check the Mac's internet connection. Some company or guest networks block tunnels, so try a phone hotspot to check.
- Look in **`cloudflared.log`** in the project folder for the real error message.
- If you ever set up a named Cloudflare tunnel on this Mac, a file `~/.cloudflared/config.yml` can stop quick tunnels from working. Rename it temporarily.
- The game restarts cloudflared by itself up to 5 times. Each restart gives a **new address**, and the QR code updates automatically.
- **Plan B:** start with `npm run local` and let everyone join through the **same Wi-Fi** address. It is shown in the Terminal and on the host page.

### The QR code shows the wrong address

- If it shows a `192.168…` address, the tunnel isn't ready yet. Wait about 30 seconds and check the *Connection* box on the host page.
- If you started cloudflared yourself, or the address wasn't detected, copy the `https://….trycloudflare.com` address from the Terminal. Paste it into **Connection → Paste address → Use** on the host page, and the TV's QR code changes straight away. **Clear** goes back to the detected address.

### Phones lose the connection

- The page reconnects by itself. A yellow "reconnecting…" bar shows while it does.
- If it stays disconnected, the tunnel may have restarted with a **new address**. Scan the new QR code and join with the **same team name**. The team and score come back.
- Tell players to keep the page open and the screen on. Most phones keep the screen awake while the game page is open.
- If the tunnel is down, players on the same Wi-Fi can use the local address (`http://192.168…:3000/play`). The first time, macOS may ask *"Allow incoming network connections for node?"*: click **Allow**.
- If nothing works, switch to the **keyboard buzzers** on the TV laptop (keys `1`–`0`) and run the host page on the laptop at `http://localhost:3000/host`.

### Other problems

| Problem | Fix |
|---|---|
| "Port 3000 is already in use" | The game is already running in another Terminal window. Stop it there with `Ctrl + C`, or change `"port"` in `config.json`. |
| The questions file "is not valid JSON" | The message says the line number. See [common mistakes](#7-editing-the-questions). |
| No sound on the TV | Click once on the TV page. Browsers need a click before playing sound. Check the Mac's output (System Settings → Sound → Output → the TV). |
| A team name is "already taken" | That team's phone is still connected. Pick another name, or remove the old team on the host page. |
| Host page says "Wrong PIN" / "Too many wrong PINs" | Check `hostPin` in `config.json`. After 5 wrong tries, that device must wait 60 seconds. |
| iPhone doesn't vibrate | Expected. iPhones don't allow vibration from web pages, but the colours still change. |
| Someone strange joined | Anyone with the address can join as a player, but not as host. Remove the team on the host page. |

---

## 10. What the files do

| File | What it is |
|---|---|
| `server.js` | **Start here.** The web server: pages, live connections, the QR code, starting and stopping the tunnel. |
| `game.js` | All the game rules (buzzing, points, Daily Double, Jackpot, Final Round) and saving to `state.json`. |
| `questions.js` | Reads and checks the questions file. |
| `tunnel.js` | Starts `cloudflared` and finds the public address in its output. |
| `stop.js` | What `npm stop` runs: stops a running game cleanly. |
| `config.json` | Your settings. |
| `placeholderQuestions.json` | The placeholder questions (replace them with your own). |
| `julebordQuestions.json` | The julebord questions (Jul, Musikk, Smartere enn en 5.-klassing, Gåter). |
| `public/screen.*` | The TV page. |
| `public/play.*` | The phone buzzer page. |
| `public/host.*` | The host control page. |
| `public/sounds.js` | All sound effects and the think music, generated in the browser. No sound files are needed. |
| `public/snow.js` | Falling snow and confetti. |
| `public/common.*` | Colours and small helpers shared by all pages. |
| `state.json` | *(created automatically)* The saved game. Delete it (while the game is stopped) for a completely fresh start. |
| `cloudflared.log` | *(created automatically)* What the tunnel printed. Useful when something goes wrong. |
| `game.pid` | *(created automatically while the game runs)* Lets `npm stop` find the game. |
