import {useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import {RunDetail} from './RunsPage.jsx';

export default function RunDialog({id,onClose}){
  const ref=useRef(null),titleId=useId(),[runId,setRunId]=useState(id);
  useEffect(()=>{const dialog=ref.current;dialog.showModal();return()=>dialog.close();},[]);
  return createPortal(<dialog ref={ref} className="run-dialog" aria-labelledby={titleId}
    onCancel={event=>{event.preventDefault();onClose();}}
    onClick={event=>{if(event.target===ref.current)onClose();}}>
    <header><h2 id={titleId}>问询详情</h2><button type="button" onClick={onClose} aria-label="关闭详情"><X size={18}/></button></header>
    <div className="runs-content"><RunDetail key={runId} id={runId} embedded onOpenRun={setRunId}/></div>
  </dialog>,document.body);
}
