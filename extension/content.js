(() => {
  const previousObserver = window.__threadlineAutoSaveObserver;
  try { previousObserver?.disconnect(); } catch {}
  try { clearTimeout(window.__threadlineAutoSaveTimer); } catch {}
  window.__threadlineContentLoaded = true;
  try { window.__threadlineVersion = chrome.runtime.getManifest().version; } catch {}
  const getProvider=()=>location.hostname.includes("gemini.google.com")?"Gemini":"ChatGPT";
  const MAX_CAPTURE_CHARS=7_000_000;
  const roleSelector='[data-message-author-role="user"],[data-message-author-role="assistant"],user-query,model-response';
  const tidyText=(value)=>(value||"")
    .replace(/\r\n?/g,"\n")
    .split("\n")
    .map(line=>line.replace(/[ \t]+$/g,""))
    .join("\n")
    .replace(/\n{4,}/g,"\n\n\n")
    .trim();
  function attachmentNotes(node){
    const notes=[];
    for(const image of node.querySelectorAll("img[alt]")){
      const alt=tidyText(image.getAttribute("alt"));
      if(alt&&alt.length<300&&!notes.includes(alt))notes.push(alt);
    }
    for(const link of node.querySelectorAll("a[download]")){
      const label=tidyText(link.getAttribute("download")||link.innerText);
      if(label&&label.length<300&&!notes.includes(label))notes.push(`File: ${label}`);
    }
    return notes.length?`\n\n[Attachments: ${notes.join("; ")}]`:"";
  }
  function readMessages(){
    const roleNodes=[...document.querySelectorAll(roleSelector)]
      .filter(node=>!node.closest("nav,header,footer,[role=navigation]"));
    let messages=roleNodes.map(node=>({
      role:node.getAttribute("data-message-author-role")
        ||(node.tagName.toLowerCase()==="user-query"?"user":"assistant"),
      text:tidyText(node.innerText||node.textContent)+attachmentNotes(node)
    })).filter(message=>message.text.length>0);
    if(!messages.length){
      const turnSelector='[data-testid*="conversation-turn"],[data-message-id],[data-turn],article,[role="article"]';
      const turnNodes=[...document.querySelectorAll(turnSelector)]
        .filter(node=>!node.closest("nav,header,footer,[role=navigation]"))
        .filter(node=>!node.parentElement?.closest(turnSelector));
      messages=turnNodes.map(node=>{
        const author=node.querySelector("[data-message-author-role]");
        const explicitRole=[node.getAttribute("data-turn"),node.getAttribute("data-author"),
          node.getAttribute("data-role"),author?.getAttribute("data-message-author-role")]
          .find(value=>/^(user|human|assistant)$/i.test(value||""));
        const hint=`${node.getAttribute("data-testid")||""} ${node.className||""} ${node.getAttribute("data-turn")||""}`;
        return {
          role:(explicitRole||(/user|human/i.test(hint)?"user":"assistant")).toLowerCase(),
          text:tidyText(node.innerText||node.textContent)+attachmentNotes(node)
        };
      }).filter(message=>message.text.length>0);
    }
    if(!messages.length){
      const main=document.querySelector("main")||document.body;
      const copy=main?.cloneNode(true);
      copy?.querySelectorAll('nav,header,footer,aside,button,form,textarea,input,select,[contenteditable="true"],[role="textbox"],[role="navigation"],[data-testid*="composer"]').forEach(node=>node.remove());
      const ignored=/^(copy|edit|retry|regenerate|share|good response|bad response|read aloud|listen|stop generating|continue generating|more actions|new chat|search chats|explore gpts)$/i;
      const text=tidyText(copy?.innerText||copy?.textContent)
        .split("\n")
        .filter(line=>line&&!ignored.test(line))
        .filter(line=>!/^ChatGPT can make mistakes\b/i.test(line))
        .join("\n")
        .trim();
      if(text.length>24)messages=[{role:"assistant",text,fallback:true}];
    }
    return messages;
  }
  function mergeBatches(existing,incoming){
    if(!existing.length)return incoming;
    if(!incoming.length)return existing;
    const matches=(left,right)=>{
      if(left.role!==right.role)return false;
      if(left.text===right.text)return true;
      const shorter=left.text.length<=right.text.length?left.text:right.text;
      const longer=left.text.length>right.text.length?left.text:right.text;
      return shorter.length>=80&&longer.startsWith(shorter);
    };
    for(let start=0;start<=incoming.length-existing.length;start++){
      if(existing.every((message,index)=>matches(message,incoming[start+index])))return incoming;
    }
    for(let start=0;start<=existing.length-incoming.length;start++){
      if(incoming.every((message,index)=>matches(existing[start+index],message))){
        const merged=existing.slice();
        incoming.forEach((message,index)=>{
          const at=start+index;
          if(message.text.length>merged[at].text.length)merged[at]=message;
        });
        return merged;
      }
    }
    let overlap=Math.min(existing.length,incoming.length);
    while(overlap>0&&!existing.slice(-overlap).every((message,index)=>matches(message,incoming[index])))overlap--;
    if(overlap){
      const merged=existing.slice();
      incoming.slice(0,overlap).forEach((message,index)=>{
        const at=merged.length-overlap+index;
        if(message.text.length>merged[at].text.length)merged[at]=message;
      });
      return [...merged,...incoming.slice(overlap)];
    }
    return [...existing,...incoming];
  }
  async function waitForRender(){await new Promise(resolve=>setTimeout(resolve,220))}
  function findScrollContainer(start){
    let best=null;
    let bestMessageCount=0;
    for(let node=start?.parentElement;node&&node!==document.body;node=node.parentElement){
      const style=getComputedStyle(node);
      if(/auto|scroll/.test(`${style.overflowY} ${style.overflow}`)&&node.scrollHeight>node.clientHeight+120){
        const count=node.querySelectorAll(roleSelector).length;
        if(count>bestMessageCount){best=node;bestMessageCount=count}
      }
    }
    return best;
  }
  async function extract({scanHistory=false}={}){
    let messages=readMessages();
    let scanned=1;
    let reachedEnd=false;
    if(scanHistory){
      const first=document.querySelector(roleSelector);
      const scroller=findScrollContainer(first);
      const originalTop=scroller?scroller.scrollTop:window.scrollY;
      const scrollTo=(top)=>{
        if(scroller)scroller.scrollTop=top;
        else window.scrollTo(0,top);
      };
      try{
        scrollTo(0);
        await waitForRender();
        messages=readMessages();
        let previous=-1;
        let stagnant=0;
        for(let turn=0;turn<600;turn++){
          const position=scroller?scroller.scrollTop:window.scrollY;
          const maximum=scroller?scroller.scrollHeight-scroller.clientHeight:
            document.documentElement.scrollHeight-window.innerHeight;
          if(position>=maximum-4){reachedEnd=true;break}
          const step=Math.max(240,Math.floor((scroller?.clientHeight||window.innerHeight)*0.72));
          scrollTo(Math.min(maximum,position+step));
          await waitForRender();
          messages=mergeBatches(messages,readMessages());
          scanned++;
          const current=scroller?scroller.scrollTop:window.scrollY;
          if(current===previous){stagnant++;if(stagnant>=4){reachedEnd=false;break}}
          else stagnant=0;
          previous=current;
          if(messages.reduce((sum,message)=>sum+message.text.length,0)>MAX_CAPTURE_CHARS)break;
        }
        const finalPosition=scroller?scroller.scrollTop:window.scrollY;
        const finalMaximum=scroller?scroller.scrollHeight-scroller.clientHeight:
          document.documentElement.scrollHeight-window.innerHeight;
        if(finalPosition>=finalMaximum-4)reachedEnd=true;
      }finally{
        scrollTo(originalTop);
      }
    }
    const totalChars=messages.reduce((sum,message)=>sum+message.text.length,0);
    let omittedMessages=0;
    let bounded=[];
    let remaining=MAX_CAPTURE_CHARS;
    for(const message of messages){
      if(message.text.length<=remaining){
        bounded.push(message);
        remaining-=message.text.length;
      }else{
        omittedMessages++;
      }
    }
    return {
      messages:bounded,
      provider:getProvider(),
      capture:{
        complete:Boolean(scanHistory&&reachedEnd&&omittedMessages===0&&totalChars<=MAX_CAPTURE_CHARS),
        scanned,
        omittedMessages,
        totalMessages:messages.length,
        truncated:totalChars>MAX_CAPTURE_CHARS,
        fallback:messages.some(message=>message.fallback)
      }
    };
  }
  window.threadlineExtractConversation=extract;
  window.threadlineInsertContext=async(text)=>{
    try{
      const composerSelectors=[
        '#prompt-textarea',
        '[contenteditable="true"][data-testid*="composer"]',
        '[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"][data-placeholder]',
        'div[contenteditable="true"]',
        'textarea'
      ];
      const composer=composerSelectors
        .flatMap(selector=>[...document.querySelectorAll(selector)])
        .find(node=>node.getClientRects().length&&!node.closest("nav,header,footer"));
      if(!composer)return {ok:false,error:"Could not find the chat input. Click in the message box and try again."};
      const existingText=tidyComposerText(composer);
      if(existingText)return {ok:false,error:"Clear the chat box first. Threadline sends the memory context before your next question."};
      composer.focus();
      if(composer instanceof HTMLTextAreaElement||composer instanceof HTMLInputElement){
        const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(composer),"value")?.set;
        if(setter)setter.call(composer,text);else composer.value=text;
        composer.setSelectionRange(text.length,text.length);
        composer.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));
      }else{
        const selection=window.getSelection();
        const range=document.createRange();
        range.selectNodeContents(composer);
        range.collapse(false);
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.execCommand("insertText",false,text);
        composer.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:text}));
      }
      const sendSelectors=[
        'button[data-testid="send-button"]',
        'button[aria-label*="Send" i]',
        'button[aria-label*="Submit" i]',
        'button[type="submit"]'
      ];
      for(let attempt=0;attempt<20;attempt++){
        const sendButton=sendSelectors
          .flatMap(selector=>[...document.querySelectorAll(selector)])
          .find(button=>button.getClientRects().length&&!button.disabled
            &&!button.getAttribute("aria-disabled")?.match(/true/i));
        if(sendButton){
          sendButton.click();
          return {ok:true,sent:true};
        }
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      return {ok:false,error:"The context is in the chat box, but I couldn't send it. Click Send in the chat to continue."};
    }catch(error){
      if(/extension context invalidated/i.test(String(error?.message||error))){
        return {ok:false,error:"Extension context invalidated. Refresh this ChatGPT tab, then try again."};
      }
      return {ok:false,error:String(error?.message||error||"Could not insert folder context.")};
    }
  };
  function tidyComposerText(composer){
    return (composer instanceof HTMLTextAreaElement||composer instanceof HTMLInputElement
      ?composer.value:composer.innerText||"").trim();
  }
  let timer;
  const scheduleAutoSave=()=>{
    clearTimeout(timer);
    timer=setTimeout(async()=>{
      try{
        if(!chrome?.runtime?.id)return;
        const {autoSave,selectedFolder}=await chrome.storage.local.get(["autoSave","selectedFolder"]);
        if(!autoSave||!chrome?.runtime?.id)return;
        const data=await extract();
        if(!data.messages.length)return;
        await fetch("http://127.0.0.1:8766/api/conversations",{
          method:"POST",
          headers:{"Content-Type":"application/json"},
          body:JSON.stringify({
            provider:getProvider(),
            sourceUrl:location.href,
            title:document.title.replace(/\s*[|–-]\s*(ChatGPT|Gemini).*$/i,"").trim(),
            folderId:selectedFolder||"inbox",
            messages:data.messages,
            capture:{...data.capture,complete:false}
          })
        });
      }catch(error){
        if(/extension context invalidated/i.test(String(error?.message||error)))return;
        console.debug("Threadline could not sync this update.",error);
      }
    },12000);
    window.__threadlineAutoSaveTimer=timer;
  };
  const observer=new MutationObserver(scheduleAutoSave);
  observer.observe(document.body,{childList:true,subtree:true,characterData:true});
  window.__threadlineAutoSaveObserver=observer;
})();
