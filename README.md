# Threadline — Agentic Memory prototype

A local-first prototype with a Chrome extension, a small web workspace, and a SQLite database. It uses Node.js 22 or newer, with no extra packages to install. Saved summaries, captured conversation text, and folder names remain in `data/agentic-memory.sqlite3` on this computer.

## Start the local app

From PowerShell in this folder:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\start.ps1
```

This applies only to the current PowerShell process and does not change your system-wide execution policy.
You can also launch `start.cmd`; it applies the bypass only to its child PowerShell process. If Threadline is already running, the launcher will tell you and leave the existing server alone.

Open [http://127.0.0.1:8766](http://127.0.0.1:8766) for the home page and [http://127.0.0.1:8766/app](http://127.0.0.1:8766/app) for the memory workspace. Keep the PowerShell window open while using the extension.

## Load the Chrome extension

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Choose **Load unpacked**.
4. Select this project's `extension` folder.
5. Pin Threadline, open a ChatGPT or Gemini conversation, then click the extension icon.
6. Choose a folder from the dropdown, use `+` to create one, or use `×` to delete the selected folder. Deleting removes the conversations saved in that folder too; **Inbox** cannot be deleted. Press **Save / update conversation**.
7. To start a new chat with a folder's memory, select that folder and press **Send folder context to this chat**. Threadline sends the saved context as a message; the assistant is asked to acknowledge it and wait for your next question.

The install page's download button provides `extension.zip`; unzip it and load the extracted `extension` folder in Chrome.
After reloading or updating the extension in `chrome://extensions`, refresh any already-open ChatGPT or Gemini tabs so they receive the new content script.

## What it does

- Reads the rendered ChatGPT or Gemini conversation when you save it. A manual save scrolls through the chat to load older turns before capturing; keep the tab open until it finishes.
- Creates a detailed local summary and stores the complete captured message text and folder metadata in SQLite. The workspace can show or copy the full conversation.
- Creates folders in the extension popup and selects the active save folder there.
- Can update a saved summary after chat activity pauses when **Auto-update this memory** is on.
- Lets you choose a folder in the extension and send its saved context into an open supported chat. You can also copy a folder's summary from the workspace, or open the source conversation.

This prototype only sees conversations rendered in an open supported browser tab. Manual save scans through the page to prompt older turns to load. If the extension reports that content exceeded its capture limit or the history did not fully load, try again after scrolling the chat once from top to bottom. Auto-update merges visible changes; use manual save for a complete history capture.

## Privacy and limits

The local service binds to `127.0.0.1` only. Saved summaries, conversation text, and folder data stay in the project's `data` directory. Conversation text is sent from the extension to the local service only when saving/updating. When you send folder context, that text is sent to the open AI chat just like a message you type yourself. Do not expose this prototype server to a public network.

The prototype does not access other apps or account history. It does not use a cloud AI summarization API; its summary is generated locally from captured messages, and the transcript preserves the captured facts and steps. Memories saved before full-history capture was added should be re-saved from their source chats. Chrome Web Store installation requires publishing and review, so the landing page guides users through developer-mode installation.
