# CosmoMirror — Video Links Fixed (YouTube + MP4)

A watch-together site with **Home, Signup, Login and Room** pages, persistent local accounts, room creation/joining, and live video play/pause/seek synchronization.

## Quick start on Mac (VS Code)

1. Extract `CosmoMirror-VideoLinks-Fixed.zip` and open the **CosmoMirror-VideoLinks-Fixed** folder in VS Code. The folder must show `server.js` and `package.json` on the left.
2. In VS Code choose **Terminal → New Terminal**.
3. Run exactly:

   ```bash
   node server.js
   ```

4. Read the **actual URL printed in the terminal**, e.g. `http://localhost:3000` or `http://localhost:3001`.
5. Open that URL in Safari/Chrome. Click **Sign up** to make an account.
6. Click **Start a room** and **Try the included demo video**. Open the room URL in another tab signed into the same account or with another account to test playback sync.

**No `npm install` needed. No dependencies.** Node.js 18 or later is required. You can also run `npm start`, but `node server.js` is simpler. On macOS, the included `start.command` can also run the project if executable scripts are allowed.

### URLs

- Homepage: `http://localhost:PORT/`
- Signup: `http://localhost:PORT/signup`
- Login: `http://localhost:PORT/login`
- Room: created by clicking Start a room, then `/room/ABC123` (example only)
- Health: `http://localhost:PORT/health`

Use the **PORT shown in your terminal**, not always 3000.

## Video link support

1. Start the server and log in. Create a room.
2. Copy a public YouTube watch link, Shorts link, or `youtu.be` short link. Paste it into the **YouTube link or direct video URL** box and select **Load video**.
3. Press **▶ Play** beneath the player to share the playback state. Other viewers may also need to click Play once because browsers prevent unsolicited autoplay.
4. You can also paste a direct `https://.../clip.mp4` link (with the actual file URL), or select the included demo.

**Limits:** YouTube must allow video embedding. The YouTube player needs Internet access. YouTube playback is synchronized on a best-effort basis, subject to browser autoplay rules and network delay. Access-controlled streaming services cannot be loaded by copying their webpage URL. Only watch content you are permitted to share.

## Fixed from earlier ZIPs

- **EADDRINUSE / port already in use:** automatically tries the next port up to 20 times. It tells you exactly which URL to visit.
- **npm install failures:** removed the Express / Socket.IO dependency; only built-in Node APIs used.
- **Room URL that does not exist:** rooms are actually created on the server; old/mistyped room codes show a friendly error.
- **Real Login & Signup:** signup and login with salted scrypt password hashes. Account records stored in `data/users.json` (not plaintext passwords).
- **Room playback sync:** standard Server-Sent Events and HTTP APIs synchronize video load, play, pause and seek between open tabs. Room information stored in `data/rooms.json`.
- **Demo network issues:** an included local `public/demo.webm` video works even without internet.
- **Mac startup:** `start.command` plus clear single-command instructions.

## Troubleshooting

- **`node: command not found`**: install Node.js LTS from `https://nodejs.org/`, reopen VS Code, run `node -v`.
- **`Cannot find module ...`**: you're likely running a different project's `server.js`. Open the new `CosmoMirror-Fixed` folder, which does not need modules.
- **Port 3000 busy:** the project will print another port. Use the new one, e.g. `http://localhost:3001`.
- **`Cannot find server.js`**: make sure the terminal is inside the folder. Run `pwd` and `ls`.
- **Signup failing:** use a name of 2–40 characters, an email address and a password of 8+ characters. The `data` folder must be writable.
- **Video doesn't autoplay:** browsers may require a click. Press **▶ Play** in each browser once.
- **Video URL won't load:** paste a YouTube watch/Shorts/`youtu.be` link (requires internet and the video owner to allow embedding) or a *direct* HTTPS `.mp4`/`.webm`/`.ogg` URL. Ordinary video webpage links, Netflix, or DRM-protected services will not play here. Some browsers block autoplay; click Play. The included local demo works without internet.
- **Friends in different cities:** localhost only works on your own device. Deploy on an HTTPS-capable Node hosting service to share an Internet-accessible URL. This is a local learning/demo app, not a hardened production authentication service.

## File structure

```text
CosmoMirror-VideoLinks-Fixed/
├── server.js           backend: users, rooms, realtime events and port fallback
├── package.json        optional npm start / npm test commands
├── start.command       macOS startup shortcut
├── README.md           these steps
├── data/               local accounts and rooms (created on first use)
└── public/
    ├── index.html      homepage
    ├── signup.html     signup
    ├── login.html      login
    ├── auth.js         form behavior
    ├── room.html       player and room controls
    ├── room.js         realtime synchronization + YouTube IFrame player
    ├── style.css       shared styling
    └── demo.webm       included offline demo
```

## Testing

With Node.js installed, run `npm test` or `node --test tests/*.test.js`. Tests cover signup, login, logout, access control, room creation, play/pause/seek sync, video streaming and automatic port fallback.

### Security note

This is a starter/demo project. Passwords are hashed using scrypt, and sessions use HttpOnly cookies. Sessions reset whenever the server restarts; accounts and rooms stay saved. For deployment, add HTTPS, deployment secrets, backups, a persistent session datastore, and production security review.
