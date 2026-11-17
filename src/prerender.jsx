import React from 'react';
import {renderToReadableStream} from 'react-dom/server';
import {MemoryRouter} from 'react-router';
import App from './App.jsx';

export async function render(path){
  const stream=await renderToReadableStream(<MemoryRouter initialEntries={[path]}><App workspaceId={null}/></MemoryRouter>);
  await stream.allReady;
  return new Response(stream).text();
}
