import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CODE_GUESSES,
  CODE_REQUESTS,
  CODE_TTL,
  CODE_WINDOW,
  HttpError,
  SHARE_ACCESS,
  atomicJSON,
  bodyJSON,
  html,
  id,
  normalizedEmail,
  passwordHash,
  readJSON,
  sendJson,
  serveFile,
  textName,
  type,
  validEmail,
} from "./media-http.mjs";

export const shareMethods = {
  async createShare(m, data, user = null) {
    const access = data.access ?? "anyone";
    if (!SHARE_ACCESS.includes(access))
      throw new HttpError(400, "Choose who can view the recording");
    if (
      data.recipients !== undefined &&
      (!Array.isArray(data.recipients) || data.recipients.length > 50)
    )
      throw new HttpError(400, "Choose up to 50 recipients");
    const recipients = access === "selected"
      ? [...new Set((data.recipients || []).map(normalizedEmail))]
      : [];
    if (access === "selected" && !recipients.length)
      throw new HttpError(400, "Choose at least one person");
    if (recipients.some((email) => !validEmail(email)))
      throw new HttpError(400, "Enter valid email addresses");
    if (!this.mailer && recipients.some((email) => this.isExternal(email)))
      throw new HttpError(
        400,
        `Email delivery is not set up, so people outside ${this.allowedDomain} cannot get a sign-in code. Use an anyone-with-the-link share for them.`,
      );
    for (const flag of ["blockDownload", "notify"])
      if (data[flag] !== undefined && typeof data[flag] !== "boolean")
        throw new HttpError(400, "Invalid sharing option");
    const message = typeof data.message === "string" ? data.message.trim() : "";
    if (message.length > 1000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message))
      throw new HttpError(400, "Keep the message under 1000 characters");
    if (data.notify && access !== "selected")
      throw new HttpError(400, "Invitations need selected people");
    if (data.notify && !this.mailer)
      throw new HttpError(400, "Email delivery is not set up, so invitations cannot be sent");
    const exp = data.expiresAt
      ? Date.parse(data.expiresAt)
      : Date.now() + 7 * 86400000;
    if (
      !Number.isFinite(exp) ||
      exp <= Date.now() ||
      exp > Date.now() + 90 * 86400000
    )
      throw new HttpError(400, "Choose an expiry within 90 days");
    const password = String(data.password || "");
    if (password && (password.length < 8 || password.length > 200))
      throw new HttpError(400, "Use a password with 8 to 200 characters");
    const settings = await this.lock(m.filename, async () => {
      m = await this.readMeta(m.filename);
      const token = id(),
        salt = id();
      const share = {
        token,
        filename: m.filename,
        ownerEmail: m.ownerEmail,
        access,
        recipients,
        expiresAt: exp,
        salt,
        passwordHash: password ? await passwordHash(password, salt) : null,
        includeTranscript: data.includeTranscript !== false,
        blockDownload: data.blockDownload === true,
      };
      await atomicJSON(join(this.shareDir, token + ".json"), share);
      const previousTokens = data.replace === true ? m.shareTokens || [] : [];
      m.shareTokens = [...(data.replace === true ? [] : m.shareTokens || []), token];
      m.shareUrl = `${this.base}/s/${token}`;
      m.visibility = "shared";
      await this.saveMeta(m);
      if (data.replace === true && access !== "anyone" && this.legacy.has(m.filename)) {
        await this.revokeLegacy(m.filename);
      }
      for (const previous of previousTokens)
        await rm(join(this.shareDir, previous + ".json"), { force: true });
      return this.shareSettings(share);
    });
    if (user) await this.rememberContacts(user, recipients);
    if (data.notify) settings.notified = await this.invite(m, settings, message);
    return settings;
  },
  async invite(m, settings, message) {
    const sender = await this.displayName(m.ownerEmail);
    const title = textName(m.displayName || m.filename);
    let sent = 0;
    for (const to of settings.recipients) {
      const text = [
        `${sender} shared the recording "${title}" with you.`,
        message && `\nMessage:\n${message}\n`,
        `Open it here: ${settings.shareUrl}`,
        this.isExternal(to)
          ? "Enter this email address on the page and we will send you a one-time code to open the recording."
          : `Sign in with your ${this.allowedDomain} Microsoft account to open it.`,
        `The link works until ${new Date(settings.expiresAt).toUTCString()}.`,
      ].filter(Boolean).join("\n");
      try {
        await this.mailer({ to, replyTo: m.ownerEmail, subject: `${sender} shared a recording with you`, text });
        sent++;
      } catch (error) {
        console.error("Invitation email failed:", error.message);
      }
    }
    return sent;
  },
  shareSettings(share) {
    return {
      shareUrl: `${this.base}/s/${share.token}`,
      expiresAt: new Date(share.expiresAt).toISOString(),
      passwordProtected: !!share.passwordHash,
      includeTranscript: share.includeTranscript,
      access: share.access || "anyone",
      recipients: share.access === "selected" ? share.recipients || [] : [],
      blockDownload: share.blockDownload === true,
    };
  },
  async shares(m) {
    const shares = [];
    for (const token of m.shareTokens || []) {
      const share = await readJSON(join(this.shareDir, token + ".json"));
      if (share?.filename === m.filename && share.expiresAt > Date.now())
        shares.push(this.shareSettings(share));
    }
    return shares;
  },
  async revoke(m) {
    return this.lock(m.filename, async () => {
      m = await this.readMeta(m.filename);
      for (const token of m.shareTokens || [])
        await rm(join(this.shareDir, token + ".json"), { force: true });
      await this.revokeLegacy(m.filename);
      m.shareTokens = [];
      m.shareUrl = null;
      m.visibility = "private";
      await this.saveMeta(m);
    });
  },
  async revokeLegacy(filename) {
    return this.lock("legacy-links", async () => {
      const legacy = new Set(this.legacy);
      if (!legacy.delete(filename)) return;
      await atomicJSON(join(this.meta, "legacy-links.json"), {
        filenames: [...legacy],
      });
      this.legacy = legacy;
    });
  },
  // kind keeps password and email grants apart, so one cannot be renamed into the other.
  grant(token, exp, kind, email = null) {
    const v = Buffer.from(JSON.stringify({ token, exp, kind, ...(email ? { email } : {}) })).toString("base64url");
    return (
      v + "." + createHmac("sha256", this.secret).update(v).digest("base64url")
    );
  },
  readGrant(req, name, s) {
    const pair = (req.headers.cookie || "")
      .split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(`${name}_${s.token}=`));
    if (!pair) return null;
    try {
      const [v, signature] = decodeURIComponent(
        pair.split("=").slice(1).join("="),
      ).split(".");
      const expected = createHmac("sha256", this.secret)
        .update(v)
        .digest("base64url");
      const a = Buffer.from(signature || ""),
        b = Buffer.from(expected);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const grant = JSON.parse(Buffer.from(v, "base64url"));
      return grant.token === s.token && grant.kind === name && grant.exp > Date.now() ? grant : null;
    } catch {
      return null;
    }
  },
  hasGrant(req, s) {
    return !!this.readGrant(req, "share", s);
  },
  grantCookie(name, s, value) {
    return `${name}_${s.token}=${value}; Path=/s/${s.token}; HttpOnly; SameSite=Lax; Max-Age=86400${this.secure ? "; Secure" : ""}`;
  },
  // Who may open a restricted share: the owner, or a recipient by Microsoft session or email code.
  shareViewer(req, s, viewer) {
    const email = normalizedEmail(viewer?.email);
    if (s.access === "organization")
      return email && (this.isAllowedRecipient(email) || email === s.ownerEmail) ? email : null;
    const recipients = s.recipients || [];
    if (email && (email === s.ownerEmail || recipients.includes(email))) return email;
    const guest = normalizedEmail(this.readGrant(req, "sharev", s)?.email);
    return guest && this.isExternal(guest) && recipients.includes(guest) ? guest : null;
  },
  limited(map, key, limit, windowMs) {
    const now = Date.now();
    const entry = map.get(key);
    const current = entry && entry.until > now ? entry : { count: 0, until: now + windowMs };
    current.count++;
    map.set(key, current);
    if (map.size > 5000)
      for (const [k, v] of map) if (v.until < now) map.delete(k);
    return current.count > limit;
  },
  codeHash(token, email, code) {
    return createHmac("sha256", this.secret).update(`${token}:${email}:${code}`).digest();
  },
  async requestCode(req, res, s) {
    const email = normalizedEmail((await bodyJSON(req)).email);
    const ip = req.headers["x-real-ip"] || req.socket.remoteAddress;
    if (!validEmail(email)) throw new HttpError(400, "Enter a valid email address");
    if (
      this.limited(this.codeRequests, `${s.token}:${email}`, CODE_REQUESTS, CODE_WINDOW) ||
      this.limited(this.codeRequests, `${s.token}@${ip}`, 20, CODE_WINDOW)
    )
      throw new HttpError(429, "Please wait a few minutes before asking for another code");
    if (s.access === "selected" && this.isExternal(email) && (s.recipients || []).includes(email) && this.mailer) {
      const code = String(randomBytes(4).readUInt32BE() % 1000000).padStart(6, "0");
      this.accessCodes.set(`${s.token}:${email}`, { hash: this.codeHash(s.token, email, code), until: Date.now() + CODE_TTL, guesses: 0 });
      // Not awaited: waiting for Graph only for real recipients would reveal them by timing.
      Promise.resolve()
        .then(() => this.mailer({
          to: email,
          subject: `Your code to open a shared recording: ${code}`,
          text: `Your one-time code is ${code}.\nIt works for 10 minutes on the page where you asked for it.\nIf you did not ask for this code, you can ignore this email.`,
        }))
        .catch((error) => console.error("Access code email failed:", error.message));
    }
    sendJson(res, 200, { ok: true, message: "If this address has access, a code is on its way." });
  },
  async verifyCode(req, res, s) {
    const data = await bodyJSON(req);
    const email = normalizedEmail(data.email), code = String(data.code || "").trim();
    const key = `${s.token}:${email}`, entry = this.accessCodes.get(key);
    // Every failure gets the same answer, so it does not reveal whether this address has a code.
    const wrong = () => new HttpError(401, "This code is wrong or has expired. Ask for a new one.");
    if (!entry || entry.until < Date.now() || !(s.recipients || []).includes(email)) throw wrong();
    if (entry.guesses >= CODE_GUESSES) throw wrong();
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(this.codeHash(s.token, email, code), entry.hash)) {
      entry.guesses++;
      throw wrong();
    }
    this.accessCodes.delete(key);
    res.setHeader("Set-Cookie", this.grantCookie("sharev", s, this.grant(s.token, Math.min(s.expiresAt, Date.now() + 86400000), "sharev", email)));
    sendJson(res, 200, { ok: true });
  },
  sharePage(s, m, p, state, signedIn = "") {
    const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Shared recording</title><meta name="color-scheme" content="light dark"><script src="/theme.js"></script><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/styles.css"></head><body><main class="shared-page"><h1>Shared recording</h1>`;
    let body;
    if (state === "identify")
      body = `<section class="shared-card" aria-labelledby="identifyTitle">
<p class="shared-kicker">Invited people only</p>
<h2 id="identifyTitle">Sign in to watch</h2>
${signedIn ? `<p class="shared-note">You are signed in as ${html(signedIn)}, which has no access. Sign in with another account or use the address you were invited with.</p>` : ""}
<a class="button button-secondary shared-wide" href="/login?returnTo=${encodeURIComponent(p)}">Sign in with Microsoft</a>
<p class="shared-divider"><span>or get a code by email</span></p>
<form id="codeRequestForm" class="shared-form"><label for="codeEmail">Email address you were invited with</label><input id="codeEmail" type="email" required autocomplete="email"><button class="button button-primary shared-wide">Send code</button></form>
<form id="codeVerifyForm" class="shared-form" hidden><p id="codeSent" class="shared-note" role="status"></p><label for="accessCode">Code from the email</label><input id="accessCode" class="shared-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code"><button class="button button-primary shared-wide">Open recording</button>
<div class="shared-links"><button type="button" id="codeRestart" class="button button-quiet">Use another address</button><button type="button" id="codeResend" class="button button-quiet">Send a new code</button></div></form>
<p id="shareError" role="alert"></p>
</section><p class="shared-fineprint">Codes only go to invited addresses. Trying addresses here does not reveal who has access.</p><script src="/share.js"></script>`;
    else if (state === "locked")
      body = '<form id="unlockForm"><label>Password <input id="sharePassword" type="password" required autocomplete="current-password"></label><button>Open recording</button><p id="shareError" role="alert"></p></form><script src="/share.js"></script>';
    else {
      const image = m.mediaType === "image";
      const guard = s.blockDownload ? ` ${image ? "" : 'controlsList="nodownload" disablePictureInPicture '}oncontextmenu="return false" draggable="false"` : "";
      body = `${image ? `<img${guard}` : `<video controls${guard}`} src="${html(p)}/media" class="shared-media">${image ? "" : "</video>"}`;
      if (s.includeTranscript && !s.blockDownload && m.transcript?.status === "ready")
        body += `<p><a href="${html(p)}/transcript.docx">Word transcript</a> · <a href="${html(p)}/transcript.vtt">Subtitles</a></p>`;
    }
    return `${head}${body}</main></body></html>`;
  },
  async publicRoute(req, res, url, viewer = null) {
    const p = url.pathname;
    if (/^\/[^/]+\.(webm|mp4)$/.test(p)) {
      const f = p.slice(1);
      if (!this.legacy.has(f)) throw new HttpError(404, "Not found");
      if (!["GET", "HEAD"].includes(req.method))
        throw new HttpError(405, "Method not allowed");
      const m = (await this.readMeta(f)) || { filename: f };
      await serveFile(req, res, await this.localFile(m), type(f));
      return true;
    }
    if (p === "/share.js" && req.method === "GET") return false;
    const match =
      /^\/s\/([\w-]+)(?:\/(media|unlock|code|verify|transcript\.(?:md|json|srt|vtt|docx)))?$/.exec(
        p,
      );
    if (!match) return false;
    const s = await readJSON(join(this.shareDir, match[1] + ".json"));
    if (!s || s.expiresAt <= Date.now())
      throw new HttpError(404, "Share link expired or revoked");
    const action = match[2];
    if (["code", "verify"].includes(action)) {
      if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
      if (s.access !== "selected") throw new HttpError(404, "Not found");
      await (action === "code" ? this.requestCode(req, res, s) : this.verifyCode(req, res, s));
      return true;
    }
    const m = await this.readMeta(s.filename);
    if (!m) throw new HttpError(404, "Not found");
    if (s.access === "organization" || s.access === "selected") {
      const signedIn = normalizedEmail(viewer?.email);
      if (!this.shareViewer(req, s, viewer)) {
        const page = !action && ["GET", "HEAD"].includes(req.method);
        const guests = s.access === "selected" && (s.recipients || []).some((email) => this.isExternal(email));
        if (page && guests) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(this.sharePage(s, m, p, "identify", signedIn));
          return true;
        }
        if (signedIn)
          throw new HttpError(403, "This recording has not been shared with your account");
        if (page) {
          res.writeHead(302, {
            Location: `/login?returnTo=${encodeURIComponent(p)}`,
          });
          res.end();
          return true;
        }
        throw new HttpError(401, "Sign in to view this recording");
      }
    }
    if (action === "unlock" && req.method === "POST") {
      const key =
        (req.headers["x-real-ip"] || req.socket.remoteAddress) + s.token;
      if (this.limited(this.passwordAttempts, key, 5, 60000))
        throw new HttpError(429, "Please wait a minute before trying again");
      const data = await bodyJSON(req);
      const password = String(data.password || "");
      if (password.length > 200) throw new HttpError(401, "Incorrect password");
      const hash = await passwordHash(password, s.salt);
      if (
        s.passwordHash &&
        !timingSafeEqual(Buffer.from(hash), Buffer.from(s.passwordHash))
      )
        throw new HttpError(401, "Incorrect password");
      res.setHeader(
        "Set-Cookie",
        this.grantCookie("share", s, this.grant(s.token, Math.min(s.expiresAt, Date.now() + 86400000), "share")),
      );
      sendJson(res, 200, { ok: true });
      return true;
    }
    if (!["GET", "HEAD"].includes(req.method))
      throw new HttpError(405, "Method not allowed");
    if (!action) {
      const locked = s.passwordHash && !this.hasGrant(req, s);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(this.sharePage(s, m, p, locked ? "locked" : "open"));
      return true;
    }
    if (s.passwordHash && !this.hasGrant(req, s))
      throw new HttpError(401, "Share password required");
    if (action === "media")
      await serveFile(req, res, await this.localFile(m), type(m.filename));
    else if (action.startsWith("transcript.") && s.includeTranscript && !s.blockDownload)
      await this.transcriptFile(req, res, m, action.split(".")[1]);
    else throw new HttpError(404, "Not found");
    return true;
  }
};
