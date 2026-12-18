const API="http://127.0.0.1:8766/api";
const folderSelect=document.querySelector("#folder-select");
const feedback=document.querySelector("#feedback");
const saveButton=document.querySelector("#save-now");
const insertButton=document.querySelector("#insert-context");
const deleteFolderButton=document.querySelector("#delete-folder");
let activeTab=null;
let folders=[];

function message(text,error=false){feedback.textContent=text;feedback.classList.toggle("error",error)}
function userFacingError(error){
  const text=String(error?.message||error||"Threadline could not complete that action.");
  if(/extension context invalidated/i.test(text)){
    return "Chrome reloaded Threadline while this chat tab was open. Refresh the ChatGPT tab, then try again.";
  }
  return text;
}
async function api(path,options={}){
  const response=await fetch(`${API}/${path}`,{headers:{"Content-Type":"application/json"},...options});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||"Could not reach Threadline.");
  return data;
}
function folderDropdown(selected){
  folderSelect.innerHTML=folders.map(folder=>`<option value="${folder.id}">${escapeHtml(folder.name)}${folder.id==="inbox"?" · default":""}</option>`).join("");
  if(folders.some(folder=>folder.id===selected))folderSelect.value=selected;
  deleteFolderButton.disabled=folderSelect.value==="inbox"||!folderSelect.value;
}
function escapeHtml(value){return String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]))}
async function ensureContentScript(){
  const version=chrome.runtime.getManifest().version;
  const [{result:ready}]=await chrome.scripting.executeScript({
    target:{tabId:activeTab.id},
    args:[version],
    func:(version)=>window.__threadlineVersion===version
      &&typeof window.threadlineExtractConversation==="function"
      &&typeof window.threadlineInsertContext==="function"
  });
  if(!ready)await chrome.scripting.executeScript({target:{tabId:activeTab.id},files:["content.js"]});
}
async function getTabInfo(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  activeTab=tab;
  const label=document.querySelector("#page-label");
  if(!tab?.url||!(/chatgpt\.com|chat\.openai\.com|gemini\.google\.com/.test(tab.url))){
    label.textContent="Open a ChatGPT or Gemini conversation";
    document.querySelector(".state-dot").classList.add("off");
    saveButton.disabled=true;
    insertButton.disabled=true;
    return;
  }
  label.textContent=`Ready on ${tab.url.includes("gemini.google.com")?"Gemini":"ChatGPT"}`;
}
async function load(){
  try{
    folders=await api("folders");
    const settings=await chrome.storage.local.get(["selectedFolder","autoSave"]);
    folderDropdown(settings.selectedFolder||"inbox");
    document.querySelector("#auto-save").checked=Boolean(settings.autoSave);
    const latest=await api("conversations");
    const recent=document.querySelector("#recent-list");
    recent.innerHTML=latest.slice(0,5).map(item=>`<a class="recent-item" href="${escapeHtml(item.source_url)}" target="_blank"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.folder_name)} · ${new Date(item.updated_at*1000).toLocaleDateString()}</small></a>`).join("")||'<div class="empty">Nothing saved yet. Save a conversation and its latest summary will show up here.</div>';
  }catch(error){message("Start the local app first (run start.ps1).",true)}
}
folderSelect.addEventListener("change",()=>{
  chrome.storage.local.set({selectedFolder:folderSelect.value});
  deleteFolderButton.disabled=folderSelect.value==="inbox"||!folderSelect.value;
});
document.querySelector("#auto-save").addEventListener("change",event=>chrome.storage.local.set({autoSave:event.target.checked}));
document.querySelector("#new-folder").addEventListener("click",()=>{
  const row=document.querySelector("#new-folder-row");
  row.hidden=!row.hidden;
  if(!row.hidden)document.querySelector("#new-folder-name").focus();
});
document.querySelector("#create-folder").addEventListener("click",async()=>{
  const input=document.querySelector("#new-folder-name");
  const name=input.value.trim();
  if(!name){message("Type a folder name first.",true);return}
  try{
    const folder=await api("folders",{method:"POST",body:JSON.stringify({name})});
    folders.push(folder);folderDropdown(folder.id);
    await chrome.storage.local.set({selectedFolder:folder.id});
    input.value="";document.querySelector("#new-folder-row").hidden=true;
    message(`Created “${folder.name}”.`);
  }catch(error){message(error.message,true)}
});
deleteFolderButton.addEventListener("click",async()=>{
  const folder=folders.find(item=>item.id===folderSelect.value);
  if(!folder||folder.id==="inbox")return;
  const count=Number(folder.count)||0;
  const detail=count===1?"1 saved conversation":`${count} saved conversations`;
  if(!window.confirm(`Delete “${folder.name}” and its ${detail}?\n\nThis cannot be undone.`))return;
  deleteFolderButton.disabled=true;
  try{
    const result=await api(`folders/${encodeURIComponent(folder.id)}`,{method:"DELETE"});
    await chrome.storage.local.set({selectedFolder:"inbox"});
    await load();
    message(`Deleted “${result.name}” and ${result.deletedMemories} saved ${result.deletedMemories===1?"conversation":"conversations"}.`);
  }catch(error){
    message(error.message,true);
    folderDropdown(folderSelect.value);
  }finally{
    deleteFolderButton.disabled=folderSelect.value==="inbox";
  }
});
saveButton.addEventListener("click",async()=>{
  saveButton.disabled=true;message("Reading this conversation…");
  try{
    await ensureContentScript();
    const [{result}]=await chrome.scripting.executeScript({
      target:{tabId:activeTab.id},
      func:()=>window.threadlineExtractConversation({scanHistory:true})
    });
    if(!result||!result.messages?.length)throw new Error("I couldn't read messages on this page. Refresh the chat tab and try again.");
    const record=await api("conversations",{method:"POST",body:JSON.stringify({
      provider:activeTab.url.includes("gemini.google.com")?"Gemini":"ChatGPT",
      sourceUrl:activeTab.url,
      title:(activeTab.title||"").replace(/\s*[|–-]\s*(ChatGPT|Gemini).*$/i,"").trim(),
      folderId:folderSelect.value,
      messages:result.messages,
      capture:result.capture
    })});
    if(result.capture?.truncated||result.capture?.omittedMessages){
      message(`Saved ${result.messages.length} messages to ${record.folder_name}. Some very large content exceeded the capture limit; keep the chat open and save again.`,true);
    }else if(result.capture?.fallback){
      message(`Saved the visible chat text to ${record.folder_name}, but this page did not expose speaker labels. Scroll through the chat to load its history, then save again for a fuller capture.`,true);
    }else if(!result.capture?.complete){
      message(`Saved ${result.messages.length} messages to ${record.folder_name}. Check that the full chat history loaded before saving.`,true);
    }else{
      message(`Saved ${result.messages.length} messages to ${record.folder_name}.`);
    }
    await load();
  }catch(error){message(userFacingError(error),true)}
  finally{saveButton.disabled=false}
});
insertButton.addEventListener("click",async()=>{
  insertButton.disabled=true;
  message("Preparing folder context…");
  try{
    await ensureContentScript();
    const folder=folders.find(item=>item.id===folderSelect.value);
    const handoff=await api(`context?folderId=${encodeURIComponent(folderSelect.value)}`);
    if(!handoff.totalMemories)throw new Error(`“${folder?.name||"This folder"}” is empty. Save a conversation to it first.`);
    const [{result}]=await chrome.scripting.executeScript({
      target:{tabId:activeTab.id},
      func:(text)=>window.threadlineInsertContext(text),
      args:[handoff.text]
    });
    if(!result?.ok)throw new Error(result?.error||"Could not find the chat input. Click in the message box and try again.");
    const coverage=`${handoff.includedTranscripts} transcripts, ${handoff.completeTranscripts} marked as complete`;
    const omitted=handoff.omittedSummaries
      ?` ${handoff.omittedSummaries} summaries did not fit.`
      :"";
    message(`Sent ${handoff.includedSummaries} of ${handoff.totalMemories} summaries and ${coverage} from ${folder?.name||"the folder"}.${omitted} You can ask your next question now.`);
  }catch(error){message(userFacingError(error),true)}
  finally{insertButton.disabled=false}
});
getTabInfo();load();
