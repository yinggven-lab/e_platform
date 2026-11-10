import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { BrowserRouter } from 'react-router';
import './styles.css';
import './ask/ask.css';
import { hostedWorkspace } from './hosted.js';

const root=createRoot(document.getElementById('root'));
async function openWorkbench(){
  if(hostedWorkspace){
    try{
      const response=await fetch('/api/workspace',{method:'POST'});
      if(!response.ok)throw new Error();
    }catch{
      root.render(<main role="alert"><p>暂时无法打开工作区。你的已有记录仍保留。</p><button onClick={openWorkbench}>重试</button></main>);
      return;
    }
  }
  root.render(
  <React.StrictMode>
    <BrowserRouter><App /></BrowserRouter>
  </React.StrictMode>,
  );
}
void openWorkbench();
