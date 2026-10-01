# ProFarms — Explanations for the Setup Guide

> **Historical document.** This explains the earlier *local-only* version
> (JSON-file database in `data/db.json`, no login tokens, laptop as the
> server). The current system uses PostgreSQL, token sessions, cloud photo
> storage and an Android app — see `README.md` and `../README_DEPLOYMENT.md`.

This file explains **why** each step in `SETUP-GUIDE.md` exists and what the
words mean. The step numbers match: Step 2.3 here explains Step 2.3 there.

You do not need to read this to make the app work. Read it when you want to
understand what you just did — or when a teacher asks you to explain it.

---

## The big picture, in one page

When you open a normal website, two computers are involved:

- **The server** — a computer somewhere that stores the data and does the
  thinking.
- **The client** — your browser, which draws what you see on screen.

ProFarms works the same way, except **both are your own laptop**. When you run
`npm start`, your laptop starts acting as a server. When you open
`http://localhost:4001`, your browser connects to it. Your laptop is talking to
itself.

That is why the app works with no internet after setup, and why closing the
terminal stops the website.

A useful mental picture:

```
   YOUR BROWSER                        YOUR TERMINAL
   (the client)                        (the server)

   "show me products"  ───────────►    reads data/db.json
                                        │
   draws the product cards  ◄──────────┘ sends back a list
```

The **three roles** — buyer, seller, rider — are not three programs. They are
three people looking at the **same one order record** in the same file, each
allowed to change a different part of it. That is the entire idea of the
project.

---

# PART 1 — Node.js

## Why Node.js at all? (Step 1.0)

The app is written in **JavaScript**. Every browser can run JavaScript, but only
*inside a web page*. JavaScript in a browser cannot save files to your hard
drive — for good reason, or any website you visited could rewrite your
documents.

This app needs to save files (`data/db.json`, uploaded photos). So it needs
JavaScript running **outside** the browser, with permission to touch the disk.
**Node.js is exactly that**: a program that runs JavaScript outside a browser.

So: your browser runs the JavaScript that draws the screens. Node runs the
JavaScript that stores the data. Same language, two places.

### What is "the terminal"?

A window where you type commands instead of clicking. It feels old-fashioned
because it is, but it survives because it is precise. "Click the third icon"
depends on your screen; `npm start` means the same thing on every laptop on
earth.

The terminal is always "standing inside" one folder — that is why Step 2.2
exists.

## Why LTS and not "Current"? (Step 1.1)

**LTS** means *Long Term Support*. It is the boring, stable version that gets
security fixes for years. **Current** is the newest version with the latest
features, which also means the newest bugs.

For a school project you want boring. Boring means it will still work the
morning of your defence.

## Why "Tools for Native Modules" is left unticked (Step 1.2)

That checkbox installs a very large set of C++ compilers, used by packages that
contain non-JavaScript code. This project uses only three packages
(`express`, `cors`, `multer`) and none of them need it. Ticking it adds several
gigabytes and about twenty minutes for no benefit.

## Why you must close and reopen the terminal (Step 1.3)

A terminal reads a setting called **PATH** when it opens, and never again. PATH
is the list of folders it searches for programs.

The Node installer adds Node's folder to PATH — but your already-open terminal
is still using the copy it read before the install. It has no idea Node exists.
Opening a fresh terminal makes it read the updated PATH.

This one detail causes more "it doesn't work!" moments than anything else in
this guide.

## What is `npm`? (Step 1.3)

**npm** = *Node Package Manager*. It comes free with Node.

A **package** is code someone else wrote and shared, so you do not have to write
it yourself. This project uses three:

| Package | What it does | If you had to write it yourself |
|---|---|---|
| `express` | Handles web requests and URLs | ~5,000 lines |
| `cors` | Lets a page on one address talk to another | ~200 lines |
| `multer` | Handles uploaded photo files | ~1,000 lines |

npm downloads them for you. That is Step 2.3.

---

# PART 2 — The project

## Why not OneDrive / iCloud / Google Drive? (Step 2.1)

Those services watch your folders and upload files the instant they change.

The app rewrites `data/db.json` on every single order. OneDrive sees a file
changing constantly, tries to upload it mid-write, and sometimes locks it. The
app then fails to save, or saves half a file.

`node_modules` is worse — it contains tens of thousands of tiny files, which
sync services choke on.

Keep the project on a plain local folder.

## Why the terminal must be "in" the folder (Step 2.2)

Commands like `npm start` mean *"look in the folder I am currently standing in,
find the instructions, run them."*

If your terminal is standing in your home folder and you type `npm start`, npm
looks for `package.json` there, does not find it, and gives up. The command was
right; the location was wrong.

`ls` (or `dir` on Windows) means *"list what is in the folder I am standing in."*
That is why the guide has you run it — it is how you check where you are.

The Windows address-bar trick and the Mac "New Terminal at Folder" both do the
same thing as typing `cd` followed by the folder path, just without typos.

## What `npm install` actually does (Step 2.3)

1. It opens `package.json` and reads the `dependencies` section.
2. It downloads each listed package from the internet.
3. It downloads **those packages' own dependencies** too, and so on down the
   chain.
4. It puts everything in a new folder called `node_modules`.

That third point is why `node_modules` ends up with hundreds of folders when you
only asked for three packages. `express` alone depends on about 30 other things.

**Why you never edit or open `node_modules`:** it is not your code. It is
downloaded, and `npm install` can rebuild it from scratch at any time. If it
ever gets corrupted, delete the whole folder and run `npm install` again.

### Why the "vulnerabilities" warning is safe to ignore here

npm checks its packages against a database of known security problems. Most
reported issues only matter for an app exposed to the public internet with real
users and real money.

Your app runs on your own laptop, on your own Wi-Fi, for a class demo. The
warning is honest and worth understanding — it is simply not urgent at this
scale. (See *Security* in `README.md` for what would need fixing before this
touched real users.)

## What "seeding" means (Step 2.4)

**Seeding** = putting starter data into an empty database, so you have something
to look at.

Without it, you would open the app to an empty marketplace and have to register
three accounts by hand before anything was interesting.

`tools/seed.js` creates the three demo users and four products. It checks
whether they already exist first, so running it twice does not create duplicates.

---

# PART 3 — Running it

## What `npm start` really runs (Step 3.1)

Look in `package.json`:

```json
"scripts": {
  "start": "node server.js"
}
```

`npm start` is just a nickname for `node server.js` — *"Node, please run the
file called server.js."*

The nickname exists because real projects have longer commands, and because
`npm start` is the same in every project regardless of what the file is called.

## Why the terminal looks frozen (Step 3.1)

Most commands do a job and finish. A server never finishes — its job is to sit
and wait for requests.

So the terminal is not stuck. It is **listening**. Every time you click something
in the app, that terminal wakes up, handles it, and goes back to waiting.

Closing the terminal kills the server, and the website stops existing.

## What `localhost` and `:4001` mean (Step 3.2)

- **localhost** means *this same computer*. It never leaves your laptop. It
  works with the Wi-Fi off.
- **4001** is the **port**. One computer can run many servers at once, so each
  one takes a numbered door. Your app answers on door 4001.

Ports are why "address already in use" happens: two programs cannot use the
same door.

Why 4001 and not 80 (the normal website port)? Ports below 1024 need
administrator permission on most systems. Anything above 1024 is free to use.

## What the app does when it starts (Step 3.2)

When the page loads it shows the ProFarms splash screen with a spinner and
quietly asks the server for its shared settings (`GET /api/meta` -- the
delivery fee and order status labels). It then checks whether this browser was
already logged in (`GET /api/auth/users/:id`) and, if so, opens that person's
home screen directly.

Older versions printed a "Backend: connected ✓" line on the login screen. That
was developer information, so it is no longer shown to users. If the server
cannot be reached, the splash screen now says "We couldn't connect right now"
and offers a **Try again** button. The technical details (which address failed,
and why) are written to the browser's developer console (F12) instead.
`GET /api/health` still exists if you want to test the server by hand.

## Why incognito windows for the three roles (Step 3.4)

Your browser remembers who is logged in. If you log in as the seller in a second
normal tab, it replaces the buyer login in the first tab — one browser, one
logged-in user.

An **incognito window is a separate memory**. So you get three independent
logins on one laptop.

This is not a limitation of the app. Real websites behave the same way; you are
just simulating three people with one machine.

## Why you have to press the ⟳ refresh buttons (Step 3.4)

The screens fetch data when you open them, and then stop. They do not receive
updates as they happen.

The professional solution is a **WebSocket** — a permanent open line between
browser and server, so the server can push "your order was accepted" the instant
it happens. That is a significant amount of extra code.

The order-tracking screen is the one exception: it re-asks the server every
4 seconds while you are watching it, which is called **polling**. It is the
simple version of the same idea.

*(If you want to extend this project, adding WebSockets is the single most
impressive improvement you could make.)*

## Why Ctrl+C stops it, even on a Mac (Step 3.5)

`Ctrl+C` is not "copy" in a terminal. It is a signal that dates back to the
1960s meaning *"interrupt the program that is currently running."* Terminals kept
it, on every operating system, which is why Macs use Ctrl here rather than
Command.

---

# PART 4 — Phones

## Why `localhost` does not work on your phone

`localhost` means *this computer*. Typing it on your phone points the phone at
**itself** — and your phone is not running the app.

So the phone needs your laptop's actual address on the Wi-Fi network, which
looks like `192.168.1.7`. That is why the server prints it when it starts.

## Why the address changes

Your router hands out addresses temporarily. Reconnect to the Wi-Fi, or move to
a different network, and your laptop may get a different number.

**This was the single worst bug in the original version of this project.** The
address `192.168.1.3` was typed directly into the HTML file. It worked on the
one laptop, on the one network, on the one day it was written — and failed
everywhere else with no useful error message.

The fixed version never stores the address at all. The page is now served *by
the server itself*, so the page simply uses whatever address you used to reach
it. If you open `http://192.168.1.7:4001`, the page talks to `192.168.1.7:4001`.
If you open `http://localhost:4001`, it talks to `localhost:4001`.

The address can never be wrong, because it is never written down.

## Why the firewall blocks it

A firewall's job is to stop programs on your laptop from accepting connections
from other machines — a sensible default, since most programs have no business
doing that.

Your server does have business doing that, so you grant it an exception. Ticking
**Private** allows home and school Wi-Fi. Ticking **Public** allows café-type
networks, which is more permissive than you usually want, but is often needed on
school networks that report themselves as public.

---

# PART 5 — Data

## Why the whole database is one text file

Real applications use a **database server** — PostgreSQL, MySQL, MongoDB. Those
handle thousands of simultaneous users and never lose data.

They also have to be installed, configured, started, and given a username and
password. That is a whole second setup guide before your app runs at all.

This project stores everything in `data/db.json` instead, which is a plain text
file you can open in Notepad. Trade-offs:

| One JSON file | A real database |
|---|---|
| Zero setup | Must be installed and configured |
| You can read it in Notepad | Needs special tools to inspect |
| Backup = copy one file | Backup needs a dedicated command |
| Fine for a handful of users | Handles thousands |
| Rewrites the whole file on every save | Updates only what changed |

For a demo with three users, the JSON file wins on every axis that matters.

### How it avoids losing your data

Two protections were added when this project was cleaned up:

**1. Saving is atomic.** The app writes to a temporary file first, then renames
it over the real one. Renaming is a single, instant filesystem operation.

Why this matters: writing takes time. If the laptop lost power halfway through a
direct write, `db.json` would be left cut in half and unreadable. With the
rename approach, the real file is either the complete old version or the
complete new one. Never a broken half.

**2. Corruption is never silently erased.** If `db.json` somehow becomes
unreadable, the app renames it to `db.corrupt-<timestamp>.json` and starts fresh.

The original version overwrote the broken file with an empty database — which
meant every account and order was gone permanently, with no message.

## Why passwords are hashed

Open `data/db.json` and look at a user. You will see something like:

```
"passwordHash": "scrypt$a3f9...$8e21..."
```

not the password itself.

**Hashing** is one-way scrambling. `1234` always scrambles to the same result,
but you cannot work backwards from the result to `1234`.

So logging in works like this: you type a password, the server scrambles it, and
compares the two scrambled versions. The real password is never stored anywhere.

The `a3f9...` part is a **salt** — a random value mixed in per user. Without it,
two people who both chose `1234` would produce identical hashes, and cracking
one would crack both.

The original version stored `"password": "1234"` in plain text. Anyone who opened
the file could log in as anybody. It was labelled as a deliberate prototype
shortcut, which is fair — but since Node includes scrypt for free, the shortcut
cost more than it saved.

---

# Vocabulary

| Word | Meaning |
|---|---|
| **Terminal** | The window where you type commands |
| **Node.js** | Runs JavaScript outside a browser |
| **npm** | Downloads code other people wrote |
| **Package / dependency** | Someone else's code your project uses |
| **Server** | Program that stores data and answers requests |
| **Client** | The browser, which draws the screens |
| **localhost** | This same computer |
| **Port** | A numbered door on a computer (ours is 4001) |
| **API** | The list of questions the browser may ask the server |
| **Endpoint** | One specific question, e.g. `/api/listings` |
| **JSON** | A text format for structured data |
| **Seeding** | Adding starter data to an empty database |
| **Hashing** | One-way scrambling, used for passwords |
| **Polling** | Re-asking the server every few seconds |
| **PATH** | The list of folders your terminal searches for programs |

---

# If you want to keep going

Roughly in order of difficulty:

1. **Change the delivery fee.** Open `config.js`, change `DELIVERY_FEE`, restart.
   Everything follows automatically — that is what a config file is for.
2. **Add a product category.** Look at the `listingCategory` dropdown in
   `public/index.html`.
3. **Add a "Sold out" filter to the marketplace.** The backend already supports
   `?includeSoldOut=1`.
4. **Add ratings.** A `rating` field on delivered orders, averaged per seller.
   Good first taste of adding a feature across both halves of the app.
5. **Replace polling with WebSockets.** Real-time updates with no refresh
   buttons. The most impressive upgrade available here.
6. **Move to a real database.** Swap `db.js` for SQLite. Because every route
   already goes through `db.update()`, this is a much smaller job than it looks.
