const API = "";
let selectedFolder = null;
let folders = [];
let memories = [];

async function request(path, options={}) {
  const response = await fetch(`${API}/api/${path}`, {
    headers: {"Content-Type":"application/json"},
    ...options
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}
function toast(message) {
  const node = document.querySelector("#toast");
  node.textContent = message;
  node.classList.add("show");
  setTimeout(()=>node.classList.remove("show"),2200);
}
function renderFolders() {
  const list = document.querySelector("#folder-list");
  const allButton = `<button class="folder-button ${selectedFolder===null?"active":""}" data-folder="">All memories <span>${memories.length}</span></button>`;
  list.innerHTML = allButton + folders.map(folder=>`
    <button class="folder-button ${selectedFolder===folder.id?"active":""}" data-folder="${folder.id}">
      <span>▱ &nbsp;${escapeHtml(folder.name)}</span><span>${folder.count}</span>
    </button>`).join("");
  list.querySelectorAll("[data-folder]").forEach(button=>button.addEventListener("click",()=>{
    selectedFolder=button.dataset.folder||null;
    render();
  }));
}
function renderMemories() {
  const visible = selectedFolder ? memories.filter(item=>item.folder_id===selectedFolder) : memories;
  const folder = folders.find(item=>item.id===selectedFolder);
  document.querySelector("#folder-title").textContent = folder?.name || "All memories";
  document.querySelector("#folder-caption").textContent = folder ? `${folder.count} saved ${folder.count===1?"conversation":"conversations"} · updated as you go` : "A clear thread through your conversations.";
  const list = document.querySelector("#memory-list");
  const empty = document.querySelector("#empty-state");
  empty.hidden = visible.length > 0;
  list.innerHTML = visible.map(item=>`
    <article class="memory-card-entry">
      <div>
        <div class="entry-meta"><span class="entry-provider">${escapeHtml(item.provider)}</span><span>${new Date(item.updated_at*1000).toLocaleString()}</span><span>·</span><span>${escapeHtml(item.folder_name)}</span><span>·</span><span>${item.capture_complete?"Full history captured":"History scan unconfirmed"}</span></div>
        <h2>${escapeHtml(item.title)}</h2><p class="entry-summary">${escapeHtml(item.summary)}</p>
        <details class="transcript-details" data-memory="${item.id}">
          <summary>View captured conversation</summary>
          <pre class="transcript-view">Loading conversation…</pre>
        </details>
      </div>
      <div class="entry-actions"><a href="${escapeAttr(item.source_url)}" target="_blank" rel="noopener">Open source ↗</a><button data-copy="${item.id}">Copy memory</button></div>
    </article>`).join("");
  list.querySelectorAll(".transcript-details").forEach(details=>details.addEventListener("toggle",async()=>{
    if(!details.open||details.dataset.loaded)return;
    const transcript=details.querySelector(".transcript-view");
    try{
      const item=await request(`conversations/${encodeURIComponent(details.dataset.memory)}`);
      transcript.textContent=item.transcript||"No conversation text was captured. Re-save it from the source chat to capture its messages.";
      details.dataset.loaded="true";
    }catch(error){transcript.textContent=`Could not load this conversation: ${error.message}`}
  }));
  list.querySelectorAll("[data-copy]").forEach(button=>button.addEventListener("click",async()=>{
    const item=memories.find(record=>record.id===button.dataset.copy);
    try{
      const full=await request(`conversations/${encodeURIComponent(item.id)}`);
      await navigator.clipboard.writeText(formatMemory(full));
      toast("Full conversation copied");
    }catch(error){toast(error.message)}
  }));
  const copyFolder=document.querySelector("#copy-folder");
  copyFolder.disabled=visible.length===0;
  copyFolder.style.opacity=visible.length===0?".55":"1";
}
function render(){renderFolders();renderMemories()}
function escapeHtml(value){return String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]))}
function escapeAttr(value){return escapeHtml(value)}
function formatMemory(item){return `Memory: ${item.title}\nSource: ${item.source_url}\n\nSummary:\n${item.summary}\n\nFull conversation:\n${item.transcript||"(No full conversation captured)"}`}
async function refresh(){
  try{
    [folders,memories]=await Promise.all([request("folders"),request("conversations")]);
    render();
  }catch(error){toast(`Could not connect: ${error.message}`)}
}
document.querySelector("#new-folder").addEventListener("click",async()=>{
  const name=prompt("Name your folder");
  if(!name?.trim())return;
  try{
    const folder=await request("folders",{method:"POST",body:JSON.stringify({name:name.trim()})});
    selectedFolder=folder.id;
    await refresh();
    toast("Folder created");
  }catch(error){toast(error.message)}
});
document.querySelector("#copy-folder").addEventListener("click",async()=>{
  const visible=selectedFolder?memories.filter(item=>item.folder_id===selectedFolder):memories;
  if(!visible.length)return;
  try{
    const path=selectedFolder?`context?folderId=${encodeURIComponent(selectedFolder)}`:"context";
    const context=await request(path);
    await navigator.clipboard.writeText(context.text);
    toast(`Folder context copied (${context.totalMemories} memories)`);
  }catch(error){toast(error.message)}
});
refresh();
