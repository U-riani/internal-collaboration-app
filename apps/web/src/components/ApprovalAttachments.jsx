import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Download, Eye, File, LoaderCircle, X } from "lucide-react";
import { downloadFile, fetchFilePreview } from "../lib/api.js";
import { approvalPreviewType, canPreviewApprovalFile, prepareApprovalPreview } from "../lib/approval-file-preview.js";
import { DriveGalleryPhoto } from "./DriveImageGallery.jsx";
import { fileSize } from "./UI.jsx";
import "./approval-file-preview.css";

async function getBytes(entry, signal) {
  return entry.local || fetchFilePreview(entry.id, {signal});
}
async function loadImage(item, signal) {
  const result = await prepareApprovalPreview(await getBytes(item.entry,signal),item.name);
  return result.blob;
}
async function downloadEntry(entry) {
  if (!entry.local) return downloadFile(entry.id,entry.name);
  const url=URL.createObjectURL(entry.local);
  const link=document.createElement("a");
  link.href=url; link.download=entry.name; link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function ContentPreview({entry}) {
  const [state,setState]=useState({loading:true});
  useEffect(()=>{
    const controller=new AbortController();
    let disposed=false, url=null;
    (async()=>{
      try {
        const result=await prepareApprovalPreview(await getBytes(entry,controller.signal),entry.name);
        if(disposed)return;
        if(result.blob)url=URL.createObjectURL(result.blob);
        setState({...result,url});
      } catch(error) {
        if(!disposed)setState({error:error.message || "Could not load this file"});
      }
    })();
    return ()=>{disposed=true;controller.abort();if(url)URL.revokeObjectURL(url);};
  },[entry]);
  if(state.loading)return <div className="approval-preview-status" role="status"><LoaderCircle size={25} className="message-image-loading"/>Loading preview…</div>;
  if(state.error)return <div className="approval-preview-status" role="alert">{state.error}<span>Download the original file instead.</span></div>;
  const mediaError=()=>setState(previous=>({...previous,error:"This media format could not be played in your browser."}));
  if(state.kind==="pdf")return <object className="approval-preview-pdf" data={state.url} type="application/pdf" aria-label={entry.name}><p>PDF preview is unavailable in this browser. Download the original file.</p></object>;
  if(state.kind==="video")return <video className="approval-preview-video" controls playsInline src={state.url} onError={mediaError}/>;
  if(state.kind==="audio")return <audio className="approval-preview-audio" controls src={state.url} onError={mediaError}/>;
  if(state.kind==="sheet")return <div className="approval-preview-document">
    <p className="approval-preview-notice">Read-only preview · First worksheet · Cell values only{state.limited?" · Preview limited to 200 rows and 30 columns":""}</p>
    <div className="approval-preview-table-wrap"><table aria-label="Spreadsheet preview"><tbody>{state.rows.map((row,i)=><tr key={i}><th scope="row">{i+1}</th>{row.map((cell,j)=><td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>
  </div>;
  return <div className="approval-preview-document"><p className="approval-preview-notice">{state.kind==="word"?"Read-only text preview · Formatting and embedded objects are omitted":"Read-only text preview"}{state.limited?" · Preview truncated":""}</p><pre>{state.text || "(No text content)"}</pre></div>;
}
function PreviewDialog({entries,initialIndex,onClose}) {
  const ref=useRef(null);
  const [index,setIndex]=useState(initialIndex);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const active=entries[index];
  const image=approvalPreviewType(active.name)?.kind==="image";
  useEffect(()=>{
    const dialog=ref.current;dialog.showModal();
    return ()=>dialog.close();
  },[]);
  const move=(direction)=>{setError("");setIndex(previous=>Math.max(0,Math.min(entries.length-1,previous+direction)));};
  const download=async()=>{setBusy(true);setError("");try{await downloadEntry(active);}catch(e){setError(e.message || "Download failed");}finally{setBusy(false);}};
  return createPortal(
    <dialog ref={ref} className="modal modal-wide chat-image-lightbox drive-image-lightbox approval-preview-dialog" aria-label={"Preview "+active.name}
      onCancel={event=>{event.preventDefault();event.stopPropagation();onClose();}}
      onClick={event=>{event.stopPropagation();if(event.target===ref.current)onClose();}}
      onKeyDown={event=>{
        if(event.key==="Escape"){event.preventDefault();event.stopPropagation();onClose();return;}
        if(!image || event.altKey || event.ctrlKey || event.metaKey || !["ArrowLeft","ArrowRight"].includes(event.key))return;
        event.preventDefault();event.stopPropagation();move(event.key==="ArrowRight"?1:-1);
      }}>
      <div className="modal-head"><div className="modal-head-copy"><div className="modal-head-title-row"><h2>{active.name}</h2></div></div>
        <button type="button" className="icon-btn modal-close-btn" aria-label="Close preview" onClick={onClose}><X size={20}/></button></div>
      <div className="modal-body"><div className="chat-image-lightbox-content">
        <div className={image?"chat-image-gallery-stage":"approval-preview-content"}>
          {image ? <DriveGalleryPhoto key={active.key} item={{file:{id:active.key},name:active.name,entry:active}} loadImage={loadImage}/> : <ContentPreview key={active.key} entry={active}/>}
        </div>
        <div className="chat-image-gallery-footer approval-preview-footer">
          <div className="approval-preview-navigation">
            {entries.length>1 && <button type="button" className="icon-btn" disabled={index===0} aria-label="Previous file" onClick={()=>move(-1)}><ChevronLeft size={20}/></button>}
            <span className="chat-image-gallery-counter">{index+1} / {entries.length}</span>
            {entries.length>1 && <button type="button" className="icon-btn" disabled={index===entries.length-1} aria-label="Next file" onClick={()=>move(1)}><ChevronRight size={20}/></button>}
          </div>
          <button type="button" className="btn-primary chat-image-lightbox-download" disabled={busy} onClick={download}><Download size={16}/>{busy?"Downloading…":"Download original"}</button>
        </div>
        {error && <p role="alert" className="message-image-error">{error}</p>}
      </div></div>
    </dialog>,document.body);
}

/** Approval-only attachments: local files never leave the browser for preview. */
export default function ApprovalAttachments({items=[],files=[],onRemove,onRemoveSaved,disabled=false,className=""}) {
  const [gallery,setGallery]=useState(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(null);
  const entries=[
    ...items.map(link=>{const file=link.file || link;return {key:"saved-"+file.id,id:file.id,name:file.originalName,sizeBytes:file.sizeBytes};}),
    ...files.map((file,index)=>({key:"local-"+index,name:file.name,sizeBytes:file.size,local:file,localIndex:index})),
  ];
  const preview=(entry)=>{
    const supported=entries.filter(canPreviewApprovalFile);
    const group=approvalPreviewType(entry.name)?.kind==="image" ? supported.filter(item=>approvalPreviewType(item.name)?.kind==="image") : supported;
    const index=group.findIndex(item=>item.key===entry.key);
    if(index>=0)setGallery({entries:group,index});
  };
  const download=async(entry)=>{setBusy(entry.key);setError("");try{await downloadEntry(entry);}catch(e){setError(e.message || "Download failed");}finally{setBusy(null);}};
  if(!entries.length)return null;
  return <div className={`approval-attachment-list ${className}`}>
    {entries.map(entry=>{
      const supported=canPreviewApprovalFile(entry);
      return <div className="approval-attachment-row" key={entry.key}>
        <File size={17} aria-hidden="true"/>
        <button type="button" className="approval-attachment-name" title={entry.name} onClick={()=>supported?preview(entry):download(entry)} disabled={busy===entry.key}>{entry.name}</button>
        <small>{fileSize(entry.sizeBytes)}</small>
        {supported && <button type="button" className="icon-btn" aria-label={"Preview "+entry.name} title="Preview" onClick={()=>preview(entry)}><Eye size={16}/></button>}
        <button type="button" className="icon-btn" aria-label={"Download "+entry.name} title="Download" disabled={busy===entry.key} onClick={()=>download(entry)}><Download size={16}/></button>
        {(entry.local ? onRemove : onRemoveSaved) && <button type="button" className="icon-btn" aria-label={"Remove "+entry.name} title="Remove attachment" disabled={disabled} onClick={()=>entry.local?onRemove(entry.localIndex):onRemoveSaved(entry.id)}><X size={14}/></button>}
      </div>;
    })}
    {error && <p role="alert" className="approval-field-validation-error">{error}</p>}
    {gallery && <PreviewDialog entries={gallery.entries} initialIndex={gallery.index} onClose={()=>setGallery(null)}/>}
  </div>;
}
