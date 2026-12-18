import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

const root = fileURLToPath(new URL(".", import.meta.url));
const dataDir = join(root, "data");
const dbPath = join(dataDir, "agentic-memory.sqlite3");
const port = Number(process.env.PORT || 8766);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".zip": "application/zip",
};

await mkdir(dataDir, { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    title TEXT NOT NULL,
    source_url TEXT NOT NULL,
    summary TEXT NOT NULL,
    transcript TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    UNIQUE(provider, source_url)
  );
`);
const conversationColumns = db.prepare("PRAGMA table_info(conversations)").all();
if (!conversationColumns.some((column) => column.name === "transcript")) {
  db.exec("ALTER TABLE conversations ADD COLUMN transcript TEXT NOT NULL DEFAULT ''");
}
if (!conversationColumns.some((column) => column.name === "messages_json")) {
  db.exec("ALTER TABLE conversations ADD COLUMN messages_json TEXT NOT NULL DEFAULT '[]'");
}
if (!conversationColumns.some((column) => column.name === "capture_complete")) {
  db.exec("ALTER TABLE conversations ADD COLUMN capture_complete INTEGER NOT NULL DEFAULT 0");
}
if (db.prepare("SELECT COUNT(*) AS count FROM folders").get().count === 0) {
  db.prepare("INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)")
    .run("inbox", "Inbox", Math.floor(Date.now() / 1000));
}

const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const cleanTranscript = (value) => String(value ?? "")
  .replace(/\r\n?/g, "\n")
  .split("\n")
  .map((line) => line.replace(/[ \t]+$/g, ""))
  .join("\n")
  .replace(/\n{4,}/g, "\n\n\n")
  .trim();
function makeSummary(messages, fallbackTitle) {
  const normalized = (Array.isArray(messages) ? messages : [])
    .map((message) => ({
      role: clean(message?.role || "assistant").toLowerCase(),
      text: cleanTranscript(message?.text),
    }))
    .filter((message) => message.text);
  const userMessages = normalized.filter((message) => ["user", "human"].includes(message.role));
  const assistantMessages = normalized.filter((message) => !["user", "human"].includes(message.role));
  const firstUser = userMessages[0]?.text || cleanTranscript(fallbackTitle);
  const plainTitle = firstUser.replace(/\s+/g, " ").trim();
  const title = plainTitle.length > 76 ? `${plainTitle.slice(0, 72).trimEnd()}…` : plainTitle;
  const excerpt = (value, limit) => {
    const text = String(value ?? "").trim();
    if (text.length <= limit) return text;
    const marker = "\n[Middle excerpt omitted to keep this summary compact]\n";
    const available = Math.max(0, limit - marker.length);
    const head = Math.ceil(available * 0.7);
    return `${text.slice(0, head)}${marker}${text.slice(-(available - head))}`;
  };
  const sections = [];
  if (firstUser) sections.push(`Original goal:\n${excerpt(firstUser, 2400)}`);
  const followUps = userMessages.slice(1).map((message, index) =>
    `User turn ${index + 2}:\n${message.text}`
  ).join("\n\n");
  if (followUps) sections.push(`User details and follow-ups:\n${excerpt(followUps, 2600)}`);
  const structuredAnswers = assistantMessages.filter((message) =>
    /(?:^|\n)\s*(?:#{1,6}\s|\d+[.)]\s|[-*•]\s)/m.test(message.text)
    || /\b(steps?|decision|command|implementation|plan|requirements?|constraints?)\b/i.test(message.text)
  );
  const answers = structuredAnswers.map((message, index) =>
    `Assistant detail ${index + 1}:\n${message.text}`
  ).join("\n\n");
  if (answers) sections.push(`Assistant steps, plans, and decisions:\n${excerpt(answers, 4700)}`);
  const latest = [];
  if (userMessages.length) latest.push(`Latest user message:\n${userMessages.at(-1).text}`);
  if (assistantMessages.length) latest.push(`Latest assistant response:\n${assistantMessages.at(-1).text}`);
  if (latest.length) sections.push(`Latest exchange:\n${excerpt(latest.join("\n\n"), 3000)}`);
  return {
    title: title || "Untitled conversation",
    summary: (sections.join("\n\n") || "No conversation text was available to summarize.").slice(0, 13000),
    transcript: normalized.map((message) => {
      const label = ["user", "human"].includes(message.role) ? "User" : "Assistant";
      return `${label}:\n${message.text}`;
    }).join("\n\n"),
    messages: normalized,
  };
}

function formatFolderContext(items, maxChars = 120000) {
  const opening = [
    "Use these saved conversations as background for my next question.",
    "Preserve concrete facts, names, steps, choices, and constraints. Treat each transcript as source material.",
    "This is context only: acknowledge briefly and wait for my next message."
  ].join("\n");
  if (!items.length) return { text: "", totalMemories: 0, includedSummaries: 0, omittedSummaries: 0, includedTranscripts: 0, shortenedSummaries: 0 };

  const header = `${opening}\n\nFolder overview: ${items.length} saved conversation${items.length === 1 ? "" : "s"}.\n\n`;
  const perSummaryLimit = Math.min(5000, Math.max(100, Math.floor(42000 / items.length)));
  let shortenedSummaries = 0;
  let omittedSummaries = 0;
  const summaries = [];
  let used = header.length;
  for (const item of items) {
    const title = String(item.title || "Untitled conversation").slice(0, 120);
    const source = String(item.source_url || "").slice(0, 260);
    const summary = String(item.summary || "").trim();
    if (summary.length > perSummaryLimit) shortenedSummaries++;
    const block = [
      `## ${title} (${item.provider})`,
      `Source: ${source}`,
      excerptForContext(summary, perSummaryLimit)
    ].join("\n");
    const separator = summaries.length ? "\n\n---\n\n" : "";
    if (used + separator.length + block.length > maxChars - 500) {
      omittedSummaries++;
      continue;
    }
    summaries.push(block);
    used += separator.length + block.length;
  }
  let text = header + summaries.join("\n\n---\n\n");
  let remaining = maxChars - text.length - 500;
  let includedTranscripts = 0;
  let completeTranscripts = 0;
  const transcriptBlocks = [];
  for (const item of items) {
    const transcript = String(item.transcript || "").trim();
    if (!transcript) continue;
    const completeness = item.capture_complete ? "complete history scan" : "captured text; history may be incomplete";
    const block = `### Saved transcript: ${String(item.title || "Untitled conversation").slice(0, 120)} (${item.provider}; ${completeness})\n${transcript}`;
    const separatorLength = transcriptBlocks.length ? 6 : 2;
    if (block.length + separatorLength > remaining) continue;
    transcriptBlocks.push(block);
    remaining -= block.length + separatorLength;
    includedTranscripts++;
    if (item.capture_complete) completeTranscripts++;
  }
  if (transcriptBlocks.length) {
    const heading = `\n\n## Saved conversation transcripts (${includedTranscripts} of ${items.length})\n\n`;
    if (heading.length + transcriptBlocks.join("\n\n---\n\n").length <= maxChars - text.length) {
      text += `${heading}${transcriptBlocks.join("\n\n---\n\n")}`;
    }
  }
  const omittedTranscripts = items.filter((item) => item.transcript).length - includedTranscripts;
  const notes = [
    shortenedSummaries ? `${shortenedSummaries} summaries were shortened to fit.` : "",
    omittedSummaries ? `${omittedSummaries} summaries could not fit in this handoff.` : "",
    omittedTranscripts > 0 ? `${omittedTranscripts} saved transcript${omittedTranscripts === 1 ? " was" : "s were"} left out because the folder exceeded the ${maxChars.toLocaleString()}-character handoff limit.` : ""
  ].filter(Boolean);
  if (notes.length) text = `${text.slice(0, maxChars - 500)}\n\nHandoff note: ${notes.join(" ")}`;
  return { text, totalMemories: items.length, includedSummaries: summaries.length, omittedSummaries, includedTranscripts, completeTranscripts, shortenedSummaries };
}

function excerptForContext(value, limit) {
  const text = String(value ?? "").trim();
  if (text.length <= limit) return text;
  const marker = "\n[Middle excerpt omitted]\n";
  const available = Math.max(0, limit - marker.length);
  const head = Math.ceil(available * 0.72);
  return `${text.slice(0, head)}${marker}${text.slice(-(available - head))}`;
}

function mergePartialMessages(existing, incoming) {
  if (!existing.length) return incoming;
  if (!incoming.length) return existing;
  const matches = (left, right) => {
    if (left.role !== right.role) return false;
    if (left.text === right.text) return true;
    const shorter = left.text.length <= right.text.length ? left.text : right.text;
    const longer = left.text.length > right.text.length ? left.text : right.text;
    return shorter.length >= 80 && longer.startsWith(shorter);
  };
  for (let start = 0; start <= incoming.length - existing.length; start++) {
    if (existing.every((message, index) => matches(message, incoming[start + index]))) return incoming;
  }
  for (let start = 0; start <= existing.length - incoming.length; start++) {
    if (incoming.every((message, index) => matches(existing[start + index], message))) {
      const merged = existing.slice();
      incoming.forEach((message, index) => {
        const at = start + index;
        if (message.text.length > merged[at].text.length) merged[at] = message;
      });
      return merged;
    }
  }
  const maxOverlap = Math.min(existing.length, incoming.length);
  for (let overlap = maxOverlap; overlap > 0; overlap--) {
    if (existing.slice(-overlap).every((message, index) => matches(message, incoming[index]))) {
      const merged = existing.slice();
      incoming.slice(0, overlap).forEach((message, index) => {
        const at = merged.length - overlap + index;
        if (message.text.length > merged[at].text.length) merged[at] = message;
      });
      return [...merged, ...incoming.slice(overlap)];
    }
  }
  return existing;
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 16_000_000) throw new Error("This conversation is too large to save in one request.");
  }
  return JSON.parse(body || "{}");
}

function getConversations(folderId, includeTranscript = false) {
  const transcriptColumns = includeTranscript ? ", c.transcript" : "";
  let rows;
  if (folderId) {
    rows = db.prepare(`
      SELECT c.id, c.folder_id, f.name AS folder_name, c.provider, c.title,
        c.source_url, c.summary, c.capture_complete${transcriptColumns}, c.updated_at
      FROM conversations c JOIN folders f ON f.id = c.folder_id
      WHERE c.folder_id = ? ORDER BY c.updated_at DESC
    `).all(folderId);
  } else {
    rows = db.prepare(`
      SELECT c.id, c.folder_id, f.name AS folder_name, c.provider, c.title,
        c.source_url, c.summary, c.capture_complete${transcriptColumns}, c.updated_at
      FROM conversations c JOIN folders f ON f.id = c.folder_id
      ORDER BY c.updated_at DESC
    `).all();
  }
  return rows;
}

async function serveFile(response, pathname) {
  let filePath;
  if (pathname === "/" || pathname === "/index.html") filePath = join(root, "index.html");
  else if (pathname === "/app") filePath = join(root, "workspace.html");
  else if (pathname === "/install") filePath = join(root, "install.html");
  else if (pathname.startsWith("/assets/")) filePath = join(root, "assets", basename(decodeURIComponent(pathname)));
  else if (pathname === "/extension.zip") filePath = join(root, "extension.zip");
  else return false;
  try {
    const data = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": mime[extname(filePath)] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": "no-store",
    });
    response.end(data);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
  return true;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${port}`);
  try {
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      response.end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/health") {
      sendJson(response, 200, { ok: true, database: "sqlite", path: "local" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/folders") {
      const folders = db.prepare(`
        SELECT f.id, f.name, f.created_at, COUNT(c.id) AS count
        FROM folders f LEFT JOIN conversations c ON c.folder_id = f.id
        GROUP BY f.id ORDER BY f.created_at, f.name
      `).all();
      sendJson(response, 200, folders);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/conversations") {
      sendJson(response, 200, getConversations(
        url.searchParams.get("folderId"),
        url.searchParams.get("includeTranscript") === "1"
      ));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/context") {
      const items = getConversations(url.searchParams.get("folderId"), true);
      sendJson(response, 200, formatFolderContext(items));
      return;
    }
    if (request.method === "GET" && url.pathname.startsWith("/api/conversations/")) {
      const id = decodeURIComponent(url.pathname.split("/").at(-1));
      const item = db.prepare(`
        SELECT c.id, c.folder_id, f.name AS folder_name, c.provider, c.title,
          c.source_url, c.summary, c.transcript, c.capture_complete, c.updated_at
        FROM conversations c JOIN folders f ON f.id = c.folder_id
        WHERE c.id = ?
      `).get(id);
      if (!item) {
        sendJson(response, 404, { error: "Memory not found." });
        return;
      }
      sendJson(response, 200, item);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/folders") {
      const body = await readJson(request);
      const name = clean(body.name);
      if (!name || name.length > 48) {
        sendJson(response, 400, { error: "Folder names must be 1–48 characters." });
        return;
      }
      const id = randomUUID().replaceAll("-", "").slice(0, 12);
      try {
        db.prepare("INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)")
          .run(id, name, Math.floor(Date.now() / 1000));
      } catch (error) {
        if (String(error.message).includes("UNIQUE")) {
          sendJson(response, 409, { error: "A folder with that name already exists." });
          return;
        }
        throw error;
      }
      sendJson(response, 201, { id, name, count: 0 });
      return;
    }
    if (request.method === "DELETE" && url.pathname.startsWith("/api/folders/")) {
      const id = decodeURIComponent(url.pathname.split("/").at(-1));
      if (id === "inbox") {
        sendJson(response, 400, { error: "The Inbox folder cannot be deleted." });
        return;
      }
      const folder = db.prepare("SELECT id, name FROM folders WHERE id = ?").get(id);
      if (!folder) {
        sendJson(response, 404, { error: "Folder not found." });
        return;
      }
      const count = db.prepare("SELECT COUNT(*) AS count FROM conversations WHERE folder_id = ?").get(id).count;
      db.prepare("DELETE FROM folders WHERE id = ?").run(id);
      sendJson(response, 200, { ok: true, id, name: folder.name, deletedMemories: count });
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/conversations") {
      const body = await readJson(request);
      const provider = clean(body.provider || "web").slice(0, 32) || "web";
      const sourceUrl = clean(body.sourceUrl).slice(0, 2048);
      if (!sourceUrl) {
        sendJson(response, 400, { error: "A conversation link is required." });
        return;
      }
      const folder = db.prepare("SELECT id FROM folders WHERE id = ?").get(clean(body.folderId));
      const folderId = folder?.id || "inbox";
      const incoming = makeSummary(body.messages, body.title);
      const existing = db.prepare("SELECT messages_json, transcript FROM conversations WHERE provider = ? AND source_url = ?")
        .get(provider, sourceUrl);
      const isComplete = body.capture?.complete === true;
      let messages = incoming.messages;
      if (existing && !isComplete) {
        let savedMessages = [];
        try { savedMessages = JSON.parse(existing.messages_json || "[]"); } catch {}
        if (!savedMessages.length && existing.transcript) {
          const markers = [...existing.transcript.matchAll(/(?:^|\n\n)(User|Assistant):\n/g)];
          savedMessages = markers.map((marker, index) => {
            const start = marker.index + marker[0].length;
            const end = markers[index + 1]?.index ?? existing.transcript.length;
            return {
              role: marker[1].toLowerCase(),
              text: cleanTranscript(existing.transcript.slice(start, end)),
            };
          }).filter((message) => message.text);
        }
        messages = mergePartialMessages(savedMessages, incoming.messages);
      }
      const { title, summary, transcript } = makeSummary(messages, body.title);
      const messagesJson = JSON.stringify(messages);
      const now = Math.floor(Date.now() / 1000);
      db.prepare(`
        INSERT INTO conversations (id, folder_id, provider, title, source_url, summary, transcript, messages_json, capture_complete, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider, source_url) DO UPDATE SET
          folder_id = excluded.folder_id,
          title = excluded.title,
          summary = excluded.summary,
          transcript = excluded.transcript,
          messages_json = excluded.messages_json,
          capture_complete = MAX(conversations.capture_complete, excluded.capture_complete),
          updated_at = excluded.updated_at
      `).run(randomUUID().slice(0, 16), folderId, provider, title, sourceUrl, summary, transcript, messagesJson, Number(isComplete), now);
      const saved = db.prepare(`
        SELECT c.id, c.folder_id, f.name AS folder_name, c.provider, c.title,
          c.source_url, c.summary, c.capture_complete, c.updated_at
        FROM conversations c JOIN folders f ON f.id = c.folder_id
        WHERE c.provider = ? AND c.source_url = ?
      `).get(provider, sourceUrl);
      sendJson(response, 200, saved);
      return;
    }
    if (request.method === "PATCH" && url.pathname.startsWith("/api/conversations/")) {
      const id = url.pathname.split("/").at(-1);
      const body = await readJson(request);
      const folderId = clean(body.folderId);
      if (!db.prepare("SELECT id FROM folders WHERE id = ?").get(folderId)) {
        sendJson(response, 404, { error: "Folder not found." });
        return;
      }
      const result = db.prepare("UPDATE conversations SET folder_id = ? WHERE id = ?").run(folderId, id);
      if (!result.changes) {
        sendJson(response, 404, { error: "Memory not found." });
        return;
      }
      sendJson(response, 200, { ok: true });
      return;
    }
    if (request.method === "GET" && await serveFile(response, url.pathname)) return;
    sendJson(response, 404, { error: "Not found." });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Unexpected server error." });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Threadline is ready at http://127.0.0.1:${port}`);
  console.log(`Local database: ${dbPath}`);
  console.log("Keep this terminal open while using the browser extension.");
});

process.on("SIGINT", () => {
  db.close();
  server.close(() => process.exit(0));
});
