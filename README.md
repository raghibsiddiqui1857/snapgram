# SnapGram by RebOps

Instagram-style app: accounts, photo and video posts, likes, comments, profiles,
search, follow / follow back, direct messages, and voice calls between users.
No dependencies. Needs Node.js 18 or newer.

## Run it
    node server.js
Open http://localhost:3000 (set PORT=8080 to change the port).

To use it from your phone on the same Wi-Fi, open http://YOUR-COMPUTER-IP:3000.

## Where things are
- server.js: the whole backend (API, auth, uploads, static files)
- public/index.html: the whole frontend
- data/db.json: users, posts, likes, comments, messages, follows (created on first run)
- uploads/: photos and videos

Back up the data/ and uploads/ folders to back up the app.

## Going public
Put it behind HTTPS (Caddy or nginx), since passwords and login tokens travel to the server.
This is built for small groups; for large scale, swap db.json for a real database
and uploads/ for cloud storage.

## Messaging and search
- Search (magnifier tab): find people by username or bio, and posts by caption.
- Messages (envelope tab): open someone's profile and tap Message. New messages appear within
  a few seconds (the chat polls the server), and unread counts show on the envelope.
- Messages are stored unencrypted on your server, so the server owner can read them.

## Voice calls
- Tap the phone icon at the top left (or the phone in a chat) to call someone who is online.
- Calls are peer-to-peer audio (WebRTC). The server only relays the connection setup.
- Browsers only allow the microphone on https:// pages or http://localhost. Calling from a phone
  over http://YOUR-IP:3000 will NOT work; put the app behind HTTPS first.
- A free public STUN server is used. On strict networks or mobile data some calls may need a
  TURN server: add one to the RTC iceServers list near the top of the calls code in public/index.html.
- Recipients see an incoming-call screen only while they have the app open.

## Follows
- Follow people from their profile or from Search. If someone follows you, their profile shows
  "Follows you" and the button reads "Follow back".
- Profiles show posts, followers and following counts. Tap a count to see the list.
- The feed has an Everyone / Following switch; Following shows your posts and posts from people you follow.

## Opening animation
A neon logo splash plays when the app opens (about 3.5 seconds; tap to skip). The markup is the
#splash block at the top of public/index.html, so you can edit the colors or timing there.

## Sharing posts
- Tap the paper-plane icon on any post to open the share sheet.
- Send it to people: they get a post card in your chat and can tap it to open the post.
- Copy link: gives a link ending in #post-ID. Anyone with an account who opens it (after logging in)
  lands on that post. On phones that support it, a Share... button opens the system share menu.
