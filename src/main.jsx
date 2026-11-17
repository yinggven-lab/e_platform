import React, { useEffect, useState } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import App from './App';
import { BrowserRouter } from 'react-router';
import './styles.css';
import './ask/ask.css';
import { hostedWorkspace, connectWorkspace } from './hosted.js';

const container=document.getElementById('root');
const initialDraft=document.getElementById('message-input')?.value||'';
function Workbench(){
  const [workspaceId,setWorkspaceId]=useState(null),[error,setError]=useState('');
  const open=()=>{
    setError('');
    connectWorkspace().then(setWorkspaceId).catch(e=>setError(e.message));
  };
  useEffect(()=>{if(hostedWorkspace)connectWorkspace().then(setWorkspaceId).catch(e=>setError(e.message));},[]);
  return <App workspaceId={workspaceId} initialDraft={initialDraft} connectionError={error} onReconnect={open}/>;
}
const application=(
  <React.StrictMode>
    <BrowserRouter><Workbench/></BrowserRouter>
  </React.StrictMode>
);
if(container.dataset.prerender===location.pathname)hydrateRoot(container,application);
else createRoot(container).render(application);
