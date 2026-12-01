// Mints a LiveKit token and keeps accounts. The picture does not pass through here.
// The email signs the person in. The username is the name on the call.

import { MongoClient } from "mongodb";
import {
  checkDisplay,
  checkLogin,
  checkRegister,
  databaseName,
  hashSecret,
  newSecret,
  sameSecret,
} from "./auth.js";

const encoder = new TextEncoder();
const SESSION_DAYS = 30;

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return cors(new Response(null, { status: 204 }));
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return cors(Response.json({ ok: true }));
    }
    if (request.method === "POST" && url.pathname === "/token") {
      return cors(await issueToken(request, env));
    }
    if (request.method === "POST" && url.pathname === "/register") {
      return cors(await register(request, env));
    }
    if (request.method === "POST" && url.pathname === "/login") {
      return cors(await login(request, env));
    }
    if (request.method === "POST" && url.pathname === "/session") {
      return cors(await session(request, env));
    }
    if (request.method === "POST" && url.pathname === "/logout") {
      return cors(await logout(request, env));
    }
    if (request.method === "POST" && url.pathname === "/here") {
      return cors(await here(request, env));
    }
    if (request.method === "POST" && url.pathname === "/profile") {
      return cors(await profile(request, env));
    }
    if (request.method === "POST" && url.pathname === "/people") {
      return cors(await people(request, env));
    }
    if (request.method === "POST" && url.pathname === "/circle") {
      return cors(await circle(request, env));
    }
    if (request.method === "POST" && url.pathname === "/chat") {
      return cors(await chat(request, env, ctx));
    }
    if (request.method === "POST" && url.pathname === "/call") {
      return cors(await call(request, env));
    }
    if (url.pathname === "/live" && request.headers.get("Upgrade") === "websocket") {
      return liveSocket(request, env);
    }
    return cors(new Response("not found", { status: 404 }));
  },
};

async function register(request, env) {
  const body = await readJson(request);
  if (body.error) return body.error;
  const account = checkRegister(body.value);
  if (account.error) return Response.json({ error: account.error }, { status: 400 });
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
  try {
    const created = {
      email: account.email,
      username: account.username,
      passwordSalt: account.passwordSalt,
      passwordHash: account.passwordHash,
      passwordIterations: account.passwordIterations,
      dob: account.dob,
      createdAt: new Date(),
    };
    if (account.display) created.display = account.display;
    await database.users.insertOne(created);
  } catch (err) {
    if (err && err.code === 11000) {
      const keys = Object.keys((err && err.keyPattern) || {});
      const message = String(err.message || "");
      const emailTaken = keys.includes("email") || message.includes("email");
      const error = emailTaken ? "That email is already registered." : "That username is taken.";
      return Response.json({ error }, { status: 409 });
    }
    return Response.json({ error: "The account could not be saved." }, { status: 500 });
  }
  const opened = await openSession(database, account);
  return Response.json(opened, { status: 201 });
  } finally {
    await release(database);
  }
}

async function login(request, env) {
  const body = await readJson(request);
  if (body.error) return body.error;
  const account = checkLogin(body.value);
  if (account.error) return Response.json({ error: account.error }, { status: 400 });
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
    const user = account.email
    ? await database.users.findOne({ email: account.login })
    : await database.users.findOne({ username: account.login }, { collation: NAME, projection: { username: 1, email: 1, display: 1, photo: 1, passwordSalt: 1, passwordHash: 1, passwordIterations: 1 } });
  if (account.prepare) {
    const digest = await hashSecret(`yatai-login:${account.login}`);
    const salt = typeof user?.passwordSalt === "string" && /^[0-9a-f]{32}$/.test(user.passwordSalt) ? user.passwordSalt : digest.slice(0, 32);
    const iterations = Number(user?.passwordIterations) > 0 ? Number(user.passwordIterations) : 100000;
    return Response.json({ salt, iterations });
  }
  if (!user || !sameSecret(account.proof, user.passwordHash || "")) {
    return Response.json({ error: "Email, username, or password is wrong." }, { status: 401 });
  }
  const opened = await openSession(database, user);
  return Response.json(opened);
  } finally {
    await release(database);
  }
}

async function session(request, env) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
  const body = await readJson(request);
  if (body.error) return body.error;
  const user = await userForRequest(request, database, body);
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  await markSeen(database, user.username);
  const view = await database.users.findOne(
    { username: user.username },
    { collation: NAME, projection: { username: 1, email: 1, display: 1, photo: 1 } },
  );
  return Response.json(publicAccount(view || user, bearer(request) || String(body.value.session ?? "")));
  } finally {
    await release(database);
  }
}

async function here(request, env) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
  const body = await readJson(request);
  if (body.error) return body.error;
  const user = await userForRequest(request, database, body);
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  await markSeen(database, user.username);
  return Response.json({ username: user.username, email: "", session: "" });
  } finally {
    await release(database);
  }
}

async function profile(request, env) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
    const body = await readJson(request);
    if (body.error) return body.error;
    const user = await userForRequest(request, database, body);
    if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
    const display = checkDisplay(body.value.display);
    if (display && typeof display !== "string") return Response.json({ error: display.error }, { status: 400 });
    const nextName = String(body.value.username ?? "").trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9_-]{2,32}$/.test(nextName)) {
      return Response.json({ error: "Username needs 2 to 32 letters, numbers, or underscores." }, { status: 400 });
    }
    const passwordHash = String(body.value.passwordHash ?? "");
    const passwordSalt = String(body.value.passwordSalt ?? "");
    const passwordIterations = Number(body.value.passwordIterations) || 0;
    if ((passwordHash || passwordSalt) && (!/^[0-9a-f]{64}$/.test(passwordHash) || !/^[0-9a-f]{32}$/.test(passwordSalt) || passwordIterations !== 100000)) {
      return Response.json({ error: "Password needs at least 8 characters." }, { status: 400 });
    }
    const photo = body.value.photo;
    const photoIncluded = body.value.photoIncluded === true;
    if (photoIncluded && typeof photo === "string" && photo && (!photo.startsWith("data:image/") || photo.length > 180000)) {
      return Response.json({ error: "Use a smaller profile picture." }, { status: 400 });
    }
    let me = user.username;
    if (nextName.toLowerCase() !== me.toLowerCase() || nextName !== me) {
      const taken = await database.users.findOne(
        { username: nextName },
        { collation: NAME, projection: { username: 1 } },
      );
      if (taken && taken.username.toLowerCase() !== me.toLowerCase()) {
        return Response.json({ error: "That username is taken." }, { status: 409 });
      }
      try {
        await renameUser(database, me, nextName);
      } catch (err) {
        if (err && err.code === 11000) return Response.json({ error: "That username is taken." }, { status: 409 });
        return Response.json({ error: "The username could not be changed." }, { status: 500 });
      }
      me = nextName;
    }
    const set = {};
    const unset = {};
    if (display) set.display = display;
    else unset.display = "";
    if (passwordHash) {
      set.passwordSalt = passwordSalt;
      set.passwordHash = passwordHash;
      set.passwordIterations = passwordIterations;
    }
    if (photoIncluded && typeof photo === "string") {
      if (photo) set.photo = photo;
      else unset.photo = "";
    }
    const update = {};
    if (Object.keys(set).length) update.$set = set;
    if (Object.keys(unset).length) update.$unset = unset;
    if (Object.keys(update).length) {
      await database.users.updateOne({ username: me }, update, { collation: NAME });
    }
    await markSeen(database, me);
    const view = await database.users.findOne(
      { username: me },
      { collation: NAME, projection: { username: 1, email: 1, display: 1, photo: 1 } },
    );
    return Response.json(publicAccount(view || { username: me, email: user.email }, bearer(request) || String(body.value.session ?? "")));
  } finally {
    await release(database);
  }
}

async function renameUser(database, from, to) {
  if (from === to) return;
  await database.users.updateOne({ username: from }, { $set: { username: to } }, { collation: NAME });
  const exact = { collation: NAME };
  await database.sessions.updateMany({ username: from }, { $set: { username: to } }, exact);
  await database.friendships.updateMany({ user: from }, { $set: { user: to } }, exact);
  await database.friendships.updateMany({ friend: from }, { $set: { friend: to } }, exact);
  await database.requests.updateMany({ from }, { $set: { from: to } }, exact);
  await database.requests.updateMany({ to }, { $set: { to: to } }, exact);
  await database.messages.updateMany({ from }, { $set: { from: to } }, exact);
  await database.messages.updateMany({ to }, { $set: { to: to } }, exact);
  await database.reads.updateMany({ user: from }, { $set: { user: to } }, exact);
  await database.reads.updateMany({ peer: from }, { $set: { peer: to } }, exact);
  await database.typing.updateMany({ user: from }, { $set: { user: to } }, exact);
  await database.calls.updateMany(
    { members: from },
    { $set: { "members.$[slot]": to } },
    { arrayFilters: [{ slot: from }] },
  );
  await database.calls.updateMany(
    { between: from },
    { $set: { "between.$[slot]": to } },
    { arrayFilters: [{ slot: from }] },
  );
  const notes = await database.messages.find({ $or: [{ from: to }, { to: to }] }, { projection: { from: 1, to: 1, pair: 1 } }).toArray();
  for (const note of notes) {
    const pair = pairKey(note.from, note.to);
    if (note.pair !== pair) await database.messages.updateOne({ _id: note._id }, { $set: { pair } });
  }
  const calls = await database.calls.find({ $or: [{ members: to }, { between: to }] }).toArray();
  for (const row of calls) {
    const names = (Array.isArray(row.between) ? row.between : []).filter(Boolean);
    if (names.length < 2) continue;
    const pair = pairKey(names[0], names[1]);
    const room = roomFor(names[0], names[1]);
    const between = [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    if (row.pair !== pair || row.room !== room) {
      try {
        await database.calls.updateOne({ _id: row._id }, { $set: { pair, room, between } });
      } catch (err) {
        if (!err || err.code !== 11000) throw err;
      }
    }
  }
}

async function people(request, env) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
  const body = await readJson(request);
  if (body.error) return body.error;
  const user = await userForRequest(request, database, body);
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  await markSeen(database, user.username);
  const query = String(body.value.query ?? "").trim().replace(/^@/, "").slice(0, 32);
  if (query.length < 2) return Response.json({ people: [] });
  const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const since = new Date(Date.now() - 3 * 60_000);
  const found = await database.users
    .find(
      {
        $or: [
          { username: { $regex: pattern, $options: "i" } },
          { display: { $regex: pattern, $options: "i" } },
        ],
        lastSeen: { $gt: since },
      },
      { projection: { username: 1, display: 1, photo: 1, _id: 0 }, limit: 8 },
    )
    .toArray();
  const people = found
    .filter((item) => item.username && item.username.toLowerCase() !== user.username.toLowerCase())
    .map((item) => ({
      username: item.username,
      display: typeof item.display === "string" ? item.display : "",
      photo: typeof item.photo === "string" ? item.photo : "",
    }));
  return Response.json({ people });
  } finally {
    await release(database);
  }
}

const NAME = { locale: "en", strength: 2 };

async function circle(request, env) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
  const body = await readJson(request);
  if (body.error) return body.error;
  const user = await userForRequest(request, database, body);
  if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
  await markSeen(database, user.username);
  const action = String(body.value.action ?? "list");
  if (action === "list") return Response.json(await loadCircle(database, user.username));
  const other = await namedUser(database, body.value.username);
  if (!other) return Response.json({ error: "No one uses that username." }, { status: 404 });
  if (other.username.toLowerCase() === user.username.toLowerCase()) {
    return Response.json({ error: "You can't add yourself." }, { status: 400 });
  }
  if (action === "ask") {
    const already = await database.friendships.findOne(
      { user: user.username, friend: other.username },
      { collation: NAME, projection: { _id: 1 } },
    );
    if (!already) {
      const reverse = await database.requests.findOne(
        { from: other.username, to: user.username },
        { collation: NAME, projection: { _id: 1 } },
      );
      if (reverse) {
        const saved = await befriend(database, user.username, other.username);
        if (saved) return saved;
      } else {
        try {
          await database.requests.insertOne({ from: user.username, to: other.username, at: new Date() });
        } catch (err) {
          if (!err || err.code !== 11000) return Response.json({ error: "The request could not be saved." }, { status: 500 });
        }
      }
    }
  } else if (action === "accept") {
    const pending = await database.requests.findOne(
      { from: other.username, to: user.username },
      { collation: NAME, projection: { _id: 1 } },
    );
    if (!pending) return Response.json({ error: "That request is gone." }, { status: 404 });
    const saved = await befriend(database, user.username, other.username);
    if (saved) return saved;
  } else if (action === "reject") {
    await database.requests.deleteOne({ from: other.username, to: user.username }, { collation: NAME });
  } else if (action === "cancel") {
    await database.requests.deleteOne({ from: user.username, to: other.username }, { collation: NAME });
  } else {
    return Response.json({ error: "Unknown request." }, { status: 400 });
  }
  return Response.json(await loadCircle(database, user.username));
  } finally {
    await release(database);
  }
}

function pairKey(a, b) {
  return [a.toLowerCase(), b.toLowerCase()].sort().join("|");
}

async function markTyping(database, me, other, on) {
  const pair = pairKey(me, other.username);
  if (!on) {
    await database.typing.deleteOne({ pair, user: me });
    return;
  }
  try {
    await database.typing.updateOne({ pair, user: me }, { $set: { at: new Date() } }, { upsert: true });
  } catch (err) {
    if (!err || err.code !== 11000) throw err;
    await database.typing.updateOne({ pair, user: me }, { $set: { at: new Date() } });
  }
}

async function typingOf(database, me, other) {
  if (!other) return [];
  const pair = pairKey(me, other.username);
  const since = new Date(Date.now() - 2800);
  const row = await database.typing.findOne(
    { pair, user: other.username, at: { $gt: since } },
    { projection: { _id: 1 } },
  );
  return row ? [other.username] : [];
}

function noteOf(row) {
  const at = row.at instanceof Date ? row.at.getTime() : Number(row.at) || 0;
  return { id: row.id, author: row.from, to: row.to, text: row.text, at };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function inboxOf(database, me) {
  const friends = await database.friendships
    .find({ user: me }, { projection: { friend: 1, _id: 0 } })
    .limit(40)
    .toArray();
  const rows = [];
  for (const friend of friends) {
    const peer = friend.friend;
    if (!peer) continue;
    const pair = pairKey(me, peer);
    const last = await database.messages.find({ pair }).sort({ at: -1 }).limit(1).next();
    if (!last) continue;
    const read = await database.reads.findOne({ user: me, peer }, { projection: { at: 1, _id: 0 } });
    const since = read?.at instanceof Date ? read.at : new Date(0);
    const unread = await database.messages.countDocuments({ pair, from: peer, at: { $gt: since } });
    rows.push({ name: peer, text: last.text, at: noteOf(last).at, unread, from: last.from });
  }
  return rows;
}

async function messagesAfter(database, pair, after) {
  if (!after) {
    const rows = await database.messages.find({ pair }).sort({ at: -1 }).limit(80).toArray();
    return rows.reverse();
  }
  return database.messages.find({ pair, at: { $gt: new Date(after) } }).sort({ at: 1 }).limit(80).toArray();
}

async function incomingAfter(database, me, after) {
  if (!after) {
    const rows = await database.messages.find({ to: me }).sort({ at: -1 }).limit(1).toArray();
    return rows;
  }
  return database.messages.find({ to: me, at: { $gt: new Date(after) } }).sort({ at: 1 }).limit(40).toArray();
}

async function chat(request, env, ctx) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
    const body = await readJson(request);
    if (body.error) return body.error;
    const user = await userForRequest(request, database, body);
    if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
    await markSeen(database, user.username);
    const me = user.username;
    const action = String(body.value.action ?? "");
    if (action === "send") {
      const other = await namedUser(database, body.value.username);
      if (!other) return Response.json({ error: "No one uses that username." }, { status: 404 });
      if (other.username.toLowerCase() === me.toLowerCase()) {
        return Response.json({ error: "You can't message yourself." }, { status: 400 });
      }
      const friend = await database.friendships.findOne(
        { user: me, friend: other.username },
        { collation: NAME, projection: { _id: 1 } },
      );
      if (!friend) return Response.json({ error: "Add each other before chatting." }, { status: 403 });
      const text = String(body.value.text ?? "").trim();
      if (!text || text.length > 2000) {
        return Response.json({ error: "That message needs between 1 and 2000 characters." }, { status: 400 });
      }
      const given = String(body.value.id ?? "");
      const id = /^[A-Za-z0-9_-]{8,64}$/.test(given) ? given : newSecret();
      const pair = pairKey(me, other.username);
      let row = await database.messages.findOne({ id });
      if (!row) {
        row = { id, pair, from: me, to: other.username, text, at: new Date() };
        try {
          await database.messages.insertOne(row);
        } catch (err) {
          if (!err || err.code !== 11000) return Response.json({ error: "The message could not be saved." }, { status: 500 });
          row = await database.messages.findOne({ id });
        }
      }
      await markTyping(database, me, other, false);
      const note = row ? noteOf(row) : null;
      const response = Response.json({
        messages: note ? [note] : [],
        inbox: await inboxOf(database, me),
        full: false,
        typing: await typingOf(database, me, other),
      });
      if (note && ctx) {
        ctx.waitUntil(pushLive(env, other.username, { type: "message", message: note }));
        ctx.waitUntil(pushLive(env, other.username, { type: "typing", username: me, on: false }));
      }
      return response;
    }
    if (action === "type" || action === "sync") {
      const wanted = String(body.value.username ?? "").trim();
      let other = null;
      if (wanted) {
        other = await namedUser(database, wanted);
        if (other && other.username.toLowerCase() === me.toLowerCase()) other = null;
        if (other) {
          const friend = await database.friendships.findOne(
            { user: me, friend: other.username },
            { collation: NAME, projection: { _id: 1 } },
          );
          if (!friend) other = null;
        }
      }
      const after = Number(body.value.after) || 0;
      const hold = action === "sync" && body.value.wait === true;
      const full = action === "sync" && Boolean(other) && !after;
      if (other && typeof body.value.typing === "boolean") {
        await markTyping(database, me, other, body.value.typing === true);
      }
      let rows = [];
      let typing = await typingOf(database, me, other);
      const started = typing.join("\n");
      const deadline = Date.now() + (hold ? 5000 : 0);
      const pair = other ? pairKey(me, other.username) : "";
      do {
        rows = action === "type"
          ? []
          : pair
            ? await messagesAfter(database, pair, after)
            : await incomingAfter(database, me, after);
        typing = await typingOf(database, me, other);
        if (rows.length || typing.join("\n") !== started || Date.now() >= deadline) break;
        await wait(320);
      } while (Date.now() < deadline);
      if (action === "sync" && other && body.value.read === true) {
        const newest = rows.length ? rows[rows.length - 1].at : new Date();
        try {
          await database.reads.updateOne(
            { user: me, peer: other.username },
            { $set: { at: newest } },
            { upsert: true },
          );
        } catch (err) {
          if (!err || err.code !== 11000) throw err;
        }
      }
      return Response.json({
        messages: rows.map(noteOf),
        inbox: action === "type" ? [] : await inboxOf(database, me),
        full,
        typing,
      });
    }
    return Response.json({ error: "Unknown chat action." }, { status: 400 });
  } finally {
    await release(database);
  }
}

function roomFor(a, b) {
  const names = [a, b]
    .map((item) => item.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, ""))
    .filter(Boolean)
    .sort();
  return names.length ? `yatai-${names.join("-")}`.slice(0, 64) : "";
}

async function loadCalls(database, me) {
  const since = new Date(Date.now() - 15_000);
  const rows = await database.calls.find({ between: me, at: { $gt: since } }).sort({ at: -1 }).limit(10).toArray();
  const lines = [];
  for (const row of rows) {
    const who = (Array.isArray(row.members) ? row.members : []).filter((name) => name && name.toLowerCase() !== me.toLowerCase());
    for (const name of who) lines.push({ name, room: row.room });
  }
  return { lines };
}

async function call(request, env) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
    const body = await readJson(request);
    if (body.error) return body.error;
    const user = await userForRequest(request, database, body);
    if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
    await markSeen(database, user.username);
    const me = user.username;
    const action = String(body.value.action ?? "list");
    if (action === "list") return Response.json(await loadCalls(database, me));
    const other = await namedUser(database, body.value.username);
    if (!other) return Response.json({ error: "No one uses that username." }, { status: 404 });
    if (other.username.toLowerCase() === me.toLowerCase()) {
      return Response.json({ error: "You can't call yourself." }, { status: 400 });
    }
    const friend = await database.friendships.findOne(
      { user: me, friend: other.username },
      { collation: NAME, projection: { _id: 1 } },
    );
    if (!friend) return Response.json({ error: "Add each other before calling." }, { status: 403 });
    const pair = pairKey(me, other.username);
    const beat = Number(body.value.at) || Date.now();
    if (action === "live") {
      const room = roomFor(me, other.username);
      const between = [me, other.username].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
      const existing = await database.calls.findOne({ pair }, { projection: { closed: 1, _id: 0 } });
      if (!existing || !(existing.closed > beat)) {
        try {
          await database.calls.updateOne(
            { pair },
            { $set: { room, at: new Date(), between, closed: 0 }, $addToSet: { members: me } },
            { upsert: true },
          );
        } catch (err) {
          if (!err || err.code !== 11000) return Response.json({ error: "The call could not be saved." }, { status: 500 });
          await database.calls.updateOne(
            { pair },
            { $set: { room, at: new Date(), between, closed: 0 }, $addToSet: { members: me } },
          );
        }
      }
    } else if (action === "end") {
      await database.calls.updateOne({ pair }, { $pull: { members: me }, $max: { closed: beat } });
    } else {
      return Response.json({ error: "Unknown call action." }, { status: 400 });
    }
    return Response.json(await loadCalls(database, me));
  } finally {
    await release(database);
  }
}

async function namedUser(database, username) {
  const name = String(username ?? "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_-]{2,32}$/.test(name)) return null;
  return database.users.findOne({ username: name }, { collation: NAME, projection: { username: 1 } });
}

async function loadCircle(database, username) {
  const [friends, incoming, outgoing] = await Promise.all([
    database.friendships.find({ user: username }, { collation: NAME, projection: { friend: 1, _id: 0 } }).limit(40).toArray(),
    database.requests.find({ to: username }, { collation: NAME, projection: { from: 1, _id: 0 } }).sort({ at: -1 }).limit(40).toArray(),
    database.requests.find({ from: username }, { collation: NAME, projection: { to: 1, _id: 0 } }).sort({ at: -1 }).limit(40).toArray(),
  ]);
  const [friendCards, incomingCards, outgoingCards] = await Promise.all([
    cardsFor(database, friends.map((item) => item.friend)),
    cardsFor(database, incoming.map((item) => item.from)),
    cardsFor(database, outgoing.map((item) => item.to)),
  ]);
  return { friends: friendCards, incoming: incomingCards, outgoing: outgoingCards };
}

async function cardsFor(database, names) {
  const unique = [...new Set(names.filter(Boolean))];
  if (!unique.length) return [];
  const users = await database.users
    .find(
      { username: { $in: unique } },
      { collation: NAME, projection: { username: 1, display: 1, photo: 1, _id: 0 } },
    )
    .toArray();
  const by = new Map(users.map((user) => [user.username.toLowerCase(), user]));
  return unique.map((name) => {
    const user = by.get(String(name).toLowerCase());
    return {
      username: user?.username || name,
      display: typeof user?.display === "string" ? user.display : "",
      photo: typeof user?.photo === "string" ? user.photo : "",
    };
  });
}

async function befriend(database, a, b) {
  await database.requests.deleteMany({ $or: [{ from: a, to: b }, { from: b, to: a }] });
  for (const [user, friend] of [[a, b], [b, a]]) {
    try {
      await database.friendships.insertOne({ user, friend, at: new Date() });
    } catch (err) {
      if (!err || err.code !== 11000) return Response.json({ error: "The friend could not be saved." }, { status: 500 });
    }
  }
  return null;
}

async function markSeen(database, username) {
  await database.users.updateOne(
    { username },
    { $set: { lastSeen: new Date() } },
    { collation: { locale: "en", strength: 2 } },
  );
}

async function logout(request, env) {
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
  const token = bearer(request);
  if (token) {
    const tokenHash = await hashSecret(token);
    await database.sessions.deleteOne({ tokenHash });
  }
  return Response.json({ username: "", email: "", session: "" });
  } finally {
    await release(database);
  }
}

async function openSession(database, user) {
  const session = newSecret();
  const tokenHash = await hashSecret(session);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await database.sessions.insertOne({
    tokenHash,
    username: user.username,
    email: user.email,
    expiresAt,
  });
  await markSeen(database, user.username);
  return publicAccount(user, session);
}

function publicAccount(user, session = "") {
  return {
    username: user?.username || "",
    email: user?.email || "",
    display: typeof user?.display === "string" ? user.display : "",
    photo: typeof user?.photo === "string" ? user.photo : "",
    session,
  };
}

async function userForRequest(request, database, body) {
  const token = bearer(request) || String(body.value?.session ?? "").trim();
  if (!token) return null;
  const tokenHash = await hashSecret(token);
  const found = await database.sessions.findOne({ tokenHash, expiresAt: { $gt: new Date() } });
  if (!found) return null;
  return { username: found.username, email: found.email };
}

function bearer(request) {
  const header = request.headers.get("authorization") || "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

async function accounts(env) {
  if (!env.MONGODB_URI) {
    return { error: Response.json({ error: "Accounts are not configured." }, { status: 500 }) };
  }
  const client = new MongoClient(env.MONGODB_URI, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    socketTimeoutMS: 20000,
    maxPoolSize: 1,
    family: 4,
  });
  try {
    await client.connect();
    const database = client.db(databaseName(env.MONGODB_URI));
    if (!globalThis.__mycordReady) {
      await Promise.all([
        database.collection("users").createIndex({ email: 1 }, { unique: true }),
        database.collection("users").createIndex(
          { username: 1 },
          { unique: true, collation: { locale: "en", strength: 2 } },
        ),
        database.collection("sessions").createIndex({ tokenHash: 1 }, { unique: true }),
        database.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        database.collection("users").createIndex({ lastSeen: -1 }),
        database.collection("requests").createIndex(
          { from: 1, to: 1 },
          { unique: true, collation: NAME },
        ),
        database.collection("friendships").createIndex(
          { user: 1, friend: 1 },
          { unique: true, collation: NAME },
        ),
        database.collection("messages").createIndex({ pair: 1, at: 1 }),
        database.collection("messages").createIndex({ to: 1, at: 1 }),
        database.collection("messages").createIndex({ id: 1 }, { unique: true }),
        database.collection("reads").createIndex({ user: 1, peer: 1 }, { unique: true }),
        database.collection("calls").createIndex({ pair: 1 }, { unique: true }),
        database.collection("calls").createIndex({ between: 1, at: -1 }),
        database.collection("typing").createIndex({ pair: 1, user: 1 }, { unique: true }),
        database.collection("typing").createIndex({ at: 1 }, { expireAfterSeconds: 30 }),
      ]);
      globalThis.__mycordReady = true;
    }
    return {
      users: database.collection("users"),
      sessions: database.collection("sessions"),
      requests: database.collection("requests"),
      friendships: database.collection("friendships"),
      messages: database.collection("messages"),
      reads: database.collection("reads"),
      calls: database.collection("calls"),
      typing: database.collection("typing"),
      close: () => client.close(),
    };
  } catch {
    globalThis.__mycordReady = false;
    try { await client.close(); } catch { /* already failed */ }
    return { error: Response.json({ error: "The account service is unavailable." }, { status: 500 }) };
  }
}

async function release(database) {
  if (!database?.close) return;
  try {
    await Promise.race([
      database.close(),
      new Promise((resolve) => setTimeout(resolve, 400)),
    ]);
  } catch {
    // A finished answer matters more than closing the socket.
  }
}

async function issueToken(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }
  const roomName = String(body.roomName ?? "");
  let identity = String(body.identity ?? "");
  const invite = body.invite ? String(body.invite) : "";
  const presented = bearer(request);
  let database;
  if (presented) {
    database = await accounts(env);
    if (database.error) return database.error;
    try {
      const user = await userForRequest(request, database, { value: {} });
      if (!user) return Response.json({ error: "Sign in again." }, { status: 401 });
      identity = user.username;
    } finally {
      await release(database);
    }
  }
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(roomName) || !/^[a-zA-Z0-9_-]{2,64}$/.test(identity)) {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }
  if (!inviteAllowed(env, invite, roomName)) {
    return Response.json({ error: "Invite is not valid for this room" }, { status: 401 });
  }
  if (!env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET || !env.LIVEKIT_URL) {
    return Response.json({ error: "LiveKit is not configured" }, { status: 500 });
  }
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: env.LIVEKIT_API_KEY,
    sub: identity,
    nbf: now,
    exp: now + 6 * 60 * 60,
    video: {
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    },
  };
  const token = await signJwt(payload, env.LIVEKIT_API_SECRET);
  return Response.json({
    token,
    url: env.LIVEKIT_URL,
    relay: null,
    roomName,
    identity,
  });
}

function inviteAllowed(env, invite, roomName) {
  const required = env.INVITE_REQUIRED === "true";
  const rules = String(env.INVITES ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (!invite) return !required;
  return rules.some((rule) => {
    const [code, room] = rule.split(":");
    return code === invite && room === roomName;
  });
}

async function readJson(request) {
  try {
    return { value: await request.json() };
  } catch {
    return { error: Response.json({ error: "Invalid payload" }, { status: 400 }) };
  }
}

function hex(bytes) {
  let text = "";
  for (const byte of bytes) text += byte.toString(16).padStart(2, "0");
  return text;
}

async function signJwt(payload, secret) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  const data = encoder.encode(`${header}.${body}`);
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, data);
  const bytes = Array.from(new Uint8Array(signature));
  const signed = base64urlBytes(bytes);
  return `${header}.${body}.${signed}`;
}

function base64url(text) {
  return base64urlBytes(Array.from(encoder.encode(text)));
}

function base64urlBytes(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function cors(response) {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-headers", "content-type, authorization");
  headers.set("access-control-allow-methods", "GET,POST,OPTIONS");
  return new Response(response.body, { status: response.status, headers });
}

async function liveSocket(request, env) {
  if (!env.CHAT) return new Response("Live chat is unavailable.", { status: 503 });
  const database = await accounts(env);
  if (database.error) return database.error;
  try {
    const session = new URL(request.url).searchParams.get("session") || "";
    const user = await userForRequest(request, database, { value: { session } });
    if (!user) return new Response("Sign in again.", { status: 401 });
    const id = env.CHAT.idFromName(user.username.toLowerCase());
    const headers = new Headers(request.headers);
    headers.set("x-yatai-user", user.username);
    return env.CHAT.get(id).fetch(new Request(request, { headers }));
  } finally {
    await release(database);
  }
}

async function pushLive(env, username, payload) {
  if (!env.CHAT || !username) return;
  try {
    const id = env.CHAT.idFromName(String(username).toLowerCase());
    await env.CHAT.get(id).fetch("https://chat/push", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch {
    // The saved message is still there for the next sync.
  }
}

export class ChatSocket {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ username: request.headers.get("x-yatai-user") || "" });
      server.send(JSON.stringify({ type: "ready" }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/push") {
      const text = await request.text();
      for (const socket of this.ctx.getWebSockets()) {
        try { socket.send(text); } catch { /* a closed socket drops this push */ }
      }
      return new Response("ok");
    }
    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws, message) {
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    let data;
    try { data = JSON.parse(text); } catch { return; }
    const me = ws.deserializeAttachment()?.username || "";
    const to = String(data?.to || "").trim();
    if (!me || !/^[A-Za-z0-9_-]{2,32}$/.test(to) || to.toLowerCase() === me.toLowerCase()) return;
    let payload = null;
    if (data?.type === "typing") {
      payload = { type: "typing", username: me, on: data.on === true };
    } else if (data?.type === "message") {
      const text = String(data.message?.text || "").trim();
      const id = String(data.message?.id || "");
      const at = Number(data.message?.at) || Date.now();
      if (!text || text.length > 2000 || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) return;
      payload = { type: "message", message: { id, author: me, to, text, at } };
    }
    if (!payload) return;
    const id = this.env.CHAT.idFromName(to.toLowerCase());
    await this.env.CHAT.get(id).fetch("https://chat/push", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  webSocketClose() {}

  webSocketError() {}
}
